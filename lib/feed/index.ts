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
}

export interface Feed {
  close(): void;
}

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

  // First load replaces; a reload after a reconnect merges from the last candle
  // on, so nothing is duplicated and the user's zoom and pan are kept.
  const load = async (): Promise<void> => {
    const { timeframe, series } = chart.getState();
    const since = loaded === timeframe ? series[id]?.last?.time : undefined;
    const candles = await options.history(timeframe, since);
    if (closed) return;
    if (chart.setHistory(id, candles, { timeframe, merge: since !== undefined })) loaded = timeframe;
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
  return { close };
}
