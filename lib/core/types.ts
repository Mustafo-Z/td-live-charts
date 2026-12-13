// Plain data shapes shared by every layer. Times are UNIX seconds, UTC.

export interface Candle {
  time: number; // start of the candle's interval
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface Tick {
  time: number;
  price: number;
}

// What update() accepts: a tick, or a candle at the chart's base interval.
export type Update = Candle | Tick;

// What happened to one update. Every update gets exactly one of these.
export type UpdateResult =
  | 'appended' // newer than the last candle
  | 'updated' // same interval as the last candle
  | 'merged' // older, merged into the existing candle for its time
  | 'inserted' // older, filled an empty slot
  | 'duplicate' // changed nothing
  | 'dropped' // older than the kept window
  | 'invalid'; // not finite numbers, or a time after 2100 (milliseconds passed as seconds)

export type Counters = Record<UpdateResult, number>;

export interface Gaps {
  count: number; // missing intervals inside the series
  ranges: Array<{ from: number; to: number }>; // first and last missing interval start, at most 50
}

// A closed candle that an update changed afterwards.
export interface Revision {
  time: number; // the candle's interval start
  before: Candle;
  after: Candle;
  at: number; // wall-clock time the change arrived, ms since 1970
  cause: 'late' | 'refetch'; // a late live update, or a history refetch after a reconnect
}

// How far the data can be trusted. Counts are sums over every series.
export interface Integrity {
  gaps: number; // missing intervals inside the loaded range
  revisions: number; // closed candles changed afterwards, in total
  revisionsDropped: number; // of those, how many have left the 500-entry log
  duplicates: number;
  outOfOrder: number; // older updates merged or inserted by time
  dropped: number; // older than the kept window
  stale: boolean; // no update for longer than staleAfterMs
  staleSeconds: number; // seconds since the last update, 0 when not stale
  lastRevision: Readonly<Revision> | null;
}

// Clock and timer the stale check uses. A host without setTimeout supplies its own.
// An opened candle. `time` is the candle's start; the detail is [from, to).
export interface XrayState {
  time: number;
  from: number;
  to: number;
  status: 'loading' | 'ready';
  minutes: number; // 1-minute candles present
  expected: number; // 1-minute slots covered (so far, for the live candle)
  high: number | null;
  highTime: number | null; // first minute at the high
  low: number | null;
  lowTime: number | null; // first minute at the low
  first: 'high' | 'low' | 'same' | null; // which came first
}

export interface Timers {
  now(): number; // ms
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface SeriesOptions {
  type?: 'candles' | 'line';
  label?: string;
  upColor?: string;
  downColor?: string;
  color?: string; // line colour
}

export interface Theme {
  background: string;
  grid: string;
  axis: string;
  text: string;
  up: string;
  down: string;
  line: string;
  crosshair: string;
  gap: string; // band over missing intervals
  gapHatch: string; // hatch lines on that band
  revision: string; // ghost outline and dot on a revised candle
  stale: string; // last-price line and label when the feed is stale
  xray: string; // frame, markers and readout of an opened candle
  xrayFill: string; // background of an opened candle
  font: string;
  fontSize: number;
}

export interface ChartOptions {
  baseInterval?: number; // seconds per live candle, default 60
  timeframe?: string; // '1m' | '5m' | '15m' | '1h' | '4h' | '1D', default '1m'
  maxCandles?: number; // kept per series and timeframe, default 5000
  barSpacing?: number; // CSS pixels per time slot, default 8
  theme?: Partial<Theme>;
  // Honest data: hatch gaps, record and draw revisions, flag a stale feed. Default true.
  honestData?: boolean;
  // Stale after the upstream has been silent this long: no update(), and no
  // heartbeat() reporting a more recent tick. Default 15000. Ticks come in
  // bursts, so a few quiet seconds are a quiet market, not a stale feed.
  staleAfterMs?: number;
  timers?: Timers; // default: Date.now and setTimeout
  // Candle X-ray: returns the 1-minute candles with from <= time < to (UNIX
  // seconds). The chart never fetches anything itself. An empty result means
  // the detail is not available.
  loadDetail?: (seriesId: string, from: number, to: number) => Promise<readonly Candle[]>;
  // Start (UNIX seconds) of the oldest minute loadDetail can return. A candle
  // that begins before it is not opened: setXray returns false and the readout
  // shows detailUnavailableText. Default: 2 days before now.
  detailFrom?: () => number;
  // Shown for a candle older than detailFrom, or when loadDetail returns nothing. Default "1-minute detail is kept for 2 days".
  detailUnavailableText?: string;
}

export interface ChartState {
  readonly timeframe: string;
  readonly interval: number;
  readonly width: number;
  readonly height: number;
  readonly barSpacing: number;
  readonly visibleRange: { readonly from: number; readonly to: number } | null;
  readonly following: boolean; // the view moves with new candles
  readonly crosshair: { readonly time: number; readonly price: number } | null;
  readonly integrity: Readonly<Integrity>;
  readonly xray: Readonly<XrayState> | null; // the opened candle, if any
  readonly series: Readonly<Record<string, {
    readonly candles: number;
    readonly last: Readonly<Candle> | null;
    readonly counters: Readonly<Counters>;
    readonly gaps: Gaps;
  }>>;
}

export interface ChartEvents {
  update: { id: string; result: UpdateResult };
  timeframe: { timeframe: string; interval: number };
  range: { from: number; to: number };
  crosshair: { time: number; price: number; candle: Candle | null } | null;
  revision: { id: string; revision: Revision };
  gap: { id: string; from: number; to: number; count: number }; // first and last missing interval start
  stale: { stale: boolean; seconds: number }; // repeats every second while stale
  xray: Readonly<XrayState> | null;
  // After each painted frame (canvas chart only). candles: how many the first series holds.
  frame: { timeframe: string; candles: number };
  destroy: undefined;
}

export const TIMEFRAMES: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 };

// The colour rule (DECISIONS 28): candles are quiet, muted colours, and the up
// colour is the lighter one, so up and down differ in brightness as well as hue.
// Amber is the one loud colour and only data-quality marks use it: the gap
// hatch and the dashed outline of a candle that changed after it closed.
// X-ray has one colour of its own. Everything else is grey.
export const DEFAULT_THEME: Theme = {
  background: '#0b0e14',
  grid: '#151b26',
  axis: '#1f2633',
  text: '#8a93a3',
  up: '#86b8ae',
  down: '#b85c69',
  line: '#9fb0c8',
  crosshair: '#6b7483',
  gap: '#ffb0201f',
  gapHatch: '#ffb02099',
  revision: '#ffb020',
  stale: '#6b7483',
  xray: '#93a0ff',
  xrayFill: '#93a0ff14',
  font: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
  fontSize: 11,
};
