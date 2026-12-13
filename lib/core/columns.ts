// Candles as parallel typed arrays, sorted by time. No object per candle, so a
// frame can read thousands of them without allocating, and the layout ports to
// any language with arrays.
import type { Candle } from './types.ts';

export class Columns {
  time: Float64Array;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  length = 0;

  constructor(capacity = 1024) {
    this.time = new Float64Array(capacity);
    this.open = new Float64Array(capacity);
    this.high = new Float64Array(capacity);
    this.low = new Float64Array(capacity);
    this.close = new Float64Array(capacity);
  }

  clear(): void {
    this.length = 0;
  }

  // Index of the first candle with time >= t (length if none).
  lowerBound(t: number): number {
    let lo = 0;
    let hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.time[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // Index of the candle at exactly t, or -1.
  indexOf(t: number): number {
    const i = this.lowerBound(t);
    return i < this.length && this.time[i] === t ? i : -1;
  }

  set(i: number, time: number, open: number, high: number, low: number, close: number): void {
    this.time[i] = time;
    this.open[i] = open;
    this.high[i] = high;
    this.low[i] = low;
    this.close[i] = close;
  }

  // Opens a slot at index i (i === length appends). The caller fills it with set().
  insertAt(i: number): void {
    if (this.length === this.time.length) this.grow();
    for (const col of this.cols()) col.copyWithin(i + 1, i, this.length);
    this.length++;
  }

  removeFront(n: number): void {
    if (n <= 0) return;
    for (const col of this.cols()) col.copyWithin(0, n, this.length);
    this.length -= n;
  }

  // Writes candle i at time t: replaces the candle there or inserts in time order.
  upsert(time: number, open: number, high: number, low: number, close: number): void {
    const i = this.lowerBound(time);
    if (i === this.length || this.time[i] !== time) this.insertAt(i);
    this.set(i, time, open, high, low, close);
  }

  get(i: number): Candle {
    return { time: this.time[i], open: this.open[i], high: this.high[i], low: this.low[i], close: this.close[i] };
  }

  copyFrom(src: Columns): void {
    while (this.time.length < src.length) this.grow();
    this.time.set(src.time.subarray(0, src.length));
    this.open.set(src.open.subarray(0, src.length));
    this.high.set(src.high.subarray(0, src.length));
    this.low.set(src.low.subarray(0, src.length));
    this.close.set(src.close.subarray(0, src.length));
    this.length = src.length;
  }

  private cols(): Float64Array[] {
    return [this.time, this.open, this.high, this.low, this.close];
  }

  private grow(): void {
    const bigger = (a: Float64Array) => {
      const b = new Float64Array(a.length * 2);
      b.set(a);
      return b;
    };
    this.time = bigger(this.time);
    this.open = bigger(this.open);
    this.high = bigger(this.high);
    this.low = bigger(this.low);
    this.close = bigger(this.close);
  }
}
