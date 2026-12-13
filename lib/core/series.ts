// One series as the chart shows it: live data at the base interval, history at
// the shown timeframe, and the candles that result from combining the two.
import { Columns } from './columns.ts';
import { SeriesStore, gapsOf, newCounters } from './store.ts';
import type { Candle, Counters, Gaps, SeriesOptions, Update, UpdateResult } from './types.ts';

export class Series {
  options: SeriesOptions;
  readonly counters: Counters = newCounters();
  readonly base: SeriesStore; // live candles at the base interval
  private hist: SeriesStore; // history at the shown timeframe (unused when it is the base)
  private derived = new Columns(); // history + live, at the shown timeframe
  private interval: number;

  constructor(options: SeriesOptions, private baseInterval: number, private max: number) {
    this.options = options;
    this.base = new SeriesStore(baseInterval, max);
    this.interval = baseInterval;
    this.hist = new SeriesStore(baseInterval, max);
  }

  // The candles to draw.
  get shown(): Columns {
    return this.interval === this.baseInterval ? this.base.candles : this.derived;
  }

  gaps(): Gaps {
    return gapsOf(this.shown, this.interval);
  }

  // Until history for the new timeframe arrives, it is built from the base candles held.
  setTimeframe(interval: number): void {
    this.interval = interval;
    this.hist = new SeriesStore(interval, this.max);
    this.rebuild();
  }

  // Returns false when `interval` is neither the base nor the shown timeframe.
  setHistory(candles: readonly Candle[], interval: number, merge: boolean): boolean {
    const store = interval === this.baseInterval ? this.base : interval === this.interval ? this.hist : null;
    if (!store) return false;
    if (merge) for (const c of candles) this.counters[store.applyCandle(c)]++;
    else store.setHistory(candles);
    this.rebuild();
    return true;
  }

  update(u: Update): UpdateResult {
    const result = this.base.apply(u);
    this.counters[result]++;
    if (this.interval !== this.baseInterval && result !== 'duplicate' && result !== 'dropped' && result !== 'invalid') {
      this.combine(Math.floor(u.time / this.interval) * this.interval);
      if (this.derived.length > this.max) this.derived.removeFront(this.derived.length - this.max);
    }
    return result;
  }

  private rebuild(): void {
    if (this.interval === this.baseInterval) return;
    this.derived.copyFrom(this.hist.candles);
    const b = this.base.candles;
    let done = -Infinity;
    for (let i = 0; i < b.length; i++) {
      const bucket = Math.floor(b.time[i] / this.interval) * this.interval;
      if (bucket !== done) this.combine((done = bucket));
    }
    if (this.derived.length > this.max) this.derived.removeFront(this.derived.length - this.max);
  }

  // Writes the shown candle for one bucket from its history candle and the base
  // candles inside it. History gives the open. High and low are the widest of
  // both. The close is the last base candle's close when that candle is the
  // latest data there is: the bucket is the newest one, or the candle is the
  // bucket's final interval. Otherwise the history close stands.
  private combine(bucket: number): void {
    const b = this.base.candles;
    const h = this.hist.candles;
    const lo = b.lowerBound(bucket);
    const hi = b.lowerBound(bucket + this.interval);
    const hIdx = h.indexOf(bucket);
    if (hi === lo) {
      if (hIdx >= 0) this.derived.upsert(bucket, h.open[hIdx], h.high[hIdx], h.low[hIdx], h.close[hIdx]);
      return;
    }
    let open = b.open[lo];
    let high = -Infinity;
    let low = Infinity;
    let close = b.close[hi - 1];
    for (let i = lo; i < hi; i++) {
      if (b.high[i] > high) high = b.high[i];
      if (b.low[i] < low) low = b.low[i];
    }
    if (hIdx >= 0) {
      open = h.open[hIdx];
      if (h.high[hIdx] > high) high = h.high[hIdx];
      if (h.low[hIdx] < low) low = h.low[hIdx];
      const newest = Math.max(h.time[h.length - 1], Math.floor(b.time[b.length - 1] / this.interval) * this.interval);
      const finalInterval = b.time[hi - 1] === bucket + this.interval - this.baseInterval;
      if (bucket !== newest && !finalInterval) close = h.close[hIdx];
    }
    this.derived.upsert(bucket, open, high, low, close);
  }
}
