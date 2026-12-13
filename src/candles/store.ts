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
  // repeats: same timestamp and price as the previous tick, so not a new trade.
  // onMinute / wholeSecond: how coarse the feed's timestamps are.
  stats = { ticks: 0, late: 0, tooOld: 0, repeats: 0, onMinute: 0, wholeSecond: 0 };

  constructor({ maxCandles = 3000 } = {}) {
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
