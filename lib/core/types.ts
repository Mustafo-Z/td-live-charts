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
  | 'invalid'; // not finite numbers

export type Counters = Record<UpdateResult, number>;

export interface Gaps {
  count: number; // missing intervals inside the series
  ranges: Array<{ from: number; to: number }>; // first and last missing interval start, at most 50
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
  gap: string;
  font: string;
  fontSize: number;
}

export interface ChartOptions {
  baseInterval?: number; // seconds per live candle, default 60
  timeframe?: string; // '1m' | '5m' | '15m' | '1h' | '4h' | '1D', default '1m'
  maxCandles?: number; // kept per series and timeframe, default 5000
  barSpacing?: number; // CSS pixels per time slot, default 8
  theme?: Partial<Theme>;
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
  destroy: undefined;
}

export const TIMEFRAMES: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 };

export const DEFAULT_THEME: Theme = {
  background: '#0b0e14',
  grid: '#151b26',
  axis: '#1f2633',
  text: '#8b949e',
  up: '#26a69a',
  down: '#ef5350',
  line: '#58a6ff',
  crosshair: '#6e7681',
  gap: '#3a2a0755',
  font: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
  fontSize: 11,
};
