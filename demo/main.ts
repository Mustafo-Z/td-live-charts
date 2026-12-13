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
let staleSeconds = 0; // from the chart's 'stale' event; 0 = updates are arriving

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
  chart.on('timeframe', (e) => { timeframe = e.timeframe; showTimeframe(); });
  staleSeconds = 0;
  chart.on('stale', (e) => { staleSeconds = e.stale ? Math.max(1, e.seconds) : 0; showFeed(); });
  feed = connectFeed(chart, {
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
    seriesId: 'price',
    history: async (tf, since) => {
      const q = new URLSearchParams({ symbol, interval: SERVER_INTERVAL[tf], limit: '1500' });
      if (since !== undefined) q.set('since', String(since));
      const body = await (await fetch(`/api/candles?${q}`)).json();
      return (body.candles ?? []) as Candle[];
    },
    onOpen: (send) => send({ type: 'sub', symbol, interval: '1min' }),
    onStatus: (s) => { socketOpen = s === 'open'; showFeed(); },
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
  const stale = up && staleSeconds > 0; // connected, but the chart has heard nothing
  $('feed').textContent = !socketOpen ? 'reconnecting' : stale ? `STALE ${staleSeconds}s` : up ? server.mode : `live: ${server.state}`;
  $('feed').className = `pill ${stale ? 'stale' : up ? server.mode : 'down'}`;
}

function showTimeframe(): void {
  document.querySelectorAll<HTMLElement>('#tf button').forEach((b) => b.classList.toggle('on', b.dataset.tf === timeframe));
}

$('tf').innerHTML = Object.keys(TIMEFRAMES).map((tf) => `<button data-tf="${tf}">${tf}</button>`).join('');
$('tf').addEventListener('click', (e) => {
  const tf = (e.target as HTMLElement).dataset.tf;
  if (tf) chart?.setTimeframe(tf);
});
$('symbol').addEventListener('change', (e) => open((e.target as HTMLSelectElement).value));
showTimeframe();

// Counters straight from getState(): what the chart did with every update.
setInterval(() => {
  const state = chart?.getState();
  const s = state?.series.price;
  if (!state || !s) return;
  const c = s.counters;
  const cell = (label: string, value: string | number) => `<span>${label} <b>${value}</b></span>`;
  $('hud').innerHTML = [
    cell('candles', s.candles), cell('appended', c.appended), cell('updated', c.updated), cell('merged late', c.merged + c.inserted),
    cell('duplicates', c.duplicate), cell('dropped', c.dropped), cell('missing intervals', state.integrity.gaps), cell('revised', state.integrity.revisions),
    cell('server ticks/s', server.tps.toFixed(1)), cell('clients', server.clients),
  ].join('');
}, 1000);

(async () => {
  const { symbols } = (await (await fetch('/api/symbols')).json()) as { symbols: string[] };
  $('symbol').innerHTML = symbols.map((s) => `<option>${s}</option>`).join('');
  const want = new URLSearchParams(location.search).get('symbol') ?? '';
  const symbol = symbols.includes(want) ? want : symbols[0];
  ($('symbol') as HTMLSelectElement).value = symbol;
  open(symbol);
})();
