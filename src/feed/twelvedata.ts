// Twelve Data real-time price stream. Max 3 connections per key: opening a 4th
// closes the oldest, so only production runs this feed.
import { EventEmitter } from 'node:events';
import { appendFile, mkdir } from 'node:fs/promises';
import { WebSocket } from 'ws';
import type { Feed, Tick } from '../types.ts';

const TD_WS = 'wss://ws.twelvedata.com/v1/quotes/price';
const RECORD_DIR = 'data/recorded';

export class TwelveDataFeed extends EventEmitter implements Feed {
  state = 'connecting';
  subscribed: string[] = [];
  failed: string[] = [];
  lastMsgAt = 0;
  private ws?: WebSocket;
  private attempt = 0;
  private connects = 0;
  private heartbeat?: NodeJS.Timeout;

  constructor(private opts: { apiKey: string; symbols: string[]; record?: boolean }) {
    super();
  }

  start(): void {
    if (!this.opts.apiKey) {
      this.setState('down', 'TWELVE_DATA_API_KEY is not set');
      return;
    }
    if (this.opts.record) mkdir(RECORD_DIR, { recursive: true }).catch(() => {});
    this.connect();
    // Watchdog: heartbeats get answered, so 30 s of silence means a dead socket.
    setInterval(() => {
      if (this.state === 'live' && Date.now() - this.lastMsgAt > 30_000) {
        this.setState('stale', 'no message for 30 s, reconnecting');
        this.ws?.terminate();
      }
    }, 5_000);
  }

  private setState(state: string, detail = ''): void {
    this.state = state;
    this.emit('status', { state, detail });
  }

  private connect(): void {
    this.setState(this.connects ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(`${TD_WS}?apikey=${encodeURIComponent(this.opts.apiKey)}`);
    this.ws = ws;
    ws.on('open', () => {
      this.connects++;
      this.attempt = 0;
      this.lastMsgAt = Date.now();
      ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: this.opts.symbols.join(',') } }));
      this.heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'heartbeat' }));
      }, 10_000);
      this.setState('live', `connected (#${this.connects})`);
    });
    ws.on('message', (raw) => {
      const rt = Date.now();
      this.lastMsgAt = rt;
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.event === 'price') {
        const tick: Tick = { symbol: m.symbol, price: Number(m.price), ts: Number(m.timestamp), rt };
        if (this.opts.record) record(tick);
        this.emit('tick', tick);
      } else if (m.event === 'subscribe-status') {
        this.subscribed = (m.success ?? []).map((s: any) => s.symbol);
        this.failed = (m.fails ?? []).map((s: any) => s.symbol ?? JSON.stringify(s));
        const failed = this.failed.length ? `; failed ${this.failed.join(',')}` : '';
        this.emit('status', { state: this.state, detail: `subscribed ${this.subscribed.join(',') || 'none'}${failed}` });
      } else if (m.status === 'error' || m.event === 'error') {
        this.emit('status', { state: this.state, detail: `upstream error: ${JSON.stringify(m).slice(0, 200)}` });
      }
    });
    ws.on('error', () => {}); // 'close' follows and handles the retry
    ws.on('close', (code) => {
      clearInterval(this.heartbeat);
      // Backoff doubles from 0.5 s to 30 s; jitter stops reconnects lining up.
      const wait = Math.min(30_000, 500 * 2 ** this.attempt++) + Math.random() * 500;
      this.setState('reconnecting', `closed (${code}), retry in ${Math.round(wait)} ms`);
      setTimeout(() => this.connect(), wait);
    });
  }
}

// One JSON line per tick, so a recording can be replayed with FEED=replay.
function record(t: Tick): void {
  const file = `${RECORD_DIR}/ticks-${new Date().toISOString().slice(0, 10)}.jsonl`;
  appendFile(file, JSON.stringify({ symbol: t.symbol, price: t.price, ts: t.ts }) + '\n').catch(() => {});
}
