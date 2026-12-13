// Candle store: builds OHLC candles from raw ticks for every interval at once.
// One code path for live, replayed and simulated ticks.
import type { Tick } from '../types.ts';

export const INTERVALS: Record<string, number> = { '1min': 60, '5min': 300, '15min': 900, '1h': 3600, '4h': 14400, '1day': 86400 };

export interface Candle {
  time: number; // bucket start, UNIX seconds, UTC
  open: number;
  high: number;
  low: number;
  close: number;
  ticks: number; // ticks that built it; 0 for a candle that came only from REST
  firstTs: number; // timestamp of the tick that set open
  lastTs: number; // timestamp of the tick that set close
}

export type Bar = Pick<Candle, 'time' | 'open' | 'high' | 'low' | 'close'>;
export interface Change {
  interval: string;
  candle: Candle;
}

export function bucketStart(ts: number, seconds: number): number {
  return Math.floor(ts / seconds) * seconds;
}

export class CandleStore {
  private series = new Map<string, Candle[]>(); // "SYMBOL|interval" -> candles sorted by time
  private last = new Map<string, Tick>(); // symbol -> latest tick by timestamp
  private max: number;
  private healed = new WeakSet<Candle>(); // higher-interval candles started by fillGaps, still being put together
  // repeats: same timestamp and price as the previous tick, so not a new trade.
  // onMinute / wholeSecond: how coarse the feed's timestamps are.
  // filled: 1-minute candles added from REST where no tick had built one (fillGaps).
  stats = { ticks: 0, late: 0, tooOld: 0, repeats: 0, onMinute: 0, wholeSecond: 0, filled: 0 };

  constructor({ maxCandles = 5000 } = {}) {
    this.max = maxCandles;
  }

  // The newest `limit` candles, or only those from `since` (UNIX seconds) on.
  get(symbol: string, interval: string, limit = 500, since = -Infinity): Candle[] {
    return (this.series.get(`${symbol}|${interval}`) ?? []).slice(-limit).filter((c) => c.time >= since);
  }

  // Forget every candle: the feed changed (live <-> replay) and the two must not mix.
  clear(): void {
    this.series.clear();
    this.last.clear();
  }

  lastTick(symbol: string): Tick | undefined {
    return this.last.get(symbol);
  }

  // Returns the candles that changed, one per interval.
  applyTick(tick: Tick): Change[] {
    const { symbol, price, ts } = tick;
    if (!Number.isFinite(price) || !Number.isFinite(ts)) return [];
    this.stats.ticks++;
    if (ts % 60 === 0) this.stats.onMinute++;
    if (Number.isInteger(ts)) this.stats.wholeSecond++;

    const prev = this.last.get(symbol);
    if (prev && prev.ts === ts && prev.price === price) {
      this.stats.repeats++;
      this.last.set(symbol, tick);
      return [];
    }
    if (!prev || ts >= prev.ts) this.last.set(symbol, tick);
    else this.stats.late++;

    const changed: Change[] = [];
    for (const [interval, seconds] of Object.entries(INTERVALS)) {
      const candle = this.upsert(symbol, interval, bucketStart(ts, seconds), price, ts);
      if (candle) changed.push({ interval, candle });
    }
    return changed;
  }

  private upsert(symbol: string, interval: string, time: number, price: number, ts: number): Candle | null {
    const key = `${symbol}|${interval}`;
    let arr = this.series.get(key);
    if (!arr) this.series.set(key, (arr = []));
    const newest = arr[arr.length - 1];

    if (!newest || time > newest.time) {
      const c: Candle = { time, open: price, high: price, low: price, close: price, ticks: 1, firstTs: ts, lastTs: ts };
      arr.push(c);
      if (arr.length > this.max) arr.splice(0, arr.length - this.max);
      return c;
    }
    const c = time === newest.time ? newest : findByTime(arr, time);
    if (!c) {
      this.stats.tooOld++;
      return null;
    }
    if (price > c.high) c.high = price;
    if (price < c.low) c.low = price;
    // Ticks can arrive out of order. Compare timestamps first; on a tie, arrival
    // order decides: the later arrival is the close, the earlier one stays the open.
    if (ts >= c.lastTs) {
      c.close = price;
      c.lastTs = ts;
    }
    if (ts < c.firstTs) {
      c.open = price;
      c.firstTs = ts;
    }
    c.ticks++;
    return c;
  }

  // Merge REST history in. A candle no tick has touched is taken as is. For one
  // that ticks have touched, REST saw the whole bucket and the ticks may not have:
  // take the REST open, widen the range, keep the tick-built close.
  mergeHistory(symbol: string, interval: string, history: Bar[]): number {
    const key = `${symbol}|${interval}`;
    const byTime = new Map((this.series.get(key) ?? []).map((c) => [c.time, c]));
    for (const h of history) {
      const c = byTime.get(h.time);
      if (!c) {
        byTime.set(h.time, { time: h.time, open: h.open, high: h.high, low: h.low, close: h.close, ticks: 0, firstTs: h.time, lastTs: h.time });
      } else {
        c.open = h.open;
        c.firstTs = Math.min(c.firstTs, h.time);
        c.high = Math.max(c.high, h.high);
        c.low = Math.min(c.low, h.low);
      }
    }
    const merged = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-this.max);
    this.series.set(key, merged);
    return merged.length;
  }

  // Heal holes from REST history: a 1-minute bar is added only where this store
  // has no candle. A candle that exists, built from ticks or loaded before, is
  // left exactly as it is. Bars from `before` on are skipped (the minute still
  // forming), and so are bars older than the oldest candle (that is the boot
  // backfill's range, not a hole). Each added minute is also folded into the
  // higher intervals, which missed it too. Returns what changed, per interval.
  fillGaps(symbol: string, bars: Bar[], before = Infinity): Change[] {
    const key = `${symbol}|1min`;
    const arr = this.series.get(key);
    if (!arr?.length) return [];
    const have = new Set(arr.map((c) => c.time));
    const oldest = arr[0].time;
    const changes: Change[] = [];
    const added: Candle[] = [];
    for (const b of bars) {
      if (b.time >= before || b.time <= oldest || have.has(b.time)) continue;
      if (![b.open, b.high, b.low, b.close].every(Number.isFinite)) continue;
      const c: Candle = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, ticks: 0, firstTs: b.time, lastTs: b.time };
      added.push(c);
      have.add(b.time);
      changes.push({ interval: '1min', candle: c });
    }
    if (!added.length) return [];
    this.series.set(key, [...arr, ...added].sort((a, b) => a.time - b.time).slice(-this.max));
    this.stats.filled += added.length;
    for (const [interval, seconds] of Object.entries(INTERVALS)) {
      if (interval === '1min') continue;
      const touched = new Set<Candle>();
      for (const m of added) {
        const c = this.fold(symbol, interval, bucketStart(m.time, seconds), m);
        if (c) touched.add(c);
      }
      for (const candle of touched) changes.push({ interval, candle });
    }
    return changes;
  }

  // One healed minute into the candle of a higher interval that contains it:
  // the range widens, and open or close moves only if the minute is before the
  // first or after the last thing that candle has seen. No candle there: the
  // minute starts one, unless it is older than everything kept.
  private fold(symbol: string, interval: string, time: number, m: Candle): Candle | null {
    const key = `${symbol}|${interval}`;
    const arr = this.series.get(key);
    if (!arr?.length || time < arr[0].time) return null;
    let c = findByTime(arr, time);
    if (!c) {
      c = { time, open: m.open, high: m.high, low: m.low, close: m.close, ticks: 0, firstTs: m.time, lastTs: m.time };
      arr.push(c);
      arr.sort((a, b) => a.time - b.time);
      if (arr.length > this.max) arr.splice(0, arr.length - this.max);
      this.healed.add(c);
      return c;
    }
    // A candle that came whole from REST already covers this minute.
    if (c.ticks === 0 && !this.healed.has(c)) return null;
    if (m.high > c.high) c.high = m.high;
    if (m.low < c.low) c.low = m.low;
    if (m.time < c.firstTs) { c.open = m.open; c.firstTs = m.time; }
    if (m.time > c.lastTs) { c.close = m.close; c.lastTs = m.time; }
    return c;
  }

  // 'minute', 'second' or 'sub-second': the finest step seen in tick timestamps so far.
  timestampResolution(): string | null {
    const { ticks, onMinute, wholeSecond } = this.stats;
    if (!ticks) return null;
    if (onMinute === ticks) return 'minute';
    return wholeSecond === ticks ? 'second' : 'sub-second';
  }
}

function findByTime(arr: Candle[], time: number): Candle | null {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = arr[mid].time;
    if (t === time) return arr[mid];
    if (t < time) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

// Public shape for the API and the browser: no internal fields.
export function publicCandle(c: Candle) {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, ticks: c.ticks };
}
