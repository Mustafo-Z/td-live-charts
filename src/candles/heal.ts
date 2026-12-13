// A restart or a dropped upstream connection leaves minutes this server never
// saw. Twelve Data's REST history has them, so they are fetched again and put
// into the holes. Only holes: a candle that ticks built is not touched. What
// REST does not have either stays missing, and the chart hatches it.
import type { Bar, Change } from './store.ts';

export interface HealDeps {
  store: { fillGaps(symbol: string, bars: Bar[], before?: number): Change[] };
  rest: { timeSeries(symbol: string, interval: string, outputsize?: number): Promise<Bar[]> };
  hub: { onCandles(symbol: string, changes: Change[]): void };
  symbols: string[];
  bars?: number; // how far back to look, in minutes
  now?: () => number; // ms
  ok?: () => boolean; // checked again after each fetch: false = do not apply (the feed changed meanwhile)
  log?: (line: string) => void;
}

// Returns how many 1-minute candles were filled. One REST credit per symbol.
export async function healGaps({ store, rest, hub, symbols, bars = 30, now = Date.now, ok = () => true, log = () => {} }: HealDeps): Promise<number> {
  let filled = 0;
  for (const symbol of symbols) {
    try {
      const history = await rest.timeSeries(symbol, '1min', bars);
      if (!ok()) return filled;
      // The minute in progress is not history yet: ticks are still building it.
      const changes = store.fillGaps(symbol, history, Math.floor(now() / 60_000) * 60);
      if (!changes.length) continue;
      hub.onCandles(symbol, changes);
      const minutes = changes.filter((c) => c.interval === '1min');
      filled += minutes.length;
      log(`[heal] ${symbol}: filled ${minutes.length} missing 1min candle(s) from REST: ${minutes.map((c) => new Date(c.candle.time * 1000).toISOString().slice(11, 16)).join(', ')}`);
    } catch (e) {
      log(`[heal] ${symbol} failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  return filled;
}
