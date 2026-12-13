// Price scale: price <-> y, autoscaled to what is visible, with round tick steps.

export interface PriceRange {
  min: number;
  max: number;
}

// Pads the visible low/high so candles never touch the plot edges.
export function autoRange(low: number, high: number, out: PriceRange, pad = 0.08): void {
  let span = high - low;
  if (!(span > 0)) span = Math.abs(high) * 0.002 || 1; // flat or single price
  out.min = low - span * pad - (high === low ? span / 2 : 0);
  out.max = high + span * pad + (high === low ? span / 2 : 0);
}

export function yOfPrice(r: PriceRange, plotHeight: number, price: number): number {
  return ((r.max - price) / (r.max - r.min)) * plotHeight;
}

export function priceAtY(r: PriceRange, plotHeight: number, y: number): number {
  return r.max - (y / plotHeight) * (r.max - r.min);
}

// Largest of 1, 2, 2.5, 5 x 10^n that gives at most `maxTicks` ticks over `span`.
export function niceStep(span: number, maxTicks: number): number {
  const raw = span / Math.max(1, maxTicks);
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

// Decimals needed to print multiples of `step` exactly.
export function decimalsFor(step: number): number {
  let d = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  const scaled = step * 10 ** d;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) d++; // 2.5, 0.25, ...
  return Math.min(10, d);
}
