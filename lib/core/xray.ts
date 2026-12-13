// Candle X-ray: one slot of a higher timeframe opened to show the 1-minute
// candles inside it. Pure geometry and arithmetic; the chart core owns the state.
import type { Columns } from './columns.ts';
import { xOfSlot, type TimeView } from './timescale.ts';

export const XRAY_SHARE = 0.4; // of the plot width, for the opened slot
export const MINUTE = 60;

// A piecewise-linear change of x. The opened slot [a, b) is drawn across [A, B);
// everything on either side is squeezed by the same factor `f`, so the two plot
// edges stay where they are and the view itself (right, spacing) is untouched.
export interface Warp {
  a: number;
  b: number;
  A: number;
  B: number;
  f: number;
  w: number; // plot width
}

// null when the slot is off screen or the plot is too narrow to open it.
export function xrayWarp(view: TimeView, plotWidth: number, time: number): Warp | null {
  const a = xOfSlot(view, plotWidth, time / view.interval);
  const b = a + view.spacing;
  const width = Math.round(plotWidth * XRAY_SHARE);
  if (b <= 0 || a >= plotWidth || width <= view.spacing || plotWidth <= view.spacing) return null;
  const f = (plotWidth - width) / (plotWidth - view.spacing);
  // A slot cut by a plot edge opens as if it sat just inside that edge.
  const A = Math.min(Math.max(a, 0), plotWidth - view.spacing) * f;
  return { a, b, A, B: A + width, f, w: plotWidth };
}

export function warpX(wp: Warp | null, x: number): number {
  if (!wp) return x;
  if (x <= wp.a) return wp.A - (wp.a - x) * wp.f;
  if (x >= wp.b) return wp.B + (x - wp.b) * wp.f;
  return wp.A + ((x - wp.a) * (wp.B - wp.A)) / (wp.b - wp.a);
}

export function unwarpX(wp: Warp | null, x: number): number {
  if (!wp) return x;
  if (x <= wp.A) return wp.a - (wp.A - x) / wp.f;
  if (x >= wp.B) return wp.b + (x - wp.B) / wp.f;
  return wp.a + ((x - wp.A) * (wp.b - wp.a)) / (wp.B - wp.A);
}

export interface XrayStats {
  minutes: number; // 1-minute candles present
  expected: number; // 1-minute slots the candle covers (so far, for the live candle)
  high: number;
  highTime: number; // first minute that reached the high
  low: number;
  lowTime: number; // first minute that reached the low
  first: 'high' | 'low' | 'same' | null; // which extreme came first; null with no data
}

// The 1-minute range a candle covers: [from, to), to exclusive.
export function detailRange(time: number, interval: number): { from: number; to: number } {
  const from = Math.floor(time / interval) * interval;
  return { from, to: from + interval };
}

// `k`: 1-minute candles. Only those in [from, from + expected minutes) count.
// Ties go to the first occurrence.
export function xrayStats(k: Columns, from: number, expected: number): XrayStats {
  const out: XrayStats = { minutes: 0, expected, high: -Infinity, highTime: NaN, low: Infinity, lowTime: NaN, first: null };
  const to = from + expected * MINUTE;
  for (let i = k.lowerBound(from); i < k.length && k.time[i] < to; i++) {
    out.minutes++;
    if (k.high[i] > out.high) { out.high = k.high[i]; out.highTime = k.time[i]; }
    if (k.low[i] < out.low) { out.low = k.low[i]; out.lowTime = k.time[i]; }
  }
  if (out.minutes) out.first = out.highTime === out.lowTime ? 'same' : out.highTime < out.lowTime ? 'high' : 'low';
  return out;
}
