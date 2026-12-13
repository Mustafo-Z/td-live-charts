// One series at one interval: candles sorted by time, and the update rules.
// The rules are listed in docs/UPDATE-RULES.md and tested in test/core-store.test.ts.
import { Columns } from './columns.ts';
import type { Candle, Counters, Gaps, Tick, Update, UpdateResult } from './types.ts';

export const isTick = (u: Update): u is Tick => 'price' in u;

// 2100-01-01 in UNIX seconds. A later time is almost always milliseconds passed as
// seconds; accepted, it would open a candle 50,000 years ahead and the live edge
// would follow it for good.
export const MAX_TIME = 4_102_444_800;

export function newCounters(): Counters {
  return { appended: 0, updated: 0, merged: 0, inserted: 0, duplicate: 0, dropped: 0, invalid: 0 };
}

export class SeriesStore {
  readonly candles = new Columns();
  readonly interval: number;
  readonly max: number;
  // lastTs[i]: time of the tick that set candle i's close. A tick only becomes the
  // close if it is not older than that.
  private lastTs: Float64Array;
  private evicted = false; // true once the window has dropped old candles
  private prevTickTime = NaN;
  private prevTickPrice = NaN;

  constructor(interval: number, max: number) {
    this.interval = interval;
    this.max = max;
    this.lastTs = new Float64Array(1024);
  }

  bucket(time: number): number {
    return Math.floor(time / this.interval) * this.interval;
  }

  // Replaces the series. Input may be unsorted or repeat a time; the last one wins.
  // Returns how many candles were invalid and left out, so the caller can count them.
  setHistory(history: readonly Candle[]): number {
    this.candles.clear();
    this.evicted = false;
    this.prevTickTime = this.prevTickPrice = NaN;
    const kept = history.filter(valid);
    const sorted = kept.map((c, i) => ({ c, i })).sort((a, b) => a.c.time - b.c.time || a.i - b.i);
    for (const { c } of sorted) this.write(this.bucket(c.time), c.open, c.high, c.low, c.close, c.time);
    // Every candle but the newest is complete: its close is final, so a tick
    // that turns up later can widen its high or low but not replace its close.
    for (let i = 0; i < this.candles.length - 1; i++) this.lastTs[i] = this.candles.time[i] + this.interval;
    this.trim();
    return history.length - kept.length;
  }

  apply(u: Update): UpdateResult {
    return isTick(u) ? this.applyTick(u) : this.applyCandle(u);
  }

  // A whole candle from the source: it replaces what is stored for its time.
  applyCandle(c: Candle): UpdateResult {
    if (!valid(c)) return 'invalid';
    const k = this.candles;
    const time = this.bucket(c.time);
    const last = k.length ? k.time[k.length - 1] : -Infinity;
    if (time > last) {
      this.write(time, c.open, c.high, c.low, c.close, time);
      this.trim();
      return 'appended';
    }
    const i = k.indexOf(time);
    if (i < 0) return this.insertOld(time, c.open, c.high, c.low, c.close, time);
    if (k.open[i] === c.open && k.high[i] === c.high && k.low[i] === c.low && k.close[i] === c.close) return 'duplicate';
    k.set(i, time, c.open, c.high, c.low, c.close);
    return time === last ? 'updated' : 'merged';
  }

  // One trade price: it opens a candle or widens the one for its time.
  applyTick(t: Tick): UpdateResult {
    if (!Number.isFinite(t.time) || !Number.isFinite(t.price) || t.time >= MAX_TIME) return 'invalid';
    if (t.time === this.prevTickTime && t.price === this.prevTickPrice) return 'duplicate';
    const k = this.candles;
    const time = this.bucket(t.time);
    const last = k.length ? k.time[k.length - 1] : -Infinity;
    if (time >= last) {
      this.prevTickTime = t.time;
      this.prevTickPrice = t.price;
    }
    if (time > last) {
      this.write(time, t.price, t.price, t.price, t.price, t.time);
      this.trim();
      return 'appended';
    }
    const i = k.indexOf(time);
    if (i < 0) return this.insertOld(time, t.price, t.price, t.price, t.price, t.time);
    if (t.price > k.high[i]) k.high[i] = t.price;
    if (t.price < k.low[i]) k.low[i] = t.price;
    if (t.time >= this.lastTs[i]) {
      k.close[i] = t.price;
      this.lastTs[i] = t.time;
    }
    return time === last ? 'updated' : 'merged';
  }

  gaps(): Gaps {
    return gapsOf(this.candles, this.interval);
  }

  private insertOld(time: number, o: number, h: number, l: number, c: number, ts: number): UpdateResult {
    const k = this.candles;
    // Before the window: once old candles have been dropped (or the window is
    // full) nothing older than the first kept candle comes back.
    if (k.length && time < k.time[0] && (this.evicted || k.length >= this.max)) return 'dropped';
    this.write(time, o, h, l, c, ts);
    this.trim();
    return 'inserted';
  }

  // Inserts or replaces in time order; never moves an existing candle.
  private write(time: number, o: number, h: number, l: number, c: number, ts: number): void {
    const k = this.candles;
    const i = k.lowerBound(time);
    if (i === k.length || k.time[i] !== time) {
      if (this.lastTs.length <= k.length) {
        const bigger = new Float64Array(this.lastTs.length * 2);
        bigger.set(this.lastTs);
        this.lastTs = bigger;
      }
      this.lastTs.copyWithin(i + 1, i, k.length);
      k.insertAt(i);
    }
    k.set(i, time, o, h, l, c);
    this.lastTs[i] = ts;
  }

  private trim(): void {
    const k = this.candles;
    const extra = k.length - this.max;
    if (extra <= 0) return;
    this.lastTs.copyWithin(0, extra, k.length);
    k.removeFront(extra);
    this.evicted = true;
  }
}

function valid(c: Candle): boolean {
  return Number.isFinite(c.time) && c.time < MAX_TIME && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close);
}

// Missing intervals between the first and last candle of any sorted columns.
export function gapsOf(k: Columns, interval: number): Gaps {
  const out: Gaps = { count: 0, ranges: [] };
  for (let i = 1; i < k.length; i++) {
    const missing = (k.time[i] - k.time[i - 1]) / interval - 1;
    if (missing <= 0) continue;
    out.count += missing;
    if (out.ranges.length < 50) out.ranges.push({ from: k.time[i - 1] + interval, to: k.time[i] - interval });
  }
  return out;
}
