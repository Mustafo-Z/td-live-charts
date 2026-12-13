// Public API. The demo, the examples and the test harness use only this file.
import { mount } from './canvas/mount.ts';
import { ChartCore } from './core/chart.ts';
import type { Scene } from './core/scene.ts';
import { DEFAULT_THEME, type Candle, type ChartEvents, type ChartOptions, type ChartState, type SeriesOptions, type Update, type UpdateResult } from './core/types.ts';

export type { Candle, Tick, Update, UpdateResult, ChartOptions, ChartState, ChartEvents, SeriesOptions, Theme, Counters, Gaps, Revision, Integrity, Timers, XrayState } from './core/types.ts';
export type { Scene, DrawCommand } from './core/scene.ts';
export { TIMEFRAMES } from './core/types.ts';

export interface HistoryOptions {
  timeframe?: string; // which timeframe the candles are for; default: the shown one
  merge?: boolean; // keep existing candles and merge these in (reconnect refetch)
}

interface ChartData {
  // Adds a series or changes its options. The first series owns the legend.
  setSeries(id: string, options?: SeriesOptions): void;
  // Sets history for the shown timeframe or the base interval. Returns false if
  // the candles are for neither (a response that arrived after a timeframe switch).
  setHistory(id: string, candles: readonly Candle[], options?: HistoryOptions): boolean;
  // Applies one live tick or one base-interval candle; returns what happened to it.
  update(id: string, update: Update): UpdateResult;
  setTimeframe(timeframe: string): void;
  // Moves the view so `time` (UNIX seconds) is in the middle, e.g. to show a gap from getState().
  scrollTo(time: number): void;
  // Candle X-ray: opens the candle that contains `time` (UNIX seconds) to show
  // its 1-minute candles, loaded with the `loadDetail` option; null closes it.
  // False if there is nothing to open: the 1m timeframe, no candle there, or a
  // candle older than the 1-minute detail the host keeps (see `detailFrom`).
  setXray(time: number | null): boolean;
  // The data source is alive and its upstream last had data `silentMs` ago.
  // Call it from your server's heartbeat; it feeds the stale check (`staleAfterMs`).
  heartbeat(silentMs?: number): void;
  on<K extends keyof ChartEvents>(event: K, fn: (payload: ChartEvents[K]) => void): void;
  off<K extends keyof ChartEvents>(event: K, fn: (payload: ChartEvents[K]) => void): void;
  // A frozen snapshot: view, counters, gaps. Never the series itself.
  getState(): ChartState;
  // A copy of the candles of the shown timeframe, oldest first. For tests and
  // exports: the chart itself never needs it, and it allocates one object per candle.
  getCandles(id: string): Candle[];
  destroy(): void;
}

export interface Chart extends ChartData {
  // No arguments: fit the container again. With both: take a fixed size in CSS pixels.
  resize(width?: number, height?: number): void;
}

export interface HeadlessChart extends ChartData {
  resize(width: number, height: number): void;
  // What an input device does, for a host that has its own (tests, Flutter, a worker).
  panBy(dx: number): void;
  zoomBy(factor: number, anchorX?: number): void;
  scrollToLive(): void;
  setCrosshair(x: number, y: number): void;
  clearCrosshair(): void;
  // A click or tap at (x, y): true if it pressed the "Latest" button.
  press(x: number, y: number): boolean;
  // The draw commands for one frame. The returned scene is reused by the next call.
  buildScene(width?: number, height?: number): Scene;
}

export function createChart(container: HTMLElement, options: ChartOptions = {}): Chart {
  let invalidate = () => {};
  const core = new ChartCore(options, () => invalidate());
  const view = mount(container, core, options.theme?.font ?? DEFAULT_THEME.font);
  invalidate = view.invalidate;
  return {
    ...dataMethods(core),
    resize: (width, height) => view.resize(width, height),
    destroy() {
      view.disposables.dispose();
      core.destroy();
    },
  };
}

// The same chart with no screen: for Node, tests, and other renderers.
export function createHeadlessChart(options: ChartOptions = {}): HeadlessChart {
  const core = new ChartCore(options);
  return {
    ...dataMethods(core),
    resize: (width, height) => core.resize(width, height),
    buildScene: (width, height) => core.buildScene(width, height),
    panBy: (dx) => core.panBy(dx),
    zoomBy: (factor, anchorX) => core.zoomBy(factor, anchorX),
    scrollToLive: () => core.scrollToLive(),
    setCrosshair: (x, y) => core.setCrosshair(x, y),
    clearCrosshair: () => core.clearCrosshair(),
    press: (x, y) => core.press(x, y),
    destroy: () => core.destroy(),
  };
}

// The core stays inside these closures: nothing on the returned object leads to the series.
function dataMethods(core: ChartCore): Omit<ChartData, 'destroy'> {
  return {
    setSeries: (id, options) => core.setSeries(id, options),
    setHistory: (id, candles, options) => core.setHistory(id, candles, options),
    update: (id, update) => core.update(id, update),
    setTimeframe: (timeframe) => core.setTimeframe(timeframe),
    setXray: (time) => core.setXray(time),
    heartbeat: (silentMs) => core.heartbeat(silentMs),
    on: (event, fn) => core.on(event, fn),
    off: (event, fn) => core.off(event, fn),
    getState: () => core.getState(),
    getCandles: (id) => core.getCandles(id),
    scrollTo: (time) => core.scrollTo(time),
  };
}
