// Keeps the demo alive when nobody can touch the server. If the live feed delivers
// no tick for `afterMs` (rejected key, closed socket, silent stream), a replay of
// a recording takes over and the mode says 'replay'. The live feed is never
// stopped: it keeps reconnecting with its own backoff, and its first tick ends
// the replay. Replayed and live prices are never mixed: 'switch' tells the server
// to rebuild its candles for the new mode.
import { EventEmitter } from 'node:events';
import type { Feed, FeedStatus, Tick } from '../types.ts';

export interface Stoppable extends Feed {
  stop(): void;
}

export interface FallbackOptions {
  live: Feed;
  makeReplay: () => Stoppable; // called each time the replay takes over
  // Runs after 'switch'; the replay starts ticking only when it has finished (history first, then ticks).
  prepare?: (to: 'live' | 'replay') => Promise<void> | void;
  afterMs?: number;
  checkMs?: number;
  now?: () => number;
}

// Emits 'tick', 'status', and 'switch' ('live' | 'replay') before the first tick of the new mode.
export class FallbackFeed extends EventEmitter implements Feed {
  mode: 'live' | 'replay' = 'live';
  state = 'connecting';
  fallbacks = 0;
  replay: Stoppable | null = null;
  private lastLiveTick = 0;
  private liveStatus: FeedStatus = { state: 'connecting', detail: '' };
  private timer?: NodeJS.Timeout;
  private afterMs: number;
  private now: () => number;

  constructor(private opts: FallbackOptions) {
    super();
    this.afterMs = opts.afterMs ?? 300_000;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    const { live } = this.opts;
    this.lastLiveTick = this.now(); // the 5 minutes start at boot
    live.on('tick', (tick: Tick) => {
      this.lastLiveTick = this.now();
      if (this.mode === 'replay') this.toLive();
      this.emit('tick', tick);
    });
    live.on('status', (s: FeedStatus) => {
      this.liveStatus = s;
      if (this.mode === 'live') this.status(s.state, s.detail);
      else this.status('replay', `live feed: ${s.state} ${s.detail}`.trim());
    });
    live.start();
    this.timer = setInterval(() => this.check(), this.opts.checkMs ?? 5_000);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.replay?.stop();
    this.replay = null;
  }

  // Public so a test can drive it with its own clock.
  check(): void {
    if (this.mode === 'live' && this.now() - this.lastLiveTick >= this.afterMs) this.toReplay();
  }

  private status(state: string, detail: string): void {
    this.state = state;
    this.emit('status', { state, detail });
  }

  private toReplay(): void {
    let replay: Stoppable;
    try {
      replay = this.opts.makeReplay();
    } catch (e) {
      this.lastLiveTick = this.now(); // no recording: try again after another full wait
      this.emit('status', { state: this.state, detail: `cannot fall back to replay: ${(e as Error).message}` });
      return;
    }
    this.mode = 'replay';
    this.fallbacks++;
    this.replay = replay;
    replay.on('tick', (tick: Tick) => { if (this.replay === replay) this.emit('tick', tick); });
    this.emit('switch', 'replay');
    const ready = Promise.resolve(this.opts.prepare?.('replay')).catch(() => {});
    this.status('replay', `no live tick for ${Math.round(this.afterMs / 1000)} s (live feed: ${this.liveStatus.state} ${this.liveStatus.detail}); replaying a recording, still retrying live`);
    void ready.then(() => { if (this.replay === replay) replay.start(); });
  }

  private toLive(): void {
    this.replay?.stop();
    this.replay = null;
    this.mode = 'live';
    this.emit('switch', 'live');
    void Promise.resolve(this.opts.prepare?.('live')).catch(() => {});
    this.status(this.liveStatus.state, 'live feed is back; replay stopped');
  }
}
