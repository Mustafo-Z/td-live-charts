// The chart without a screen: data, view state and events. Everything a
// renderer or an input device does goes through this class, so it runs the
// same in a browser, in Node tests, or behind another renderer.
import { priceAtY } from './pricescale.ts';
import { Scene, buildScene, latestButton, type SceneInput, type SceneSeries } from './scene.ts';
import { Series } from './series.ts';
import { clampView, pan, retime, slotAtX, zoomAt, MAX_SPACING, MIN_SPACING, type TimeView } from './timescale.ts';
import { DEFAULT_THEME, TIMEFRAMES, type Candle, type ChartEvents, type ChartOptions, type ChartState, type Integrity, type Revision, type SeriesOptions, type Theme, type Timers, type Update, type UpdateResult, type XrayState } from './types.ts';
import { SeriesStore } from './store.ts';
import { MINUTE, detailRange, unwarpX, xrayStats, xrayWarp } from './xray.ts';

type Listener<K extends keyof ChartEvents> = (payload: ChartEvents[K]) => void;

const RIGHT_PAD = 4; // empty slots kept after the newest candle
const AXIS_SPARE = 14; // px the price axis takes beyond its labels when it has to grow: two more characters

// The host's clock and timer, if it has the usual ones. Looked up by name so
// the core still compiles without DOM or Node typings.
function defaultTimers(): Timers {
  const g = globalThis as unknown as { setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (h: unknown) => void };
  return {
    now: () => Date.now(),
    set: (fn, ms) => {
      const h = g.setTimeout?.(fn, ms) as { unref?: () => void } | undefined;
      h?.unref?.(); // in Node: a waiting stale check does not keep the process alive
      return h;
    },
    clear: (h) => g.clearTimeout?.(h),
  };
}

export class ChartCore {
  #series = new Map<string, Series>();
  #sceneSeries: SceneSeries[] = [];
  #listeners = new Map<string, Set<(payload: any) => void>>();
  #scene = new Scene();
  #theme: Theme;
  #baseInterval: number;
  #max: number;
  #timeframe: string;
  #view: TimeView;
  #placed = false; // the view has been positioned on data
  #width = 0;
  #height = 0;
  #crosshair: { x: number; y: number } | null = null;
  #lastX: number | null = null; // where the pointer last was; outlives the crosshair
  #invalidate: () => void;
  #destroyed = false;
  #honest: boolean;
  #timers: Timers;
  #staleAfter: number;
  #staleTimer: unknown = null;
  #lastUpdateAt = 0; // when the upstream last had data; 0: nothing heard yet, so nothing to be stale about
  #stale = false;
  // The opened candle (X-ray): its 1-minute candles live here, not in the series.
  // Widest price axis drawn for this view. The axis is as wide as its labels;
  // without this, one tick that adds a digit (99.9 to 100.1) would narrow the
  // plot and shift every candle sideways. It grows and does not shrink until the
  // view is a new one: timeframe, series, new history or size. Whenever it has
  // to grow it takes AXIS_SPARE more than it needs.
  #axisMin = 0;
  #axisBeforeXray = 0;
  #xray: { id: string; time: number; status: XrayState['status']; detail: SeriesStore } | null = null;
  #xrayLoad = 0; // number of the latest loadDetail call; older results are ignored
  #loadDetail: ChartOptions['loadDetail'];
  #unavailableText: string;
  #detailFrom: () => number;
  #notice: string | null = null; // one line in the readout, e.g. why a candle did not open
  #loaded = false; // some data has arrived; until then the plot says "Loading history"
  #latest = { x: 0, y: 0, w: 0, h: 0 }; // the "Latest" button, as last drawn

  // onInvalidate: called whenever the next frame would differ from the last.
  constructor(options: ChartOptions = {}, onInvalidate: () => void = () => {}) {
    this.#theme = { ...DEFAULT_THEME, ...options.theme };
    this.#baseInterval = options.baseInterval ?? 60;
    this.#max = options.maxCandles ?? 5000;
    this.#timeframe = options.timeframe ?? '1m';
    this.#view = { interval: intervalOf(this.#timeframe), right: 0, spacing: options.barSpacing ?? 8 };
    this.#invalidate = () => { if (!this.#destroyed) onInvalidate(); }; // nothing is drawn after destroy()
    this.#honest = options.honestData ?? true;
    this.#timers = options.timers ?? defaultTimers();
    this.#staleAfter = options.staleAfterMs ?? 15_000;
    this.#loadDetail = options.loadDetail;
    this.#unavailableText = options.detailUnavailableText ?? '1-minute detail is kept for 2 days';
    this.#detailFrom = options.detailFrom ?? (() => this.#timers.now() / 1000 - 2 * 86400);
  }

  // ---- data ----

  setSeries(id: string, options: SeriesOptions = {}): void {
    if (this.#destroyed) return;
    const existing = this.#series.get(id);
    if (existing) {
      existing.options = { ...existing.options, ...options };
    } else {
      const s = new Series(options, this.#baseInterval, this.#max);
      s.setTimeframe(this.#view.interval);
      s.track = this.#honest;
      s.onRevision = (revision) => this.#emit('revision', { id, revision });
      this.#series.set(id, s);
    }
    this.#axisMin = 0;
    this.#sceneSeries = [...this.#series.values()].map((s) => ({ get columns() { return s.shown; }, options: s.options, marks: s.marks }));
    this.#invalidate();
  }

  // History for the shown timeframe (default) or for the base interval.
  // merge: true keeps what is there and applies the update rules to each candle,
  // which is what a refetch after a reconnect needs. The view never moves.
  setHistory(id: string, candles: readonly Candle[], opts: { timeframe?: string; merge?: boolean } = {}): boolean {
    if (this.#destroyed) return false; // a late fetch or socket message after destroy() is not an error
    const s = this.#need(id);
    this.#loaded = true;
    if (!opts.merge) this.#axisMin = 0;
    const interval = opts.timeframe ? intervalOf(opts.timeframe) : this.#view.interval;
    const ok = this.#follow(() => s.setHistory(candles, interval, opts.merge ?? false, this.#timers.now()));
    if (ok && !opts.merge && interval === this.#view.interval) this.#clamp(); // keep some of the new history on screen
    this.#invalidate();
    return ok;
  }

  // One live tick, or one candle at the base interval.
  update(id: string, u: Update): UpdateResult {
    if (this.#destroyed) return 'dropped';
    const s = this.#need(id);
    this.#loaded = true;
    const k = s.shown;
    const lastBefore = k.length ? k.time[k.length - 1] : NaN;
    const result = this.#follow(() => s.update(u, this.#honest ? this.#timers.now() : 0));
    this.#emit('update', { id, result });
    // The opened candle is the live one: the update also goes into its detail.
    const xr = this.#xray;
    if (xr && xr.id === id && result !== 'invalid' && u.time >= xr.time && u.time < xr.time + this.#view.interval) {
      xr.detail.apply(u);
    }
    if (this.#honest) {
      this.#heard();
      // A candle appended more than one interval after the previous one leaves a gap.
      const shown = s.shown;
      const last = shown.length ? shown.time[shown.length - 1] : NaN;
      if (last - lastBefore > this.#view.interval) {
        this.#emit('gap', { id, from: lastBefore + this.#view.interval, to: last - this.#view.interval, count: (last - lastBefore) / this.#view.interval - 1 });
      }
    }
    if (result !== 'duplicate' && result !== 'dropped' && result !== 'invalid') this.#invalidate();
    return result;
  }

  // The source is alive, and its upstream last had data `silentMs` ago. A feed
  // adapter calls this from the server's heartbeat, so a quiet market (recent
  // tick, nothing new) and a dead upstream (old tick) can be told apart even
  // when no update() arrives. Without heartbeats, only update() counts.
  heartbeat(silentMs = 0): void {
    if (this.#destroyed || !this.#honest || !(silentMs >= 0)) return;
    this.#heard(this.#timers.now() - silentMs);
  }

  // ---- view ----

  // Keeps the time at anchorX in place. Default: where the pointer last was on
  // the chart, else the right edge. On the live edge the view stays on it.
  setTimeframe(timeframe: string, anchorX?: number): void {
    if (this.#destroyed) return;
    const interval = intervalOf(timeframe);
    if (timeframe === this.#timeframe) return;
    const following = this.#following();
    this.#notice = null;
    this.setXray(null); // an opened candle belongs to the timeframe it was opened on
    const x = anchorX ?? this.#lastX ?? this.#plotWidth();
    this.#timeframe = timeframe;
    this.#axisMin = 0;
    for (const s of this.#series.values()) s.setTimeframe(interval);
    retime(this.#view, this.#plotWidth(), x, interval);
    // No clamp here: the new timeframe's history has not arrived yet, and
    // clamping to the few candles held would lose the anchored time.
    if (following) this.#view.right = this.#endSlot() + RIGHT_PAD;
    this.#emit('timeframe', { timeframe, interval });
    this.#rangeChanged();
  }

  resize(width: number, height: number): void {
    if (width === this.#width && height === this.#height) return;
    this.#width = width;
    this.#height = height;
    this.#axisMin = 0;
    this.#invalidate();
  }

  panBy(dx: number): void {
    this.#notice = null;
    pan(this.#view, dx);
    this.#clamp();
    this.#rangeChanged();
  }

  zoomBy(factor: number, anchorX = this.#plotWidth()): void {
    const following = this.#following();
    this.#notice = null;
    // Zooming out stops where every loaded candle, plus the room kept after the
    // newest, fills the plot: past that the view would be wider than the data.
    if (factor < 1) {
      const span = this.#endSlot() - this.#firstSlot() + RIGHT_PAD;
      const fit = span > 0 && this.#width ? Math.min(MAX_SPACING, Math.max(MIN_SPACING, this.#plotWidth() / span)) : MIN_SPACING;
      const spacing = this.#view.spacing;
      factor = Math.max(factor, Math.min(spacing, fit) / spacing);
    }
    zoomAt(this.#view, this.#plotWidth(), anchorX, factor);
    // Zooming while on the live edge keeps the newest candle where it is.
    if (following && anchorX >= this.#plotWidth()) this.#view.right = this.#endSlot() + RIGHT_PAD;
    this.#clamp();
    this.#rangeChanged();
  }

  // Puts `time` (UNIX seconds) in the middle of the plot, as far as the loaded candles allow.
  scrollTo(time: number): void {
    if (!Number.isFinite(time) || !this.#width) return;
    this.#notice = null;
    this.#view.right = time / this.#view.interval + 0.5 + this.#plotWidth() / this.#view.spacing / 2;
    this.#clamp();
    this.#rangeChanged();
  }

  scrollToLive(): void {
    this.#notice = null;
    this.#view.right = this.#endSlot() + RIGHT_PAD;
    this.#rangeChanged();
  }

  setCrosshair(x: number, y: number): void {
    this.#crosshair = { x, y };
    this.#lastX = Math.min(x, this.#plotWidth());
    this.#emit('crosshair', this.#crosshairInfo());
    this.#invalidate();
  }

  clearCrosshair(): void {
    if (!this.#crosshair) return;
    this.#crosshair = null;
    this.#emit('crosshair', null);
    this.#invalidate();
  }

  // Opens the candle that contains `time` to show its 1-minute candles, or
  // closes the open one (null). Only the drawing changes: the view (range, bar
  // spacing) is not touched, so closing puts every candle back where it was.
  // Returns false if there is nothing to open: the 1m timeframe, no candle there,
  // or a candle older than the 1-minute detail the host keeps (the readout says so).
  setXray(time: number | null): boolean {
    if (this.#destroyed) return false;
    if (time === null) {
      if (!this.#xray) return true;
      this.#xray = null;
      this.#axisMin = this.#axisBeforeXray; // the fitted scale's labels go, and so does the room they needed
      this.#xrayLoad++;
      this.#emit('xray', null);
      this.#invalidate();
      return true;
    }
    const interval = this.#view.interval;
    const [id, series] = this.#series.entries().next().value ?? [];
    if (id === undefined || !series || interval <= MINUTE || !(time === time)) return false;
    const { from, to } = detailRange(time, interval);
    if (series.shown.indexOf(from) < 0) return false;
    if (from < this.#detailFrom()) {
      // Not missing data, just detail nobody keeps: say so instead of opening an empty slot.
      if (this.#xray) this.setXray(null);
      this.#say(this.#unavailableText);
      return false;
    }
    const detail = new SeriesStore(MINUTE, interval / MINUTE);
    // Live 1-minute candles the chart already holds for this window.
    const base = series.base.candles;
    if (series.base.interval === MINUTE) {
      for (let i = base.lowerBound(from); i < base.length && base.time[i] < to; i++) detail.applyCandle(base.get(i));
    }
    if (!this.#loadDetail && !detail.candles.length) return false;
    this.#notice = null;
    if (!this.#xray) this.#axisBeforeXray = this.#axisMin;
    const xr = (this.#xray = { id, time: from, status: 'loading' as XrayState['status'], detail });
    const load = ++this.#xrayLoad;
    const done = (empty: string, candles?: readonly Candle[]) => {
      // Closed, reopened elsewhere or destroyed while loading: the result is dropped.
      if (this.#destroyed || load !== this.#xrayLoad || this.#xray !== xr) return;
      // Loaded candles go under the live ones: a minute the chart already built stays.
      if (candles) for (const c of candles) if (c.time >= from && c.time < to && detail.candles.indexOf(detail.bucket(c.time)) < 0) detail.applyCandle(c);
      if (!detail.candles.length) {
        // Nothing to show: close again and say why, rather than leave an empty slot open.
        this.setXray(null);
        this.#say(empty);
        return;
      }
      xr.status = 'ready';
      this.#emit('xray', this.#xrayState());
      this.#invalidate();
    };
    if (!this.#loadDetail) done('');
    else {
      this.#emit('xray', this.#xrayState());
      this.#invalidate();
      let pending: Promise<readonly Candle[]>;
      try {
        pending = Promise.resolve(this.#loadDetail(id, from, to));
      } catch {
        pending = Promise.reject();
      }
      pending.then((candles) => done(this.#unavailableText, Array.isArray(candles) ? candles : []), () => done('1-minute detail could not be loaded'));
    }
    return true;
  }

  // A double click or double tap at x means one thing everywhere: open the
  // candle there, or close the open one. On 1m there is nothing to open.
  activate(x: number): void {
    if (this.#xray) this.setXray(null);
    else this.setXray(Math.floor(this.#slotAt(x)) * this.#view.interval);
  }

  // True if (x, y) is on the "Latest" button, which is drawn while the view is not following.
  overButton(x: number, y: number): boolean {
    const b = this.#latest;
    return b.w > 0 && !this.#following() && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  }

  // A click or tap. Returns true if it pressed the "Latest" button (back to the newest candle).
  press(x: number, y: number): boolean {
    if (!this.overButton(x, y)) return false;
    this.scrollToLive();
    return true;
  }

  // The canvas host calls this after painting a frame.
  painted(): void {
    if (!this.#listeners.get('frame')?.size) return;
    this.#emit('frame', { timeframe: this.#timeframe, candles: this.#series.values().next().value?.shown.length ?? 0 });
  }

  // Escape: closes the opened candle first, then hides the crosshair.
  dismiss(): void {
    if (this.#notice) this.#say(null);
    else if (this.#xray) this.setXray(null);
    else this.clearCrosshair();
  }

  // ---- output ----

  buildScene(width = this.#width, height = this.#height): Scene {
    if (width !== this.#width || height !== this.#height) this.#axisMin = 0;
    this.#width = width;
    this.#height = height;
    const first = this.#series.values().next().value;
    const title = [first?.options.label, this.#timeframe].filter(Boolean).join(' · ');
    const latest = this.#placed && !this.#following() && this.#endSlot() > -Infinity;
    const input: SceneInput = { width, height, theme: this.#theme, view: this.#view, series: this.#sceneSeries, crosshair: this.#crosshair, title, honest: this.#honest, stale: this.#stale, xray: this.#xrayInput(), notice: this.#notice, loading: !this.#loaded, latest, minAxisWidth: this.#axisMin };
    let scene = buildScene(input, this.#scene);
    // The labels need more room than this view has given them (always so on its
    // first frame): take it with AXIS_SPARE on top and build again, so the frame
    // that is drawn already has it. The spare is what lets 99.6 become 100.40
    // without the plot moving; growing only after the fact would still jump once.
    if (this.#loaded && first?.shown.length && width - scene.plotWidth > this.#axisMin) {
      input.minAxisWidth = this.#axisMin = width - scene.plotWidth + AXIS_SPARE;
      scene = buildScene(input, this.#scene);
    }
    latestButton(scene.plotWidth, scene.plotHeight, this.#latest);
    if (!latest) this.#latest.w = 0;
    return scene;
  }

  // A copy of the chart's state. It holds no candles except the last one.
  getCandles(id: string): Candle[] {
    const k = this.#series.get(id)?.shown;
    const out: Candle[] = [];
    if (k) for (let i = 0; i < k.length; i++) out.push(k.get(i));
    return out;
  }

  getState(): ChartState {
    const series: Record<string, ChartState['series'][string]> = {};
    for (const [id, s] of this.#series) {
      const k = s.shown;
      series[id] = Object.freeze({ candles: k.length, last: k.length ? Object.freeze(k.get(k.length - 1)) : null, counters: Object.freeze({ ...s.counters }), gaps: s.gaps() });
    }
    const info = this.#crosshairInfo();
    const plotW = this.#plotWidth();
    return Object.freeze({
      timeframe: this.#timeframe,
      interval: this.#view.interval,
      width: this.#width,
      height: this.#height,
      barSpacing: this.#view.spacing,
      visibleRange: this.#placed ? Object.freeze({ from: slotAtX(this.#view, plotW, 0) * this.#view.interval, to: this.#view.right * this.#view.interval }) : null,
      following: this.#following(),
      crosshair: info ? Object.freeze({ time: info.time, price: info.price }) : null,
      integrity: Object.freeze(this.#integrity()),
      xray: this.#xrayState(),
      series: Object.freeze(series),
    });
  }

  on<K extends keyof ChartEvents>(event: K, fn: Listener<K>): void {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(fn);
  }

  off<K extends keyof ChartEvents>(event: K, fn: Listener<K>): void {
    this.#listeners.get(event)?.delete(fn);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#emit('destroy', undefined);
    if (this.#staleTimer !== null) this.#timers.clear(this.#staleTimer);
    this.#staleTimer = null;
    this.#xray = null;
    this.#xrayLoad++;
    this.#listeners.clear();
    this.#series.clear();
    this.#sceneSeries = [];
  }

  // ---- internals ----

  // Slot coordinate under x, allowing for an opened candle.
  #slotAt(x: number): number {
    const plotW = this.#plotWidth();
    const wp = this.#xray ? xrayWarp(this.#view, plotW, this.#xray.time) : null;
    return slotAtX(this.#view, plotW, unwarpX(wp, x));
  }

  // 1-minute slots the opened candle covers: all of them, or those so far if it is the newest candle.
  #xrayExpected(): number {
    const xr = this.#xray!;
    const full = this.#view.interval / MINUTE;
    const shown = this.#series.get(xr.id)?.shown;
    const k = xr.detail.candles;
    if (!shown?.length || shown.time[shown.length - 1] !== xr.time || !k.length) return full;
    return Math.min(full, (k.time[k.length - 1] - xr.time) / MINUTE + 1);
  }

  #xrayInput(): SceneInput['xray'] {
    const xr = this.#xray;
    if (!xr) return null;
    return { time: xr.time, status: xr.status, detail: xr.detail.candles, expected: this.#xrayExpected(), slots: this.#view.interval / MINUTE };
  }

  #xrayState(): Readonly<XrayState> | null {
    const xr = this.#xray;
    if (!xr) return null;
    const st = xrayStats(xr.detail.candles, xr.time, this.#xrayExpected());
    const has = st.minutes > 0;
    return Object.freeze({
      time: xr.time, from: xr.time, to: xr.time + this.#view.interval, status: xr.status, minutes: st.minutes, expected: st.expected,
      high: has ? st.high : null, highTime: has ? st.highTime : null, low: has ? st.low : null, lowTime: has ? st.lowTime : null, first: st.first,
    });
  }

  #integrity(): Integrity {
    const out: Integrity = { gaps: 0, revisions: 0, revisionsDropped: 0, duplicates: 0, outOfOrder: 0, dropped: 0, stale: this.#stale, staleSeconds: this.#staleSeconds(), lastRevision: null };
    for (const s of this.#series.values()) {
      out.gaps += s.gaps().count;
      out.revisions += s.revisionCount;
      out.revisionsDropped += s.revisionsDropped;
      out.duplicates += s.counters.duplicate;
      out.outOfOrder += s.counters.merged + s.counters.inserted;
      out.dropped += s.counters.dropped;
      const r: Revision | undefined = s.revisions[s.revisions.length - 1];
      if (r && (!out.lastRevision || r.at > out.lastRevision.at)) out.lastRevision = Object.freeze({ ...r });
    }
    return out;
  }

  #staleSeconds(): number {
    return this.#stale ? Math.floor((this.#timers.now() - this.#lastUpdateAt) / 1000) : 0;
  }

  #say(text: string | null): void {
    this.#notice = text || null;
    this.#invalidate();
  }

  // The upstream had data at `at` (default: now, an update arrived). One timer
  // at most is ever waiting: it is not re-armed per update, it checks the time
  // of the last data when it fires.
  #heard(at = this.#timers.now()): void {
    this.#lastUpdateAt = Math.max(this.#lastUpdateAt, at);
    if (this.#stale && this.#timers.now() - this.#lastUpdateAt < this.#staleAfter) {
      this.#stale = false;
      this.#emit('stale', { stale: false, seconds: 0 });
      this.#invalidate();
    }
    if (this.#staleTimer === null) this.#staleTimer = this.#timers.set(() => this.#checkStale(), Math.max(0, this.#staleAfter - (this.#timers.now() - this.#lastUpdateAt)));
  }

  #checkStale(): void {
    this.#staleTimer = null;
    if (this.#destroyed) return;
    const quiet = this.#timers.now() - this.#lastUpdateAt;
    if (quiet < this.#staleAfter) {
      this.#staleTimer = this.#timers.set(() => this.#checkStale(), this.#staleAfter - quiet);
      return;
    }
    if (!this.#stale) this.#invalidate();
    this.#stale = true;
    this.#emit('stale', { stale: true, seconds: this.#staleSeconds() });
    this.#staleTimer = this.#timers.set(() => this.#checkStale(), 1000); // keeps the seconds current
  }

  #need(id: string): Series {
    const s = this.#series.get(id);
    if (!s) throw new Error(`no series "${id}": call setSeries("${id}") first`);
    return s;
  }

  #plotWidth(): number {
    return this.#scene.plotWidth || Math.max(1, this.#width - 64);
  }

  // Slot coordinate just after the newest candle of any series.
  #endSlot(): number {
    let end = -Infinity;
    for (const s of this.#series.values()) {
      const k = s.shown;
      if (k.length) end = Math.max(end, k.time[k.length - 1] / this.#view.interval + 1);
    }
    return end;
  }

  #firstSlot(): number {
    let first = Infinity;
    for (const s of this.#series.values()) {
      const k = s.shown;
      if (k.length) first = Math.min(first, k.time[0] / this.#view.interval);
    }
    return first;
  }

  // The newest candle's slot is on screen, so the view should move with new candles.
  #following(): boolean {
    return this.#placed && this.#view.right >= this.#endSlot();
  }

  // Runs a data change. If the view was on the live edge and candles were added
  // after it, the view moves by the same number of slots; otherwise it stays put.
  #follow<T>(change: () => T): T {
    const before = this.#endSlot();
    const following = this.#following();
    const result = change();
    const after = this.#endSlot();
    if (!this.#placed && after > -Infinity) {
      this.#view.right = after + RIGHT_PAD;
      this.#placed = true;
      this.#emitRange();
    } else if (following && after > before) {
      this.#view.right += after - before;
      this.#emitRange();
    }
    return result;
  }

  #clamp(): void {
    if (!this.#width) return; // not sized yet: nothing to clamp against
    const first = this.#firstSlot();
    if (first < Infinity) clampView(this.#view, this.#plotWidth(), first, this.#endSlot(), RIGHT_PAD);
  }

  #rangeChanged(): void {
    this.#emitRange();
    this.#invalidate();
  }

  #emitRange(): void {
    if (!this.#listeners.get('range')?.size) return;
    this.#emit('range', { from: slotAtX(this.#view, this.#plotWidth(), 0) * this.#view.interval, to: this.#view.right * this.#view.interval });
  }

  #crosshairInfo(): { time: number; price: number; candle: Candle | null } | null {
    const ch = this.#crosshair;
    if (!ch || !this.#scene.plotHeight) return null;
    const time = Math.floor(this.#slotAt(ch.x)) * this.#view.interval;
    const k = this.#sceneSeries[0]?.columns;
    const i = k ? k.indexOf(time) : -1;
    return { time, price: priceAtY(this.#scene.range, this.#scene.plotHeight, ch.y), candle: i >= 0 ? k.get(i) : null };
  }

  #emit<K extends keyof ChartEvents>(event: K, payload: ChartEvents[K]): void {
    const set = this.#listeners.get(event);
    if (set) for (const fn of [...set]) fn(payload);
  }
}

export function intervalOf(timeframe: string): number {
  const seconds = TIMEFRAMES[timeframe];
  if (!seconds) throw new Error(`unknown timeframe "${timeframe}": use one of ${Object.keys(TIMEFRAMES).join(', ')}`);
  return seconds;
}
