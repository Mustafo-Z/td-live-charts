import type { EventEmitter } from 'node:events';

export type FeedMode = 'live' | 'replay' | 'sim';

// ts: tick time in UNIX seconds, as the feed stamps it. rt: server receive time in ms.
export interface Tick {
  symbol: string;
  price: number;
  ts: number;
  rt: number;
}

export interface FeedStatus {
  state: string;
  detail: string;
}

// A tick source. Emits 'tick' (Tick) and 'status' (FeedStatus).
export interface Feed extends EventEmitter {
  state: string;
  // Recent past ticks, oldest first, so a chart has something before live ticks arrive.
  // Only replay and sim have one; live history comes from REST.
  history?(): Tick[];
  start(): void;
}
