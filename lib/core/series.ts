// One series as the chart shows it: live data at the base interval, history at
// the shown timeframe, and the candles that result from combining the two.
import { Columns } from './columns.ts';
import { SeriesStore, gapsOf, newCounters } from './store.ts';
import type { Candle, Counters, Gaps, Revision, SeriesOptions, Update, UpdateResult } from './types.ts';

export const REVISION_LOG = 500;

// What the scene needs to mark one revised candle.
export interface RevisionMark {
  first: Revision; // its `before` is the candle as first shown
  last: Revision;
  n: number; // entries in the log for this candle
}

export class Series {
  options: SeriesOptions;
  readonly counters: Counters = newCounters();
  readonly base: SeriesStore; // live candles at the base interval
  private hist: SeriesStore; // history at the shown timeframe (unused when it is the base)
  private derived = new Columns(); // history + live, at the shown timeframe
  private interval: number;
  // Revisions: closed candles that changed afterwards. The log is bounded; marks
  // index it by candle time for the scene.
  readonly revisions: Revision[] = [];
  readonly marks = new Map<number, RevisionMark>();
  revisionCount = 0;
  revisionsDropped = 0;
  track = true; // false: do not record revisions (honestData off)
  onRevision: ((r: Revision) => void) | null = null;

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
    if (interval !== this.interval) {
      // Revisions are about candles of one timeframe; they do not carry over.
      this.revisions.length = 0;
      this.marks.clear();
    }
    this.interval = interval;
    this.hist = new SeriesStore(interval, this.max);
    this.rebuild();
  }

  // Returns false when `interval` is neither the base nor the shown timeframe.
  setHistory(candles: readonly Candle[], interval: number, merge: boolean, at = 0): boolean {
    const store = interval === this.baseInterval ? this.base : interval === this.interval ? this.hist : null;
    if (!store) return false;
    if (!merge) {
      this.counters.invalid += store.setHistory(candles); // left out, but counted, as in a merge
      this.rebuild();
      return true;
    }
    // A refetch: remember every closed candle it touches, merge, then compare.
    const k = this.shown;
    const newest = k.length ? k.time[k.length - 1] : -Infinity;
    const before = new Map<number, Candle>();
    if (this.track) {
      for (const c of candles) {
        const bucket = Math.floor(c.time / this.interval) * this.interval;
        const i = bucket < newest && !before.has(bucket) ? k.indexOf(bucket) : -1;
        if (i >= 0) before.set(bucket, k.get(i));
      }
    }
    for (const c of candles) this.counters[store.applyCandle(c)]++;
    this.rebuild();
    for (const [bucket, was] of before) this.compare(bucket, was, at, 'refetch');
    return true;
  }

  // `at`: wall-clock ms, stamped on a revision if this update causes one.
  update(u: Update, at = 0): UpdateResult {
    const bucket = Math.floor(u.time / this.interval) * this.interval;
    const k = this.shown;
    // Only an update for a candle older than the newest one can be a revision.
    const i = this.track && k.length && bucket < k.time[k.length - 1] ? k.indexOf(bucket) : -1;
    const was = i >= 0 ? k.get(i) : null;
    const result = this.base.apply(u);
    this.counters[result]++;
    if (result === 'duplicate' || result === 'dropped' || result === 'invalid') return result;
    if (this.interval !== this.baseInterval) {
      this.combine(bucket);
      if (this.derived.length > this.max) this.derived.removeFront(this.derived.length - this.max);
    }
    if (was) this.compare(bucket, was, at, 'late');
    return result;
  }

  // Records a revision if the shown candle at `time` no longer equals `was`.
  private compare(time: number, was: Candle, at: number, cause: Revision['cause']): void {
    const k = this.shown;
    const i = k.indexOf(time);
    if (i < 0) return;
    if (k.open[i] === was.open && k.high[i] === was.high && k.low[i] === was.low && k.close[i] === was.close) return;
    const r: Revision = { time, before: was, after: k.get(i), at, cause };
    this.revisions.push(r);
    this.revisionCount++;
    const mark = this.marks.get(time);
    if (mark) { mark.last = r; mark.n++; }
    else this.marks.set(time, { first: r, last: r, n: 1 });
    if (this.revisions.length > REVISION_LOG) {
      const old = this.revisions.shift()!;
      this.revisionsDropped++;
      const m = this.marks.get(old.time)!;
      if (--m.n === 0) this.marks.delete(old.time);
      else if (m.first === old) m.first = this.revisions.find((x) => x.time === old.time)!;
    }
    this.onRevision?.(r);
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
