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
let lastPriceAt = 0; // performance.now() of the last update the chart applied
let openAfterSwitch = false; // "Look inside a candle" pressed on 1m: open once the 1h history is in
let newestGap: { key: string; from: number; to: number } | null = null; // the newest run of missing candles, for "Show missing data"
let notice: { text: string; until: number; xray?: boolean } | null = null; // a sentence that answers a button, shown for a few seconds

// The candles request the HTML preloads, so it is already on its way (or done) when this script runs.
const preload = document.querySelector<HTMLLinkElement>('link[rel="preload"][as="fetch"]');
const preloadUrl = preload ? new URL(preload.href) : null;
let early: { key: string; body: Promise<any> } | null = null;
// The first request stays small so the first candle is fast; the rest of what the
// chart holds (maxCandles, 5,000) is fetched after it and merged in behind.
const KEEP = 5000;
let olderInserted = 0; // candles the background load added: history, not late fixes
let older: { tf: string; candles: number; bytes: number; ms: number } | null = null; // the last background load, for Details
const historyUrl = (symbol: string, tf: string) => `/api/candles?${new URLSearchParams({ symbol, interval: SERVER_INTERVAL[tf], limit: '1500' })}`;

function open(symbol: string): void {
  // Switching symbol tears the chart down and builds a new one, which also
  // exercises destroy() on every switch.
  feed?.close();
  chart?.destroy();
  if (notice?.xray) notice = null; // a destroyed chart sends no 'xray' event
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
  chart.on('update', (e) => { if (e.result !== 'duplicate' && e.result !== 'invalid' && e.result !== 'dropped') lastPriceAt = performance.now(); });
  chart.on('xray', (x) => {
    $('inside').textContent = x ? 'Close the candle' : 'Look inside a candle';
    // The candle closed (Escape, a switch, another button): the sentence about it goes with it.
    if (!x && notice?.xray) { notice = null; showStats(); }
  });
  $('inside').textContent = 'Look inside a candle';
  lastPriceAt = 0; newestGap = null; openAfterSwitch = false; olderInserted = 0; older = null;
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
    onHistory: (tf) => {
      if (switching?.tf === tf) switching.ready = true;
      if (openAfterSwitch && tf === timeframe) { openAfterSwitch = false; lookInside(); }
      void loadOlder(chart!, symbol, tf);
    },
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

// The candles before the ones on the chart, up to what the chart keeps. Merged
// with the update rules, so the view does not move and nothing is replaced.
async function loadOlder(target: Chart, symbol: string, tf: string): Promise<void> {
  const first = target.getCandles('price')[0];
  if (!first) return;
  const t0 = performance.now();
  const q = new URLSearchParams({ symbol, interval: SERVER_INTERVAL[tf], to: String(first.time), limit: String(KEEP) });
  const res = await fetch(`/api/candles?${q}`).catch(() => null);
  if (!res?.ok) return;
  const text = await res.text();
  if (target !== chart || target.getState().timeframe !== tf) return; // another symbol or timeframe by now
  const held = target.getCandles('price');
  // Only what fits: a candle past the cap would be refused, and the ones refused
  // would be the newest of these, leaving a hole next to the candles already there.
  const room = KEEP - held.length;
  const candles = room > 0 ? ((JSON.parse(text).candles ?? []) as Candle[]).filter((c) => c.time < held[0].time).slice(-room) : [];
  if (!candles.length) return;
  const before = target.getState().series.price.counters.inserted;
  target.setHistory('price', candles, { timeframe: tf, merge: true });
  olderInserted += target.getState().series.price.counters.inserted - before;
  older = { tf, candles: candles.length, bytes: text.length, ms: Math.round(performance.now() - t0) };
  showStats();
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
  openAfterSwitch = false;
  switchTo(tf);
});
function switchTo(tf: string): void {
  if (tf !== timeframe) switching = { tf, t0: performance.now(), ready: false };
  chart?.setTimeframe(tf);
}

const clock = (t: number) => new Date(t * 1000).toISOString().slice(11, 16);
const day = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
function say(text: string, xray = false): void { notice = { text, until: performance.now() + 8000, xray }; showStats(); }

// "Look inside a candle": Candle X-ray on the last finished candle. On 1m there
// is nothing inside a candle, so it goes to 1h first and opens once that history is in.
function lookInside(): void {
  if (!chart) return;
  if (chart.getState().xray) return void chart.setXray(null);
  if (timeframe === '1m') { openAfterSwitch = true; return switchTo('1h'); }
  const candles = chart.getCandles('price');
  const full = candles[candles.length - 2]; // the last one is still forming
  if (!full) return say('There is no finished candle to open yet.');
  if (!chart.getState().following) chart.scrollTo(full.time);
  if (chart.setXray(full.time)) say(`Opened the ${timeframe} candle that started at ${clock(full.time)} UTC: these are the 1-minute candles it was built from. Press the button again, or Escape, to close it.`, true);
}
$('inside').addEventListener('click', lookInside);
// Escape closes the opened candle wherever the focus is. With the focus on the
// canvas its own handler has already dealt with the key (and marked it handled),
// so one press never does two things.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.defaultPrevented && chart?.getState().xray) chart.setXray(null);
});

// "Show missing data": the newest run of candles the feed never sent, found in
// the chart's own candles (getCandles is a copy), then scrollTo puts it in the middle.
function findNewestGap(count: number): void {
  const key = `${timeframe}:${count}:${chart?.getState().series.price?.candles}`;
  if (newestGap?.key === key || !chart) return;
  const step = chart.getState().interval;
  const candles = count ? chart.getCandles('price') : [];
  newestGap = { key, from: 0, to: 0 };
  for (let i = candles.length - 1; i > 0; i--) {
    if (candles[i].time - candles[i - 1].time > step) { newestGap = { key, from: candles[i - 1].time + step, to: candles[i].time }; break; }
  }
  const button = $('missing') as HTMLButtonElement;
  button.disabled = !newestGap.to;
  button.textContent = newestGap.to ? 'Show missing data' : 'No missing data';
  button.title = newestGap.to ? `${gapSentence()} Press to go there.` : 'Every candle in the loaded range is there. A gap would be hatched.';
}
function gapSentence(): string {
  const g = newestGap!;
  const n = Math.round((g.to - g.from) / chart!.getState().interval);
  const what = timeframe === '1m' ? plural(n, 'minute') : plural(n, `${timeframe} candle`);
  const span = timeframe === '1D' ? (n === 1 ? day(g.from) : `${day(g.from)} to ${day(g.to - 1)}`) : `${clock(g.from)} to ${clock(g.to)} UTC on ${day(g.from)}`;
  // "No data arrived", not "Twelve Data sent nothing": a restart of our own server leaves the same hole.
  return `No data arrived for ${span} (${what}).`;
}
$('missing').addEventListener('click', () => {
  if (!chart || !newestGap?.to) return;
  chart.setXray(null);
  chart.scrollTo((newestGap.from + newestGap.to) / 2 - chart.getState().interval / 2);
  say(`${gapSentence()} The hatched band is that time: the chart keeps the empty slots instead of closing them up.`);
});
$('more').addEventListener('click', () => {
  const hud = $('hud');
  hud.hidden = !hud.hidden;
  $('more').setAttribute('aria-expanded', String(!hud.hidden));
  $('more').textContent = hud.hidden ? 'Details' : 'Hide details';
  showStats();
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
  const gaps = state.integrity.gaps, late = c.merged + c.inserted - olderInserted;
  findNewestGap(gaps);
  // One sentence first. Every number in it is from getState(); the feed name is the server's.
  const up = socketOpen && (server.mode !== 'live' || server.state === 'live');
  const source = !socketOpen ? (everOpen ? 'Reconnecting to the server' : 'Connecting')
    : !up ? `Twelve Data connection: ${server.state}`
    : staleSeconds > 0 ? `Twelve Data has sent nothing for ${staleSeconds} s`
    : server.mode === 'live' ? 'Live from Twelve Data' : server.mode === 'replay' ? 'Replay of a recorded Twelve Data session' : 'Simulated feed';
  const ago = lastPriceAt ? `last price ${Math.max(0, Math.round((performance.now() - lastPriceAt) / 1000))} s ago` : 'no price yet';
  const missing = timeframe === '1m' ? plural(gaps, 'missing minute') : plural(gaps, `missing ${timeframe} candle`);
  if (notice && performance.now() > notice.until) notice = null;
  $('summary').textContent = notice?.text ?? [source, ago, missing, `${plural(c.duplicate, 'duplicate')} ignored`, plural(late, 'late fix', 'late fixes')].join(' · ');
  if ($('hud').hidden) return;
  $('hud').innerHTML = [
    cell('first candle', firstCandleMs === null ? '-' : `${firstCandleMs} ms`), cell('timeframe switch', switchMs === null ? '-' : `${switchMs} ms`),
    cell('candles', s.candles), cell('older history', older?.tf === timeframe ? `${older.candles} candles, ${Math.round(older.bytes / 1024)} kB, ${older.ms} ms` : '-'), cell('new candles', c.appended), cell('updated', c.updated), cell('late fixes', late),
    cell('duplicates', c.duplicate), cell('dropped', c.dropped), cell('missing candles', gaps), cell('changed after close', state.integrity.revisions),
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
