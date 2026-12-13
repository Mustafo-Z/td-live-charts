// Scene: what to draw, as plain commands in CSS pixels. buildScene is the only
// place that decides where things go; a renderer only paints commands, so the
// same scene can be painted by canvas, by a test, or by Flutter's CustomPainter.
import type { Columns } from './columns.ts';
import { autoRange, decimalsFor, niceStep, priceAtY, yOfPrice, type PriceRange } from './pricescale.ts';
import { formatClock, formatDay, formatTick, slotAtX, timeStep, xOfSlot, type TimeView } from './timescale.ts';
import type { SeriesOptions, Theme } from './types.ts';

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
}

export interface SceneInput {
  width: number;
  height: number;
  theme: Theme;
  view: TimeView;
  series: SceneSeries[]; // the first one owns the legend, last-price line and gap bands
  crosshair: { x: number; y: number } | null;
  title: string; // legend prefix, e.g. "BTC/USD · 1m"
}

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
  for (let pass = 0; pass < 2; pass++) {
    visibleRange(series, view, plotW, out.range);
    step = niceStep(out.range.max - out.range.min, Math.floor(plotH / 44));
    out.decimals = decimalsFor(step);
    const longest = Math.max(out.range.max.toFixed(out.decimals).length, out.range.min.toFixed(out.decimals).length);
    plotW = Math.max(1, width - Math.max(48, Math.ceil(longest * size * 0.62) + 16));
  }
  out.plotWidth = plotW;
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
    const x = Math.round(xOfSlot(view, plotW, t / view.interval + 0.5));
    out.line(x, 0, x, plotH, theme.grid);
  }

  // Series, visible slice only.
  for (let s = 0; s < series.length; s++) {
    const k = series[s].columns;
    const i0 = Math.max(0, k.lowerBound(Math.floor(fromTime / view.interval) * view.interval) - 1);
    const i1 = Math.min(k.length, k.lowerBound(toTime) + 1);
    if (s === 0) gapBands(out, k, i0, i1, view, plotW, plotH, theme.gap);
    if (series[s].options.type === 'line') linePath(out, k, i0, i1, view, plotW, plotH, series[s].options.color ?? theme.line);
    else candles(out, k, i0, i1, view, plotW, plotH, series[s].options.upColor ?? theme.up, series[s].options.downColor ?? theme.down);
  }

  // Axes cover whatever was drawn past the plot edges.
  out.rect(plotW, 0, width - plotW, height, theme.background);
  out.rect(0, plotH, width, height - plotH, theme.background);
  out.line(plotW, 0, plotW, plotH, theme.axis);
  out.line(0, plotH, width, plotH, theme.axis);
  for (let p = firstPrice; p <= range.max; p += step) {
    const y = Math.round(yOfPrice(range, plotH, p));
    if (y > size / 2 && y < plotH - size / 2) out.text(plotW + 8, y, p.toFixed(d), theme.text, 'left', size);
  }
  for (let t = Math.ceil(fromTime / tStep) * tStep; t <= toTime; t += tStep) {
    const x = Math.round(xOfSlot(view, plotW, t / view.interval + 0.5));
    if (x > 20 && x < plotW - 20) out.text(x, plotH + TIME_AXIS_HEIGHT / 2, formatTick(t), theme.text, 'center', size, t % 86400 === 0);
  }
  out.text(width - 8, plotH + TIME_AXIS_HEIGHT / 2, 'UTC', theme.text, 'right', size);

  const main = series[0]?.columns;
  let legendIndex = main && main.length ? main.length - 1 : -1;

  // Last price: a dashed line across the plot and a filled label on the axis.
  if (main && main.length) {
    const i = main.length - 1;
    const y = Math.round(yOfPrice(range, plotH, main.close[i]));
    if (y >= 0 && y <= plotH) {
      const color = main.close[i] >= main.open[i] ? series[0].options.upColor ?? theme.up : series[0].options.downColor ?? theme.down;
      out.line(0, y, plotW, y, color, 2);
      label(out, plotW, y, width - plotW, main.close[i].toFixed(d), color, '#ffffff', size);
    }
  }

  // Crosshair: snaps to the middle of the slot under the pointer.
  const ch = input.crosshair;
  if (ch && ch.x >= 0 && ch.x <= plotW && ch.y >= 0 && ch.y <= plotH) {
    const slot = Math.floor(slotAtX(view, plotW, ch.x));
    const x = Math.round(xOfSlot(view, plotW, slot + 0.5));
    const y = Math.round(ch.y);
    out.line(x, 0, x, plotH, theme.crosshair, 3);
    out.line(0, y, plotW, y, theme.crosshair, 3);
    label(out, plotW, y, width - plotW, priceAtY(range, plotH, ch.y).toFixed(d), theme.axis, '#ffffff', size);
    const time = slot * view.interval;
    const text = view.interval >= 86400 ? formatDay(time) : `${formatDay(time)} ${formatClock(time)}`;
    const w = text.length * size * 0.62 + 12;
    const left = Math.min(Math.max(0, x - w / 2), plotW - w);
    out.rect(left, plotH + 1, w, TIME_AXIS_HEIGHT - 1, theme.axis);
    out.text(left + w / 2, plotH + TIME_AXIS_HEIGHT / 2, text, '#ffffff', 'center', size);
    legendIndex = main ? main.indexOf(time) : -1;
  }

  // Legend: OHLC of the candle under the crosshair, or of the last candle.
  if (main && legendIndex >= 0) {
    const i = legendIndex;
    const ld = Math.max(d, 2);
    const up = main.close[i] >= main.open[i];
    const text = `O ${main.open[i].toFixed(ld)}  H ${main.high[i].toFixed(ld)}  L ${main.low[i].toFixed(ld)}  C ${main.close[i].toFixed(ld)}`;
    out.text(8, 14, input.title, theme.text, 'left', size + 1, true);
    out.text(8 + (input.title.length + 2) * (size + 1) * 0.62, 14, text, up ? theme.up : theme.down, 'left', size + 1);
  } else if (input.title) {
    out.text(8, 14, ch && main?.length ? `${input.title}  no data for this interval` : input.title, theme.text, 'left', size + 1, true);
  }
  return out;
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

function candles(out: Scene, k: Columns, i0: number, i1: number, view: TimeView, plotW: number, plotH: number, upColor: string, downColor: string): void {
  // Odd body widths keep the 1 px wick centred.
  let body = Math.max(1, Math.floor(view.spacing * 0.72));
  if (body > 1 && body % 2 === 0) body--;
  const r = out.range;
  for (let i = i0; i < i1; i++) {
    const x = Math.round(xOfSlot(view, plotW, k.time[i] / view.interval + 0.5));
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
    c.points[c.n++] = xOfSlot(view, plotW, k.time[i] / view.interval + 0.5);
    c.points[c.n++] = yOfPrice(out.range, plotH, k.close[i]);
  }
}

// A band over every run of empty slots, so missing data is visible, not squeezed out.
function gapBands(out: Scene, k: Columns, i0: number, i1: number, view: TimeView, plotW: number, plotH: number, color: string): void {
  for (let i = Math.max(1, i0); i < i1; i++) {
    if (k.time[i] - k.time[i - 1] <= view.interval) continue;
    const x0 = Math.round(xOfSlot(view, plotW, k.time[i - 1] / view.interval + 1));
    const x1 = Math.round(xOfSlot(view, plotW, k.time[i] / view.interval));
    out.rect(x0, 0, x1 - x0, plotH, color);
  }
}

function label(out: Scene, x: number, y: number, w: number, text: string, fill: string, color: string, size: number): void {
  out.rect(x, y - 9, w, 18, fill);
  out.text(x + 8, y, text, color, 'left', size);
}
