// Browser fan-out. Candles are always exact; only the display stream is conflated:
// each client gets at most one message per `minGapMs`, carrying the latest state of
// every series it watches. A slow client skips frames instead of growing a queue.
import { WebSocket } from 'ws';
import { publicCandle, type Candle, type Change } from '../candles/store.ts';
import type { Tick } from '../types.ts';

interface Client {
  ws: WebSocket;
  subs: Set<string>; // "SYMBOL|interval"
  symbols: Set<string>;
  pendingCandles: Map<string, Candle>;
  pendingTicks: Map<string, Tick>;
  timer: NodeJS.Timeout | null;
  lastSend: number;
}

export class Hub {
  clients = new Set<Client>();
  sent = 0;
  skipped = 0;
  private minGapMs: number;
  private maxBuffered: number;

  constructor({ minGapMs = 33, maxBufferedBytes = 1 << 20 } = {}) {
    this.minGapMs = minGapMs;
    this.maxBuffered = maxBufferedBytes;
  }

  add(ws: WebSocket): void {
    const c: Client = { ws, subs: new Set(), symbols: new Set(), pendingCandles: new Map(), pendingTicks: new Map(), timer: null, lastSend: 0 };
    this.clients.add(c);
    ws.on('message', (raw) => {
      let m: { type?: string; symbol?: string; interval?: string; t0?: number };
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'sub' && m.symbol && m.interval) {
        c.subs.add(`${m.symbol}|${m.interval}`);
        c.symbols.add(m.symbol);
      } else if (m.type === 'unsub' && m.symbol && m.interval) {
        c.subs.delete(`${m.symbol}|${m.interval}`);
        c.symbols = new Set([...c.subs].map((k) => k.split('|')[0]));
      } else if (m.type === 'ping') {
        // Clock sync: the browser works out the server clock offset from t0 and ts.
        ws.send(JSON.stringify({ type: 'pong', t0: m.t0, ts: Date.now() }));
      }
    });
    ws.on('close', () => {
      if (c.timer) clearTimeout(c.timer);
      this.clients.delete(c);
    });
    ws.on('error', () => {});
  }

  onTick(tick: Tick, changes: Change[]): void {
    for (const c of this.clients) {
      if (!c.symbols.has(tick.symbol)) continue;
      c.pendingTicks.set(tick.symbol, tick);
      for (const { interval, candle } of changes) {
        // Keyed by candle time too: when a minute rolls over inside one frame,
        // the closed candle's final state and the new candle are both sent.
        const key = `${tick.symbol}|${interval}`;
        if (c.subs.has(key)) c.pendingCandles.set(`${key}|${candle.time}`, candle);
      }
      this.schedule(c);
    }
  }

  // Candles that changed without a tick (a hole filled from REST history): sent
  // like any other candle update, to the clients watching that series.
  onCandles(symbol: string, changes: Change[]): void {
    for (const c of this.clients) {
      let any = false;
      for (const { interval, candle } of changes) {
        const key = `${symbol}|${interval}`;
        if (!c.subs.has(key)) continue;
        c.pendingCandles.set(`${key}|${candle.time}`, candle);
        any = true;
      }
      if (any) this.schedule(c);
    }
  }

  broadcast(msg: object): void {
    const s = JSON.stringify(msg);
    for (const c of this.clients) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(s);
  }

  private schedule(c: Client): void {
    if (c.timer) return;
    const wait = Math.max(0, this.minGapMs - (Date.now() - c.lastSend));
    c.timer = setTimeout(() => this.flush(c), wait);
  }

  private flush(c: Client): void {
    c.timer = null;
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (c.ws.bufferedAmount > this.maxBuffered) {
      this.skipped++;
      c.timer = setTimeout(() => this.flush(c), this.minGapMs);
      return;
    }
    if (!c.pendingCandles.size && !c.pendingTicks.size) return;
    const candles = [...c.pendingCandles].map(([key, candle]) => {
      const [s, i] = key.split('|');
      return { s, i, c: publicCandle(candle) };
    });
    const ticks = [...c.pendingTicks.values()].map((t) => ({ s: t.symbol, p: t.price, ts: t.ts, rt: t.rt }));
    c.pendingCandles.clear();
    c.pendingTicks.clear();
    c.ws.send(JSON.stringify({ type: 'u', st: Date.now(), candles, ticks }));
    c.lastSend = Date.now();
    this.sent++;
  }
}
