// Random-walk ticks for building and testing without the live feed. Labelled SIM.
import { EventEmitter } from 'node:events';
import type { Feed, Tick } from '../types.ts';

export class SimFeed extends EventEmitter implements Feed {
  state = 'sim';
  private prices: Record<string, number>;

  constructor(private opts: { symbols: string[]; ratePerSec?: number; historyMinutes?: number }) {
    super();
    this.prices = Object.fromEntries(opts.symbols.map((s) => [s, 50_000]));
  }

  // One tick every 5 s over the past hours; the live walk continues from its last price.
  history(): Tick[] {
    const now = Date.now();
    const steps = ((this.opts.historyMinutes ?? 300) * 60) / 5;
    const out: Tick[] = [];
    for (let i = steps; i >= 1; i--) {
      for (const symbol of this.opts.symbols) out.push({ symbol, price: this.step(symbol), ts: now / 1000 - i * 5, rt: now });
    }
    return out;
  }

  start(): void {
    const rate = this.opts.ratePerSec ?? 5;
    this.emit('status', { state: 'sim', detail: `simulated ticks, ${rate}/s per symbol` });
    setInterval(() => {
      const now = Date.now();
      for (const symbol of this.opts.symbols) this.emit('tick', { symbol, price: this.step(symbol), ts: now / 1000, rt: now });
    }, 1000 / rate);
  }

  private step(symbol: string): number {
    const p = this.prices[symbol] * (1 + gauss() * 0.0002);
    this.prices[symbol] = p;
    return Math.round(p * 100) / 100;
  }
}

function gauss(): number {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// Made-up older candles for replay and sim, so every timeframe has history to
// pan through in development. A random walk backwards from the first real candle.
export function syntheticBars(first: { time: number; open: number }, seconds: number, count: number): Array<{ time: number; open: number; high: number; low: number; close: number }> {
  const out = [];
  let close = first.open;
  const vol = 0.0002 * Math.sqrt(seconds / 5);
  for (let i = 1; i <= count; i++) {
    const open = close * (1 + gauss() * vol);
    const high = Math.max(open, close) * (1 + Math.abs(gauss()) * vol * 0.5);
    const low = Math.min(open, close) * (1 - Math.abs(gauss()) * vol * 0.5);
    out.push({ time: first.time - i * seconds, open: round(open), high: round(high), low: round(low), close: round(close) });
    close = open;
  }
  return out.reverse();
}

const round = (p: number) => Math.round(p * 100) / 100;
