// Time scale: time <-> x. Slot-based: every interval owns one slot of `spacing`
// pixels whether or not a candle exists for it, so missing data shows as a gap.
// A slot coordinate is time / interval; slot k covers [k, k + 1). The view is
// anchored at the plot's right edge, so a resize keeps the newest candle in place.

export interface TimeView {
  interval: number; // seconds per slot
  right: number; // slot coordinate at the right edge of the plot
  spacing: number; // CSS pixels per slot
}

export const MIN_SPACING = 0.5;
export const MAX_SPACING = 80;

export function xOfSlot(v: TimeView, plotWidth: number, slot: number): number {
  return plotWidth - (v.right - slot) * v.spacing;
}

export function slotAtX(v: TimeView, plotWidth: number, x: number): number {
  return v.right - (plotWidth - x) / v.spacing;
}

// x of the middle of the slot that starts at `time`.
export function xOfTime(v: TimeView, plotWidth: number, time: number): number {
  return xOfSlot(v, plotWidth, time / v.interval + 0.5);
}

export function timeAtX(v: TimeView, plotWidth: number, x: number): number {
  return slotAtX(v, plotWidth, x) * v.interval;
}

export function pan(v: TimeView, dx: number): void {
  v.right -= dx / v.spacing;
}

// Zoom by `factor`, keeping the time under x where it is.
export function zoomAt(v: TimeView, plotWidth: number, x: number, factor: number): void {
  const slot = slotAtX(v, plotWidth, x);
  v.spacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, v.spacing * factor));
  v.right = slot + (plotWidth - x) / v.spacing;
}

// Change the interval, keeping the time under x where it is.
export function retime(v: TimeView, plotWidth: number, x: number, interval: number): void {
  const time = timeAtX(v, plotWidth, x);
  v.interval = interval;
  v.right = time / interval + (plotWidth - x) / v.spacing;
}

// Keeps the candles on screen. Empty space before the first candle, or after
// the newest one, is at most `empty` of the plot (and never less than `pad`
// slots after the newest, which is where the live edge sits). When the candles
// are too few for both limits to hold at this spacing, the weaker rule applies:
// at least `keep` slots of data stay on screen.
export function clampView(v: TimeView, plotWidth: number, firstSlot: number, endSlot: number, pad = 0, empty = 0.25, keep = 3): void {
  const slots = plotWidth / v.spacing;
  let lo = firstSlot + (1 - empty) * slots;
  let hi = endSlot + Math.max(pad, empty * slots);
  if (hi < lo) {
    lo = firstSlot + keep;
    hi = endSlot - keep + slots;
    if (hi < lo) return;
  }
  v.right = Math.min(hi, Math.max(lo, v.right));
}

const STEPS = [60, 300, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800, 604800, 2592000];

// Seconds between time-axis labels: the smallest round step that is a whole
// number of slots and leaves `minGap` pixels between labels.
export function timeStep(v: TimeView, minGap = 84): number {
  for (const step of STEPS) {
    if (step % v.interval === 0 && (step / v.interval) * v.spacing >= minGap) return step;
  }
  return Math.ceil((minGap / v.spacing) * v.interval / 2592000) * 2592000;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => (n < 10 ? '0' : '') + n;

export function formatDay(time: number): string {
  const d = new Date(time * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function formatClock(time: number): string {
  const d = new Date(time * 1000);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

// Axis label: the day at midnight UTC, the clock time otherwise.
export function formatTick(time: number): string {
  return time % 86400 === 0 ? formatDay(time) : formatClock(time);
}
