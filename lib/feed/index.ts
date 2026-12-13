// Optional feed adapter: one WebSocket with reconnect, and a history fetch on
// every (re)connect. It only calls the chart's public API; the chart itself
// never opens a socket.
import type { Candle, Chart, HeadlessChart, Update } from '../index.ts';

export interface FeedOptions {
  url: string;
  seriesId: string;
  // History for a timeframe. `since` is set on a refetch: return candles from that time on.
  history(timeframe: string, since?: number): Promise<Candle[]>;
  // Turns one socket message into updates for the series (or none).
  parse(message: unknown): Update | Update[] | null | undefined;
  // If the message is the server's heartbeat: how long its upstream has been
  // silent, in ms (null if it does not know). Anything else: undefined. The
  // answer goes to chart.heartbeat(), which decides when the feed is stale.
  heartbeat?(message: unknown): number | null | undefined;
  // No message of any kind for this long: the connection is treated as dead and
  // reopened. Default 6000, three of a 2 s heartbeat. 0 turns the check off.
  serverTimeoutMs?: number;
  // Called as soon as the socket opens: send subscriptions here. Updates that
  // arrive before the history is on the chart are held and applied after it.
  onOpen?(send: (message: unknown) => void): void;
  onStatus?(status: 'connecting' | 'open' | 'reconnecting' | 'closed'): void;
  baseTimeframe?: string; // timeframe of the live updates, default '1m'
  // A timeframe's history is kept this long after it was fetched, so switching
  // back shows it at once; it is then refreshed from its last complete candle
  // on, merged. Default 120000. 0 keeps nothing.
  historyTtlMs?: number;
  // History for `timeframe` is on the chart: 'network' (just fetched) or 'cache'.
  onHistory?(timeframe: string, source: 'network' | 'cache'): void;
}

export interface Feed {
  // Starts the history request for a timeframe the user is about to pick (the
  // pointer is on its button, say). A switch within historyTtlMs uses the answer.
  prefetch(timeframe: string): void;
  close(): void;
}

const FRESH_MS = 3000; // a fetch this recent is used as it is, without a refresh
const HELD_MAX = 2000; // updates kept while history loads; older ones are covered by the history itself

export function connectFeed(chart: Chart | HeadlessChart, options: FeedOptions): Feed {
  const { seriesId: id, baseTimeframe: base = '1m' } = options;
  const timeout = options.serverTimeoutMs ?? 6000;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let heardAt = 0;
  let attempt = 0;
  let closed = false;
  let loaded = ''; // timeframe whose history is on the chart
  let loading = 0; // (re)connect history loads in flight: live updates are held meanwhile
  const held: Update[] = [];
  const ttl = options.historyTtlMs ?? 120_000;
  // Histories fetched in the last `ttl` ms, by timeframe: at most one per timeframe, dropped when old.
  const kept = new Map<string, { at: number; candles: Promise<Candle[]> }>();

  // First load replaces; a reload after a reconnect merges from the last candle
  // on, so nothing is duplicated and the user's zoom and pan are kept.
  const fetchKept = (timeframe: string): { at: number; candles: Promise<Candle[]> } => {
    const now = Date.now();
    for (const [tf, k] of kept) if (now - k.at >= ttl) kept.delete(tf);
    let entry = kept.get(timeframe);
    if (!entry) {
      const made = (entry = { at: now, candles: options.history(timeframe) });
      if (ttl > 0) kept.set(timeframe, made);
      made.candles.catch(() => { if (kept.get(timeframe) === made) kept.delete(timeframe); });
    }
    return entry;
  };
  const load = async (): Promise<void> => {
    const { timeframe, series } = chart.getState();
    let since = loaded === timeframe ? series[id]?.last?.time : undefined;
    let candles: Candle[];
    if (since !== undefined) candles = await options.history(timeframe, since);
    else {
      const entry = fetchKept(timeframe);
      candles = await entry.candles;
      if (closed || chart.getState().timeframe !== timeframe) return; // switched again meanwhile
      const age = Date.now() - entry.at;
      if (age >= FRESH_MS && candles.length > 1) {
        // Kept from an earlier visit: show it now, then fetch what changed. Its
        // last candle was still forming when it was fetched, so it is left out
        // and comes back with the refresh instead of being "revised" by it.
        if (!chart.setHistory(id, candles.slice(0, -1), { timeframe })) return;
        loaded = timeframe;
        options.onHistory?.(timeframe, 'cache');
        since = candles[candles.length - 2].time;
        candles = await options.history(timeframe, since);
      }
    }
    if (closed) return;
    if (chart.setHistory(id, candles, { timeframe, merge: since !== undefined })) {
      loaded = timeframe;
      if (since === undefined) options.onHistory?.(timeframe, 'network');
    }
    // Live updates are base-interval candles, so the base series needs the same refetch.
    if (timeframe !== base && since !== undefined) {
      const recent = await options.history(base, since);
      if (!closed) chart.setHistory(id, recent, { timeframe: base, merge: true });
    }
  };
  const safeLoad = () => load().catch(() => {});
  // History and socket in parallel: the socket subscribes at once, and what it
  // delivers before the history is set waits here, in arrival order.
  const loadHolding = (): void => {
    loading++;
    safeLoad().then(() => {
      if (--loading || closed) return;
      for (const u of held) chart.update(id, u);
      held.length = 0;
    });
  };
  const apply = (u: Update): void => {
    if (!loading) chart.update(id, u);
    else if (held.push(u) > HELD_MAX) held.shift();
  };

  const stopWatch = (): void => {
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
  };
  const retry = (): void => {
    stopWatch();
    // Backoff doubles from 0.5 s to 10 s; jitter stops clients reconnecting in step.
    const wait = Math.min(10_000, 500 * 2 ** attempt++) + Math.random() * 250;
    options.onStatus?.('reconnecting');
    timer = setTimeout(connect, wait);
  };

  const connect = (): void => {
    options.onStatus?.(attempt ? 'reconnecting' : 'connecting');
    const ws = (socket = new WebSocket(options.url));
    if (attempt || loaded) loadHolding(); // the first load was started before the socket
    ws.onopen = () => {
      heardAt = Date.now();
      options.onStatus?.('open');
      options.onOpen?.((message) => ws.send(JSON.stringify(message)));
      if (timeout > 0) {
        // A socket can stay "open" for minutes after the server or the network
        // is gone. Silence for `timeout` is the signal; a close event is not needed.
        watchdog = setInterval(() => {
          if (Date.now() - heardAt < timeout) return;
          ws.onopen = ws.onmessage = ws.onclose = null;
          ws.close();
          retry();
        }, 1000);
      }
    };
    ws.onmessage = (e) => {
      heardAt = Date.now();
      attempt = 0; // the server is really there, not only the TCP connection
      let message: unknown;
      try { message = JSON.parse(e.data); } catch { return; }
      const silent = options.heartbeat?.(message);
      if (typeof silent === 'number') chart.heartbeat(silent);
      const updates = options.parse(message);
      if (!updates) return;
      if (Array.isArray(updates)) for (const u of updates) apply(u);
      else apply(updates);
    };
    ws.onclose = () => {
      if (!closed) retry();
    };
  };

  const onTimeframe = () => { safeLoad(); };
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    stopWatch();
    held.length = 0;
    kept.clear();
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close();
    }
    chart.off('timeframe', onTimeframe);
    chart.off('destroy', close);
    options.onStatus?.('closed');
  };

  chart.on('timeframe', onTimeframe);
  chart.on('destroy', close); // chart.destroy() also closes the socket and its timer
  loadHolding();
  connect();
  const prefetch = (timeframe: string): void => {
    if (!closed && ttl > 0 && timeframe !== loaded) fetchKept(timeframe);
  };
  return { prefetch, close };
}
