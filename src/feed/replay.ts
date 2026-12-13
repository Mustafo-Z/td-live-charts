// Replays a recorded JSONL file in a loop, shifted to now. Labelled REPLAY.
// Timestamps keep the recording's resolution: the shift is a whole number of
// minutes, so ticks the feed stamped on the minute stay on the minute. Ticks that
// share a timestamp are spread over the time until the next one, as they arrived.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import type { Feed, Tick } from '../types.ts';

type Row = { symbol: string; price: number; ts: number };

export class ReplayFeed extends EventEmitter implements Feed {
  state = 'replay';
  private rows: Row[];
  get spanSeconds(): number { return this.span; }
  private span: number; // seconds one pass of the recording covers
  private base: number; // wall-clock second the current pass started at
  private timers = new Set<NodeJS.Timeout>();
  private stopped = false;

  constructor(private opts: { file: string; symbols: string[]; historyMinutes?: number }) {
    super();
    this.rows = readFileSync(opts.file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row)
      .filter((r) => opts.symbols.includes(r.symbol));
    if (!this.rows.length) throw new Error(`replay file ${opts.file} has no ticks for ${opts.symbols.join(',')}`);
    this.span = Math.ceil((this.rows.at(-1)!.ts - this.rows[0].ts + 1) / 60) * 60;
    this.base = Math.floor(Date.now() / 60_000) * 60;
  }

  // Earlier passes of the same recording, ending where the live loop starts.
  history(): Tick[] {
    const passes = Math.ceil(((this.opts.historyMinutes ?? 300) * 60) / this.span);
    const rt = Date.now();
    const out: Tick[] = [];
    for (let p = passes; p >= 1; p--) {
      const shift = this.base - p * this.span - this.rows[0].ts;
      for (const r of this.rows) out.push({ symbol: r.symbol, price: r.price, ts: r.ts + shift, rt });
    }
    return out;
  }

  start(): void {
    this.emit('status', { state: 'replay', detail: `${this.rows.length} recorded ticks from ${this.opts.file}, looping` });
    this.pass();
  }

  private pass(): void {
    const { rows, span, base } = this;
    const shift = base - rows[0].ts;
    for (let i = 0; i < rows.length; ) {
      let j = i;
      while (j < rows.length && rows[j].ts === rows[i].ts) j++;
      const start = rows[i].ts + shift;
      const end = j < rows.length ? rows[j].ts + shift : base + span;
      for (let k = i; k < j; k++) {
        const r = rows[k];
        const at = (start + ((k - i) / (j - i)) * (end - start)) * 1000;
        this.later(() => this.emit('tick', { symbol: r.symbol, price: r.price, ts: start, rt: Date.now() }), at - Date.now());
      }
      i = j;
    }
    this.base = base + span;
    this.later(() => this.pass(), this.base * 1000 - Date.now());
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private later(fn: () => void, ms: number): void {
    if (this.stopped) return;
    // Already due (a pass that is running late): 0, not a negative delay, which Node warns about.
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, Math.max(0, ms));
    this.timers.add(t);
  }
}
