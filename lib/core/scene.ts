// Scene: what to draw, as plain commands in CSS pixels. buildScene is the only
// place that decides where things go; a renderer only paints commands, so the
// same scene can be painted by canvas, by a test, or by Flutter's CustomPainter.
import type { Columns } from './columns.ts';
import { autoRange, decimalsFor, niceStep, priceAtY, yOfPrice, type PriceRange } from './pricescale.ts';
import { formatClock, formatDay, formatTick, slotAtX, timeStep, xOfSlot, type TimeView } from './timescale.ts';
import type { RevisionMark } from './series.ts';
import type { Candle, SeriesOptions, Theme, XrayState } from './types.ts';
import { MINUTE, unwarpX, warpX, xrayStats, xrayWarp, type Warp, type XrayStats } from './xray.ts';

export interface DrawCommand {
  kind: 'rect' | 'line' | 'text' | 'path';
  color: string;
  x: number;
  y: number;
  w: number; // rect
  h: number;
  x2: number; // line
  y2: number;
  width: number; // line and path stroke width
  dash: number; // line dash length, 0 = solid
  text: string; // text, drawn with its vertical middle at y
  align: 'left' | 'center' | 'right';
  size: number;
  bold: boolean;
  points: number[]; // path: x0, y0, x1, y1, ...
  n: number; // path: numbers used in points
}

// A reused buffer: commands[0 .. count) are this frame's commands. Reusing the
// objects means a frame allocates nothing for candles once the buffer has grown.
export class Scene {
  width = 0;
  height = 0;
  plotWidth = 0; // the area candles are drawn in starts at 0,0
  plotHeight = 0;
  range: PriceRange = { min: 0, max: 1 };
  decimals = 2;
  commands: DrawCommand[] = [];
  count = 0;

  private next(kind: DrawCommand['kind'], color: string): DrawCommand {
    let c = this.commands[this.count];
    if (!c) {
      c = { kind, color, x: 0, y: 0, w: 0, h: 0, x2: 0, y2: 0, width: 1, dash: 0, text: '', align: 'left', size: 11, bold: false, points: [], n: 0 };
      this.commands.push(c);
    }
    this.count++;
    c.kind = kind;
    c.color = color;
    return c;
  }

  rect(x: number, y: number, w: number, h: number, color: string): void {
    const c = this.next('rect', color);
    c.x = x; c.y = y; c.w = w; c.h = h;
  }

  line(x: number, y: number, x2: number, y2: number, color: string, dash = 0): void {
    const c = this.next('line', color);
    c.x = x; c.y = y; c.x2 = x2; c.y2 = y2; c.width = 1; c.dash = dash;
  }

  text(x: number, y: number, text: string, color: string, align: DrawCommand['align'], size: number, bold = false): void {
    const c = this.next('text', color);
    c.x = x; c.y = y; c.text = text; c.align = align; c.size = size; c.bold = bold;
  }

  path(color: string, width: number): DrawCommand {
    const c = this.next('path', color);
    c.width = width; c.n = 0;
    return c;
  }
}

export interface SceneSeries {
  columns: Columns;
  options: SeriesOptions;
  marks?: Map<number, RevisionMark>; // revised candles, by candle time
}

export interface SceneInput {
  width: number;
  height: number;
  theme: Theme;
  view: TimeView;
  series: SceneSeries[]; // the first one owns the legend, last-price line and gap bands
  crosshair: { x: number; y: number } | null;
  title: string; // legend prefix, e.g. "BTC/USD · 1m"
  honest?: boolean; // hatch gaps, mark revisions
  stale?: boolean; // the feed has gone quiet
  xray?: SceneXray | null; // the opened candle
  notice?: string | null; // one line in the readout, e.g. why a candle did not open
  loading?: boolean; // no data has arrived yet
  latest?: boolean; // the view is not on the newest candle: draw the "Latest" button
  // The price axis is at least this wide (CSS px). The caller passes the widest
  // it has drawn for this view, so a price gaining a digit does not move the plot.
  minAxisWidth?: number;
}

export interface SceneXray {
  time: number; // start of the opened candle
  status: XrayState['status'];
  detail: Columns; // its 1-minute candles
  expected: number; // 1-minute slots it covers so far
  slots: number; // 1-minute slots in the whole candle
}

// Set for the length of one buildScene call: where the opened candle bends x.
let WARP: Warp | null = null;
const xs = (view: TimeView, plotW: number, slot: number): number => warpX(WARP, xOfSlot(view, plotW, slot));

const TIME_AXIS_HEIGHT = 24;

// Same input, same commands. Writes into `out` and returns it.
export function buildScene(input: SceneInput, out: Scene): Scene {
  const { width, height, theme, view, series } = input;
  const size = theme.fontSize;
  out.count = 0;
  out.width = width;
  out.height = height;
  const plotH = (out.plotHeight = Math.max(1, height - TIME_AXIS_HEIGHT));

  // The price axis is as wide as its labels, and the labels depend on the range,
  // which depends on what is visible, which depends on the plot width. Two
  // passes settle it: range with a guessed width, then again with the real one.
  let plotW = Math.max(1, width - 64);
  let step = 1;
  const xray = input.xray && view.interval > MINUTE ? input.xray : null;
  for (let pass = 0; pass < 2; pass++) {
    // An opened candle owns the price scale: see xrayRange.
    if (!(xray && xrayRange(series[0]?.columns, xray, plotH, out.range))) visibleRange(series, view, plotW, out.range);
    step = niceStep(out.range.max - out.range.min, Math.floor(plotH / 44));
    out.decimals = decimalsFor(step);
    const longest = Math.max(out.range.max.toFixed(out.decimals).length, out.range.min.toFixed(out.decimals).length);
    plotW = Math.max(1, width - Math.max(48, input.minAxisWidth ?? 0, Math.ceil(longest * size * 0.62) + 16));
  }
  out.plotWidth = plotW;
  WARP = xray ? xrayWarp(view, plotW, xray.time) : null;
  const squeeze = WARP ? WARP.f : 1; // bar spacing either side of an opened candle
  const range = out.range;
  const d = out.decimals;

  out.rect(0, 0, width, height, theme.background);

  // Grid.
  const firstPrice = Math.ceil(range.min / step) * step;
  for (let p = firstPrice; p <= range.max; p += step) {
    const y = Math.round(yOfPrice(range, plotH, p));
    out.line(0, y, plotW, y, theme.grid);
  }
  const tStep = timeStep(view);
  const fromTime = slotAtX(view, plotW, 0) * view.interval;
  const toTime = view.right * view.interval;
  for (let t = Math.ceil(fromTime / tStep) * tStep; t <= toTime; t += tStep) {
    const x = Math.round(xs(view, plotW, t / view.interval + 0.5));
    out.line(x, 0, x, plotH, theme.grid);
  }

  let stats: XrayStats | null = null;
  // Series, visible slice only.
  for (let s = 0; s < series.length; s++) {
    const k = series[s].columns;
    const i0 = Math.max(0, k.lowerBound(Math.floor(fromTime / view.interval) * view.interval) - 1);
    const i1 = Math.min(k.length, k.lowerBound(toTime) + 1);
    if (s === 0) gapBands(out, k, i0, i1, view, plotW, plotH, theme.gap, input.honest ? theme.gapHatch : '');
    const marks = series[s].marks;
    if (input.honest && marks?.size && series[s].options.type !== 'line') ghosts(out, k, i0, i1, marks, view, plotW, plotH, theme.revision, squeeze);
    if (series[s].options.type === 'line') linePath(out, k, i0, i1, view, plotW, plotH, series[s].options.color ?? theme.line);
    else {
      // While a candle is open the scale fits it, so its neighbours run off the
      // top and bottom of the plot. Faded, they read as "not what you are looking at".
      const up = series[s].options.upColor ?? theme.up;
      const down = series[s].options.downColor ?? theme.down;
      candles(out, k, i0, i1, view, plotW, plotH, WARP ? fade(up, theme.background) : up, WARP ? fade(down, theme.background) : down, squeeze, s === 0 && WARP ? xray!.time : NaN);
    }
    if (s === 0 && WARP && xray) stats = drawXray(out, xray, k, WARP, plotH, theme, series[0].options);
  }

  // Axes cover whatever was drawn past the plot edges.
  out.rect(plotW, 0, width - plotW, height, theme.background);
  out.rect(0, plotH, width, height - plotH, theme.background);
  out.line(plotW, 0, plotW, plotH, theme.axis);
  out.line(0, plotH, width, plotH, theme.axis);
  for (let p = firstPrice; p <= range.max; p += step) {
    const y = Math.round(yOfPrice(range, plotH, p));
    if (!input.loading && y > size / 2 && y < plotH - size / 2) out.text(plotW + 8, y, p.toFixed(d), theme.text, 'left', size);
  }
  for (let t = Math.ceil(fromTime / tStep) * tStep; t <= toTime; t += tStep) {
    const x = Math.round(xs(view, plotW, t / view.interval + 0.5));
    if (!input.loading && x > 20 && x < plotW - 20) out.text(x, plotH + TIME_AXIS_HEIGHT / 2, formatTick(t), theme.text, 'center', size, t % 86400 === 0);
  }
  out.text(width - 8, plotH + TIME_AXIS_HEIGHT / 2, 'UTC', theme.text, 'right', size);

  const main = series[0]?.columns;
  let legendIndex = main && main.length ? main.length - 1 : -1;

  // Last price: a dashed line across the plot and a filled label on the axis.
  if (main && main.length) {
    const i = main.length - 1;
    const y = Math.round(yOfPrice(range, plotH, main.close[i]));
    if (y >= 0 && y <= plotH) {
      // Stale: the price is the last one heard, not the current one, so the line goes grey and dashed.
      const color = input.stale ? theme.stale : main.close[i] >= main.open[i] ? series[0].options.upColor ?? theme.up : series[0].options.downColor ?? theme.down;
      out.line(0, y, plotW, y, color, input.stale ? 6 : 1);
      label(out, plotW, y, width - plotW, main.close[i].toFixed(d), color, ink(color, theme.background), size);
    }
  }

  // Crosshair: snaps to the middle of the slot under the pointer.
  const ch = input.crosshair;
  let minute: Candle | null = null; // the 1-minute candle under the crosshair, inside an opened candle
  let inXray = false;
  if (ch && ch.x >= 0 && ch.x <= plotW && ch.y >= 0 && ch.y <= plotH) {
    const slot = Math.floor(slotAtX(view, plotW, unwarpX(WARP, ch.x)));
    let x = Math.round(xs(view, plotW, slot + 0.5));
    let time = slot * view.interval;
    let text = view.interval >= 86400 ? formatDay(time) : `${formatDay(time)} ${formatClock(time)}`;
    if (WARP && xray && ch.x >= WARP.A && ch.x < WARP.B) {
      // Inside the opened candle the crosshair snaps to minutes.
      inXray = true;
      const n = view.interval / MINUTE;
      const m = Math.min(n - 1, Math.floor(((ch.x - WARP.A) / (WARP.B - WARP.A)) * n));
      x = Math.round(WARP.A + ((m + 0.5) * (WARP.B - WARP.A)) / n);
      const i = xray.detail.indexOf(time + m * MINUTE);
      minute = i >= 0 ? xray.detail.get(i) : null;
      time += m * MINUTE;
      text = `${formatDay(time)} ${formatClock(time)}`;
      time = slot * view.interval;
    }
    const y = Math.round(ch.y);
    out.line(x, 0, x, plotH, theme.crosshair, 3);
    out.line(0, y, plotW, y, theme.crosshair, 3);
    label(out, plotW, y, width - plotW, priceAtY(range, plotH, ch.y).toFixed(d), theme.axis, '#ffffff', size);
    const w = text.length * size * 0.62 + 12;
    const left = Math.min(Math.max(0, x - w / 2), plotW - w);
    out.rect(left, plotH + 1, w, TIME_AXIS_HEIGHT - 1, theme.axis);
    out.text(left + w / 2, plotH + TIME_AXIS_HEIGHT / 2, text, '#ffffff', 'center', size);
    legendIndex = main ? main.indexOf(time) : -1;
  }

  // Legend: OHLC of the candle under the crosshair, or of the last candle.
  const crossTime = ch && legendIndex < 0 && main?.length ? Math.floor(slotAtX(view, plotW, unwarpX(WARP, ch.x))) * view.interval : NaN;
  const gapAt = main && crossTime === crossTime ? gapAround(main, crossTime, view.interval) : null;
  let noteY = 30;
  if (main && legendIndex >= 0) {
    const i = legendIndex;
    const ld = Math.max(d, 2);
    // Inside an opened candle the numbers are the minute's, with its time in front.
    const c = minute ?? main.get(i);
    const up = c.close >= c.open;
    const text = `${minute ? formatClock(minute.time) + '  ' : ''}O ${c.open.toFixed(ld)}  H ${c.high.toFixed(ld)}  L ${c.low.toFixed(ld)}  C ${c.close.toFixed(ld)}`;
    const titleW = (input.title.length + 2) * (size + 1) * 0.62;
    out.text(8, 14, input.title, theme.text, 'left', size + 1, true);
    // On a narrow chart the numbers go under the title.
    const below = 8 + titleW + text.length * (size + 1) * 0.58 > plotW;
    out.text(below ? 8 : 8 + titleW, below ? 30 : 14, text, up ? theme.up : theme.down, 'left', size + 1);
    noteY = below ? 46 : 30;
    const mark = input.honest && ch && !inXray ? series[0].marks?.get(main.time[i]) : undefined;
    if (mark) noteY = notes(out, revisionText(mark, ld), noteY, plotW, theme.revision, size);
  } else if (gapAt && input.honest) {
    out.text(8, 14, input.title, theme.text, 'left', size + 1, true);
    noteY = notes(out, gapText(gapAt.from, gapAt.to, view.interval), 30, plotW, theme.revision, size);
  } else if (input.title) {
    out.text(8, 14, input.title, theme.text, 'left', size + 1, true);
  }
  if (xray) notes(out, xrayText(xray, stats ?? xrayStats(xray.detail, xray.time, xray.expected), Math.max(d, 2)), noteY, plotW, theme.xray, size);
  else if (input.notice) notes(out, input.notice, noteY, plotW, theme.xray, size);
  if (input.loading && !(main && main.length)) out.text(plotW / 2, plotH / 2, 'Loading history...', theme.text, 'center', size + 1);
  if (input.latest) {
    const b = latestButton(plotW, plotH, BUTTON);
    out.rect(b.x, b.y, b.w, b.h, theme.axis);
    out.text(b.x + b.w / 2, b.y + b.h / 2, LATEST_TEXT, '#ffffff', 'center', size, true);
  }
  WARP = null;
  return out;
}

// The "Latest" button: bottom right of the plot, shown while the view is not
// on the newest candle. Returned in CSS pixels so a host can hit-test it.
const LATEST_TEXT = 'Latest \u2192';
const BUTTON = { x: 0, y: 0, w: 0, h: 0 };
export function latestButton(plotW: number, plotH: number, out: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
  out.w = 76;
  out.h = 26;
  out.x = Math.max(0, plotW - out.w - 10);
  out.y = Math.max(0, plotH - out.h - 10);
  return out;
}

// While a candle is open the price scale fits that candle: its high and low
// plus 10% each side. An hour is often a few percent of what the whole screen
// spans, and on the screen's scale its sixty minutes would be a flat row of
// dots. Other candles may run off the top or bottom meanwhile. It is still one
// scale, so the minutes line up with the parent's high and low, and closing
// brings the normal range back because nothing was stored. The top margin is
// at least the height of the legend and the readout, so the high is not drawn
// under the text that describes it.
const XRAY_PAD = 0.1;
const XRAY_TOP = 84;
function xrayRange(parent: Columns | undefined, xray: SceneXray, plotH: number, out: PriceRange): boolean {
  const pi = parent ? parent.indexOf(xray.time) : -1;
  let low = pi >= 0 ? parent!.low[pi] : Infinity;
  let high = pi >= 0 ? parent!.high[pi] : -Infinity;
  const k = xray.detail;
  for (let i = k.lowerBound(xray.time), end = xray.time + xray.slots * MINUTE; i < k.length && k.time[i] < end; i++) {
    if (k.low[i] < low) low = k.low[i];
    if (k.high[i] > high) high = k.high[i];
  }
  if (!(low <= high)) return false;
  autoRange(low, high, out, XRAY_PAD);
  const f = XRAY_TOP / plotH;
  if (f < 0.5 && (out.max - high) / (out.max - out.min) < f) out.max = (high - out.min * f) / (1 - f);
  return true;
}

// Lowest low and highest high of every candle whose slot is on screen.
function visibleRange(series: SceneSeries[], view: TimeView, plotW: number, out: PriceRange): void {
  const from = Math.floor(slotAtX(view, plotW, 0)) * view.interval;
  const to = view.right * view.interval;
  let low = Infinity;
  let high = -Infinity;
  for (const s of series) {
    const k = s.columns;
    const line = s.options.type === 'line';
    for (let i = k.lowerBound(from), end = k.lowerBound(to); i < end; i++) {
      const lo = line ? k.close[i] : k.low[i];
      const hi = line ? k.close[i] : k.high[i];
      if (lo < low) low = lo;
      if (hi > high) high = hi;
    }
  }
  if (low <= high) autoRange(low, high, out); // nothing visible: keep the previous range
}

function candles(out: Scene, k: Columns, i0: number, i1: number, view: TimeView, plotW: number, plotH: number, upColor: string, downColor: string, squeeze = 1, skip = NaN): void {
  // Odd body widths keep the 1 px wick centred.
  let body = Math.max(1, Math.floor(view.spacing * squeeze * 0.72));
  if (body > 1 && body % 2 === 0) body--;
  const r = out.range;
  for (let i = i0; i < i1; i++) {
    if (k.time[i] === skip) continue; // the opened candle: drawXray draws its inside instead
    const x = Math.round(xs(view, plotW, k.time[i] / view.interval + 0.5));
    const color = k.close[i] >= k.open[i] ? upColor : downColor;
    const yHigh = Math.round(yOfPrice(r, plotH, k.high[i]));
    const yLow = Math.round(yOfPrice(r, plotH, k.low[i]));
    out.rect(x, yHigh, 1, Math.max(1, yLow - yHigh), color);
    if (body > 1) {
      const yOpen = Math.round(yOfPrice(r, plotH, k.open[i]));
      const yClose = Math.round(yOfPrice(r, plotH, k.close[i]));
      const top = Math.min(yOpen, yClose);
      out.rect(x - (body - 1) / 2, top, body, Math.max(1, Math.abs(yClose - yOpen)), color);
    }
  }
}

function linePath(out: Scene, k: Columns, i0: number, i1: number, view: TimeView, plotW: number, plotH: number, color: string): void {
  const c = out.path(color, 1.5);
  for (let i = i0; i < i1; i++) {
    // A missing interval breaks the line: NaN starts a new segment.
    if (i > i0 && k.time[i] - k.time[i - 1] > view.interval) {
      c.points[c.n++] = NaN;
      c.points[c.n++] = NaN;
    }
    c.points[c.n++] = xs(view, plotW, k.time[i] / view.interval + 0.5);
    c.points[c.n++] = yOfPrice(out.range, plotH, k.close[i]);
  }
}

// A band over every run of empty slots, so missing data is visible, not squeezed
// out. With `hatch` it is also hatched. A gap wider than the screen is clipped
// to it, so it costs the same to draw as a narrow one.
function gapBands(out: Scene, k: Columns, i0: number, i1: number, view: TimeView, plotW: number, plotH: number, color: string, hatch: string): void {
  for (let i = Math.max(1, i0); i < i1; i++) {
    if (k.time[i] - k.time[i - 1] <= view.interval) continue;
    const x0 = Math.max(0, Math.round(xs(view, plotW, k.time[i - 1] / view.interval + 1)));
    const x1 = Math.min(plotW, Math.round(xs(view, plotW, k.time[i] / view.interval)));
    if (x1 <= x0) continue;
    hatchBand(out, x0, x1, 0, plotH, color, hatch);
  }
}

// A filled band, with diagonals x + y = c, 8 px apart on a grid fixed to the screen, cut to the band.
function hatchBand(out: Scene, x0: number, x1: number, y0: number, y1: number, color: string, hatch: string): void {
  out.rect(x0, y0, x1 - x0, y1 - y0, color);
  if (!hatch) return;
  const p = out.path(hatch, 1);
  for (let c = Math.ceil((x0 + y0) / 8) * 8; c < x1 + y1; c += 8) {
    const xa = Math.max(x0, c - y1);
    const xb = Math.min(x1, c - y0);
    if (xb <= xa) continue;
    if (p.n) { p.points[p.n++] = NaN; p.points[p.n++] = NaN; }
    p.points[p.n++] = xa; p.points[p.n++] = c - xa;
    p.points[p.n++] = xb; p.points[p.n++] = c - xb;
  }
}

// The opened candle: its slot across [A, B), a frame at the parent's high and
// low, the 1-minute candles on the chart's own price scale (so they sit exactly
// inside the frame), missing minutes hatched, and H and L at the first minute
// that reached each extreme.
function drawXray(out: Scene, xray: SceneXray, parent: Columns, wp: Warp, plotH: number, theme: Theme, options: SeriesOptions): XrayStats {
  return drawXrayBody(out, xray, parent, parent.indexOf(xray.time), Math.round(wp.A), Math.round(wp.B), plotH, theme, options, xrayStats(xray.detail, xray.time, xray.expected), out.range);
}

function drawXrayBody(out: Scene, xray: SceneXray, parent: Columns, pi: number, A: number, B: number, plotH: number, theme: Theme, options: SeriesOptions, stats: XrayStats, r: PriceRange): XrayStats {
  const k = xray.detail;
  const total = xray.slots;
  const mw = (B - A) / total; // px per minute
  const xOfMinute = (t: number) => A + ((t - xray.time) / MINUTE) * mw;
  out.rect(A, 0, B - A, plotH, theme.xrayFill);

  // Missing minutes, up to the newest one expected. Not while loading: they are not known to be missing yet.
  const end = xray.status === 'loading' ? xray.time : xray.time + stats.expected * MINUTE;
  let t = xray.time;
  for (let i = k.lowerBound(xray.time); t < end; i++) {
    const next = i < k.length && k.time[i] < end ? k.time[i] : end;
    if (next > t) hatchBand(out, Math.round(xOfMinute(t)), Math.round(xOfMinute(next)), 0, plotH, theme.gap, theme.gapHatch);
    t = next + MINUTE;
  }

  // Frame: the parent candle's high and low, and the slot's two edges.
  if (pi >= 0) {
    const yHigh = Math.round(yOfPrice(r, plotH, parent.high[pi]));
    const yLow = Math.round(yOfPrice(r, plotH, parent.low[pi]));
    out.line(A, yHigh, B, yHigh, theme.xray, 2);
    out.line(A, yLow, B, yLow, theme.xray, 2);
  }
  out.line(A, 0, A, plotH, theme.xray);
  out.line(B, 0, B, plotH, theme.xray);

  // 1-minute candles.
  const up = options.upColor ?? theme.up;
  const down = options.downColor ?? theme.down;
  let body = Math.max(1, Math.floor(mw * 0.72));
  if (body > 1 && body % 2 === 0) body--;
  for (let i = k.lowerBound(xray.time); i < k.length && k.time[i] < xray.time + total * MINUTE; i++) {
    const x = Math.round(xOfMinute(k.time[i]) + mw / 2);
    const color = k.close[i] >= k.open[i] ? up : down;
    const yHigh = Math.round(yOfPrice(r, plotH, k.high[i]));
    const yLow = Math.round(yOfPrice(r, plotH, k.low[i]));
    out.rect(x, yHigh, 1, Math.max(1, yLow - yHigh), color);
    if (body > 1) {
      const yOpen = Math.round(yOfPrice(r, plotH, k.open[i]));
      const yClose = Math.round(yOfPrice(r, plotH, k.close[i]));
      out.rect(x - (body - 1) / 2, Math.min(yOpen, yClose), body, Math.max(1, Math.abs(yClose - yOpen)), color);
    }
  }

  if (stats.minutes) {
    const size = theme.fontSize;
    out.text(Math.round(xOfMinute(stats.highTime) + mw / 2), Math.round(yOfPrice(r, plotH, stats.high)) - 9, 'H', theme.xray, 'center', size, true);
    out.text(Math.round(xOfMinute(stats.lowTime) + mw / 2), Math.round(yOfPrice(r, plotH, stats.low)) + 10, 'L', theme.xray, 'center', size, true);
  }
  if (xray.status === 'loading') {
    // A thin bar across the top of the slot while the host loads the detail.
    out.rect(A, 0, B - A, 3, theme.axis);
    out.rect(A, 0, Math.round((B - A) / 3), 3, theme.xray);
  }
  return stats;
}

// "14:00 to 15:00: the low (100.90) came at 14:12, the high (101.80) at 14:47, so the low came first. 58 of 60 minutes."
// One sentence, in the order things happened. A daily candle is named by its day.
export function xrayText(xray: Pick<SceneXray, 'status' | 'time' | 'slots'>, st: XrayStats, decimals: number): string {
  if (!st.minutes) return 'Loading 1-minute detail...';
  const span = xray.slots >= 1440 ? formatDay(xray.time) : `${formatClock(xray.time)} to ${formatClock(xray.time + xray.slots * MINUTE)}`;
  const high = `high (${st.high.toFixed(decimals)})`, low = `low (${st.low.toFixed(decimals)})`;
  const story = st.first === 'same'
    ? `the ${high} and the ${low} both came at ${formatClock(st.highTime)}`
    : st.first === 'high'
      ? `the ${high} came at ${formatClock(st.highTime)}, the ${low} at ${formatClock(st.lowTime)}, so the high came first`
      : `the ${low} came at ${formatClock(st.lowTime)}, the ${high} at ${formatClock(st.highTime)}, so the low came first`;
  // Every expected minute is already there (the host held them before the answer came): nothing is still loading.
  const loading = xray.status === 'loading' && st.minutes < st.expected ? ' Loading...' : '';
  return `${span}: ${story}. ${st.minutes} of ${st.expected} minutes.${loading}`;
}

// The run of missing intervals that contains `time`, if it is inside the loaded range.
export function gapAround(k: Columns, time: number, interval: number): { from: number; to: number } | null {
  const i = k.lowerBound(time);
  if (i <= 0 || i >= k.length || k.time[i] === time) return null;
  return { from: k.time[i - 1] + interval, to: k.time[i] - interval };
}

export function durationText(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${+(seconds / 3600).toFixed(1)} h`;
  const days = +(seconds / 86400).toFixed(1);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

// "No data, 3 min (12:03 to 12:05 UTC)". from/to are the first and last missing interval starts.
export function gapText(from: number, to: number, interval: number): string {
  const stamp = (t: number) => (interval >= 86400 ? formatDay(t) : Math.floor(from / 86400) === Math.floor(to / 86400) ? formatClock(t) : `${formatDay(t)} ${formatClock(t)}`);
  const span = from === to ? stamp(from) : `${stamp(from)} to ${stamp(to)}`;
  return `No data, ${durationText(to - from + interval)} (${span} UTC)`;
}

// "Revised 14:03:12, close 101.20 -> 101.50 (late update)": the candle as first
// shown against the candle now, and when the latest change arrived (UTC).
export function revisionText(mark: RevisionMark, decimals: number): string {
  const was = mark.first.before;
  const now = mark.last.after;
  const changes: string[] = [];
  for (const f of ['close', 'high', 'low', 'open'] as const) {
    if (was[f] !== now[f]) changes.push(`${f} ${was[f].toFixed(decimals)} -> ${now[f].toFixed(decimals)}`);
  }
  const t = Math.floor(mark.last.at / 1000);
  const sec = t % 60;
  const times = mark.n > 1 ? `, ${mark.n} times` : '';
  return `Revised ${formatClock(t)}:${sec < 10 ? '0' : ''}${sec}, ${changes.join(', ')} (${mark.last.cause === 'late' ? 'late update' : 'refetch after reconnect'}${times})`;
}

// A note under the legend, wrapped at spaces to the plot width.
function notes(out: Scene, text: string, y: number, plotW: number, color: string, size: number): number {
  const max = Math.max(16, Math.floor((plotW - 16) / (size * 0.58)));
  while (text.length) {
    let cut = text.length <= max ? text.length : text.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    out.text(8, y, text.slice(0, cut), color, 'left', size);
    text = text.slice(cut).trimStart();
    y += size + 5;
  }
  return y;
}

// The candle as it was first shown, as a dashed outline behind the candle as it
// is now, and a dot above so a revision is visible even when the outline is hidden.
function ghosts(out: Scene, k: Columns, i0: number, i1: number, marks: Map<number, RevisionMark>, view: TimeView, plotW: number, plotH: number, color: string, squeeze = 1): void {
  const sp = view.spacing * squeeze;
  const half = Math.max(2, Math.min(Math.floor(sp / 2), Math.floor(sp * 0.36) + 3));
  const r = out.range;
  for (let i = i0; i < i1; i++) {
    const mark = marks.get(k.time[i]);
    if (!mark) continue;
    const was: Candle = mark.first.before;
    const x = Math.round(xs(view, plotW, k.time[i] / view.interval + 0.5));
    const yHigh = Math.round(yOfPrice(r, plotH, was.high));
    const yLow = Math.round(yOfPrice(r, plotH, was.low));
    const top = Math.round(yOfPrice(r, plotH, Math.max(was.open, was.close)));
    const bottom = Math.max(top + 1, Math.round(yOfPrice(r, plotH, Math.min(was.open, was.close))));
    out.line(x, yHigh, x, top, color, 2);
    out.line(x, bottom, x, yLow, color, 2);
    out.line(x - half, top, x + half + 1, top, color, 2);
    out.line(x - half, bottom, x + half + 1, bottom, color, 2);
    out.line(x - half, top, x - half, bottom, color, 2);
    out.line(x + half, top, x + half, bottom, color, 2);
    const yDot = Math.min(yHigh, Math.round(yOfPrice(r, plotH, k.high[i]))) - 8;
    out.rect(x - 1, yDot - 1, 3, 3, color);
  }
}

// How much of a neighbour's own colour is left while a candle is open.
export const XRAY_FADE = 0.28;

// #rgb, #rrggbb, #rrggbbaa, rgb() and rgba() to [r, g, b, a]; anything else: null.
function parseColor(color: string): [number, number, number, number] | null {
  const c = color.trim();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
  if (m) {
    const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i.exec(c);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  return [Number(m[1]), Number(m[2]), Number(m[3]), Math.min(1, a)];
}

// `color` at `strength`, the rest of the way to `background`. Both hex or rgb():
// a solid colour between the two. A format this does not read (a name, hsl())
// with a colour it does: the colour made that much more transparent. Neither:
// the colour as it is, so the candle still draws.
export function fade(color: string, background: string, strength = XRAY_FADE): string {
  const c = parseColor(color);
  if (!c) return color;
  const b = parseColor(background);
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  if (!b || b[3] < 1) return `#${hex(c[0])}${hex(c[1])}${hex(c[2])}${hex(c[3] * strength * 255)}`;
  const mix = (i: number) => hex(b[i] + (c[i] - b[i]) * strength);
  return `#${mix(0)}${mix(1)}${mix(2)}${c[3] < 1 ? hex(c[3] * 255) : ''}`;
}

// Text colour for a filled label: white, or `dark` when the fill is a light colour.
function ink(fill: string, dark: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(fill);
  if (!m) return '#ffffff';
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? dark : '#ffffff';
}

function label(out: Scene, x: number, y: number, w: number, text: string, fill: string, color: string, size: number): void {
  out.rect(x, y - 9, w, 18, fill);
  out.text(x + 8, y, text, color, 'left', size);
}
