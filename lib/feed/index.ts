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
  // Called when the socket opens, after history has loaded: send subscriptions here.
  onOpen?(send: (message: unknown) => void): void;
  onStatus?(status: 'connecting' | 'open' | 'reconnecting' | 'closed'): void;
  baseTimeframe?: string; // timeframe of the live updates, default '1m'
}

export interface Feed {
  close(): void;
}

export function connectFeed(chart: Chart | HeadlessChart, options: FeedOptions): Feed {
  const { seriesId: id, baseTimeframe: base = '1m' } = options;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let closed = false;
  let loaded = ''; // timeframe whose history is on the chart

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

  const connect = (): void => {
    options.onStatus?.(attempt ? 'reconnecting' : 'connecting');
    const ws = (socket = new WebSocket(options.url));
    ws.onopen = async () => {
      attempt = 0;
      await safeLoad();
      if (ws.readyState !== WebSocket.OPEN) return;
      options.onStatus?.('open');
      options.onOpen?.((message) => ws.send(JSON.stringify(message)));
    };
    ws.onmessage = (e) => {
      let message: unknown;
      try { message = JSON.parse(e.data); } catch { return; }
      const updates = options.parse(message);
      if (!updates) return;
      if (Array.isArray(updates)) for (const u of updates) chart.update(id, u);
      else chart.update(id, updates);
    };
    ws.onclose = () => {
      if (closed) return;
      // Backoff doubles from 0.5 s to 10 s; jitter stops clients reconnecting in step.
      const wait = Math.min(10_000, 500 * 2 ** attempt++) + Math.random() * 250;
      options.onStatus?.('reconnecting');
      timer = setTimeout(connect, wait);
    };
  };

  const onTimeframe = () => { safeLoad(); };
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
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
  connect();
  return { close };
}
