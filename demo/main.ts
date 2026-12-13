// The demo page. It uses only the library's public API: createChart and connectFeed.
import { createChart, TIMEFRAMES, type Candle, type Chart, type Update } from '../lib/index.ts';
import { connectFeed, type Feed } from '../lib/feed/index.ts';

// The library's timeframe names -> this server's interval names.
const SERVER_INTERVAL: Record<string, string> = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1h', '4h': '4h', '1D': '1day' };
const $ = (id: string) => document.getElementById(id)!;

const DEBUG = new URLSearchParams(location.search).has('debug');

let chart: Chart | undefined;
let feed: Feed | undefined;
let timeframe = '1m';
let server = { mode: '', state: '', tps: 0, clients: 0 };
let socketOpen = false;
let everOpen = false;
let staleSeconds = 0; // from the chart's 'stale' event; 0 = the upstream has had data in the last 15 s
// Measured, not estimated: ms from navigation start to the first painted frame
// that has candles, and from a timeframe click to the first painted frame
// after that timeframe's history arrived.
let firstCandleMs: number | null = null;
let switchMs: number | null = null;
let switching: { tf: string; t0: number; ready: boolean } | null = null;

// The candles request the HTML preloads, so it is already on its way (or done) when this script runs.
const preload = document.querySelector<HTMLLinkElement>('link[rel="preload"][as="fetch"]');
const preloadUrl = preload ? new URL(preload.href) : null;
let early: { key: string; body: Promise<any> } | null = null;
const historyUrl = (symbol: string, tf: string) => `/api/candles?${new URLSearchParams({ symbol, interval: SERVER_INTERVAL[tf], limit: '1500' })}`;

function open(symbol: string): void {
  // Switching symbol tears the chart down and builds a new one, which also
  // exercises destroy() on every switch.
  feed?.close();
  chart?.destroy();
  chart = createChart($('chart'), {
    timeframe,
    // Candle X-ray: the chart asks for the 1-minute candles inside one candle; the page fetches them from our server.
    loadDetail: async (_id, from, to) => {
      const q = new URLSearchParams({ symbol, interval: '1min', from: String(from), to: String(to) });
      const body = await (await fetch(`/api/candles?${q}`)).json();
      return (body.candles ?? []) as Candle[];
    },
  });
  chart.setSeries('price', { type: 'candles', label: symbol });
  if (DEBUG) (window as any).__chart = chart; // ?debug=1 only: lets a test script read getState()
  chart.on('frame', (f) => {
    if (firstCandleMs === null && f.candles > 0) { firstCandleMs = Math.round(performance.now()); showStats(); }
    if (switching?.ready && f.timeframe === switching.tf) { switchMs = Math.round(performance.now() - switching.t0); switching = null; showStats(); }
  });
  chart.on('timeframe', (e) => { timeframe = e.timeframe; showTimeframe(); });
  staleSeconds = 0;
  chart.on('stale', (e) => { staleSeconds = e.stale ? Math.max(1, e.seconds) : 0; showFeed(); });
  feed = connectFeed(chart, {
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
    seriesId: 'price',
    history: async (tf, since) => {
      let url = historyUrl(symbol, tf);
      let body: any;
      if (since === undefined && early?.key === url) {
        body = await early.body.catch(() => null); // the request started before the chart existed
        early = null;
      }
      if (since !== undefined) url += `&since=${since}`;
      body ??= await (await fetch(url)).json();
      return (body.candles ?? []) as Candle[];
    },
    onHistory: (tf) => { if (switching?.tf === tf) switching.ready = true; },
    // The server's status message is its heartbeat: silent_ms is how long its upstream has had no tick.
    heartbeat: (m: any) => (m.type === 'status' ? m.silent_ms : undefined),
    onOpen: (send) => send({ type: 'sub', symbol, interval: '1min' }),
    onStatus: (s) => { socketOpen = s === 'open'; everOpen ||= socketOpen; showFeed(); },
    parse: (m: any): Update[] | null => {
      if (m.type === 'status') {
        // The server fell back to replay, or came back to live: its candles were rebuilt, so load them again.
        if (server.mode && m.mode !== server.mode) setTimeout(() => open(symbol), 3000);
        server = m; showFeed(); return null;
      }
      if (m.type !== 'u') return null;
      return m.candles.filter((c: any) => c.s === symbol && c.i === '1min').map((c: any) => c.c as Candle);
    },
  });
}

// The label comes from the server's feed mode: LIVE, REPLAY or SIM, never guessed here.
function showFeed(): void {
  const up = socketOpen && (server.mode !== 'live' || server.state === 'live');
  const stale = up && staleSeconds > 0; // the server answers, but its upstream has been silent for 15 s
  $('feed').textContent = !socketOpen ? (everOpen ? 'reconnecting' : 'connecting') : stale ? `STALE ${staleSeconds}s` : up ? server.mode : `live: ${server.state}`;
  $('feed').className = `pill ${stale ? 'stale' : up ? server.mode : 'down'}`;
}

function showTimeframe(): void {
  document.querySelectorAll<HTMLElement>('#tf button').forEach((b) => b.classList.toggle('on', b.dataset.tf === timeframe));
}

$('tf').innerHTML = Object.keys(TIMEFRAMES).map((tf) => `<button data-tf="${tf}">${tf}</button>`).join('');
$('tf').addEventListener('click', (e) => {
  const tf = (e.target as HTMLElement).dataset.tf;
  if (!tf || !chart) return;
  if (tf !== timeframe) switching = { tf, t0: performance.now(), ready: false };
  chart.setTimeframe(tf);
});
// The pointer or the keyboard focus on a timeframe button usually comes 200 ms or
// more before the click: the history request starts then. Only that one
// timeframe is asked for, never all of them.
const warm = (e: Event) => {
  const tf = (e.target as HTMLElement).dataset?.tf;
  if (tf && tf !== timeframe) feed?.prefetch(tf);
};
$('tf').addEventListener('pointerover', warm);
$('tf').addEventListener('focusin', warm);
$('symbol').addEventListener('change', (e) => open((e.target as HTMLSelectElement).value));
showTimeframe();

// Counters straight from getState(): what the chart did with every update.
function showStats(): void {
  const state = chart?.getState();
  const s = state?.series.price;
  if (!state || !s) return;
  const c = s.counters;
  const cell = (label: string, value: string | number) => `<span>${label} <b>${value}</b></span>`;
  $('hud').innerHTML = [
    cell('first candle', firstCandleMs === null ? '-' : `${firstCandleMs} ms`), cell('timeframe switch', switchMs === null ? '-' : `${switchMs} ms`),
    cell('candles', s.candles), cell('appended', c.appended), cell('updated', c.updated), cell('merged late', c.merged + c.inserted),
    cell('duplicates', c.duplicate), cell('dropped', c.dropped), cell('missing intervals', state.integrity.gaps), cell('revised', state.integrity.revisions),
    cell('server ticks/s', server.tps.toFixed(1)), cell('clients', server.clients),
  ].join('');
}
setInterval(showStats, 1000);

// Nothing waits for anything else: the chart frame is drawn now, the history
// request is the one the HTML preloaded, the socket opens alongside, and the
// symbol list fills the menu whenever it arrives.
const wanted = new URLSearchParams(location.search).get('symbol');
const first = wanted ?? preloadUrl?.searchParams.get('symbol') ?? 'BTC/USD';
const firstUrl = historyUrl(first, timeframe);
// Same URL and same fetch mode as the <link rel="preload">, so the browser hands over that response instead of asking again.
early = { key: firstUrl, body: fetch(firstUrl).then((r) => r.json()) };
$('symbol').innerHTML = `<option>${first.replace(/[<&]/g, '')}</option>`;
open(first);
fetch('/api/symbols').then((r) => r.json()).then(({ symbols }: { symbols: string[] }) => {
  const select = $('symbol') as HTMLSelectElement;
  select.textContent = '';
  for (const s of symbols) select.append(new Option(s));
  const symbol = symbols.includes(first) ? first : symbols[0];
  select.value = symbol;
  if (symbol !== first) open(symbol); // ?symbol= named one this server does not have
}).catch(() => {});
