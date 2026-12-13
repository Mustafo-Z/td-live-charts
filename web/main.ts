// Browser side: history over REST, live updates over WebSocket, drawn once per frame.
import { CandlestickSeries, CrosshairMode, createChart, type CandlestickData, type UTCTimestamp } from 'lightweight-charts';

type Bar = { time: number; open: number; high: number; low: number; close: number };
type TickMsg = { s: string; p: number; ts: number; rt: number };

const $ = (id: string) => document.getElementById(id)!;
const asData = (c: Bar) => c as unknown as CandlestickData<UTCTimestamp>;

const chart = createChart($('chart'), {
  autoSize: true,
  layout: { background: { color: '#0b0e14' }, textColor: '#8b949e' },
  grid: { vertLines: { color: '#151b26' }, horzLines: { color: '#151b26' } },
  crosshair: { mode: CrosshairMode.Normal },
  timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#1f2633' },
  rightPriceScale: { borderColor: '#1f2633' },
});
const series = chart.addSeries(CandlestickSeries, {
  upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350',
});

const state = {
  symbol: '',
  interval: '1min',
  last: null as Bar | null, // newest candle on the chart
  pending: null as Bar | null, // newest candle received since the last frame
  ticks: [] as TickMsg[], // ticks received since the last frame
  offset: 0, // server clock minus browser clock, ms
  latency: [] as number[],
  updates: 0,
};
let ws: WebSocket | undefined;
let backoff = 500;
let loadId = 0;

async function loadHistory(): Promise<void> {
  const id = ++loadId;
  const r = await fetch(`/api/candles?symbol=${encodeURIComponent(state.symbol)}&interval=${state.interval}&limit=1500`);
  const body = await r.json();
  if (id !== loadId) return; // a newer switch or reconnect has taken over
  const candles: Bar[] = body.candles ?? [];
  series.setData(candles.map(asData));
  state.last = candles.at(-1) ?? null;
  state.pending = null;
  showLegend(state.last);
}

function send(msg: object): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

async function switchTo(symbol: string, interval: string): Promise<void> {
  if (state.symbol) send({ type: 'unsub', symbol: state.symbol, interval: state.interval });
  state.symbol = symbol;
  state.interval = interval;
  await loadHistory();
  send({ type: 'sub', symbol, interval });
}

function connect(): void {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = async () => {
    backoff = 500;
    syncClock();
    // On every (re)connect: refetch history, then resubscribe. setData replaces
    // the series, so a gap while offline is filled and nothing is drawn twice.
    if (state.symbol) {
      await loadHistory();
      send({ type: 'sub', symbol: state.symbol, interval: state.interval });
    }
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'u') {
      state.updates++;
      for (const c of m.candles) if (c.s === state.symbol && c.i === state.interval) state.pending = c.c;
      for (const t of m.ticks) if (t.s === state.symbol) state.ticks.push(t);
    } else if (m.type === 'pong') {
      const rtt = Date.now() - m.t0;
      state.offset = m.ts - (m.t0 + rtt / 2);
    } else if (m.type === 'status') {
      // The label comes from the server's feed mode, never from the browser.
      const up = m.mode !== 'live' || m.state === 'live';
      showFeed(up ? m.mode : `live: ${m.state}`, up ? m.mode : 'down');
      $('tps').textContent = m.tps.toFixed(1);
      $('clients').textContent = m.clients;
    }
  };
  ws.onclose = () => {
    showFeed('reconnecting', 'down');
    setTimeout(connect, backoff + Math.random() * 250);
    backoff = Math.min(10_000, backoff * 2);
  };
}

function showFeed(text: string, cls: string): void {
  $('feed').textContent = text;
  $('feed').className = `pill ${cls}`;
}

function syncClock(): void {
  send({ type: 'ping', t0: Date.now() });
}
setInterval(syncClock, 10_000);

// One draw per animation frame, however many updates arrived since the last one.
let frames = 0;
let hovering = false;
function frame(): void {
  frames++;
  const c = state.pending;
  if (c) {
    state.pending = null;
    if (!state.last || c.time >= state.last.time) {
      series.update(asData(c));
      state.last = c;
      if (!hovering) showLegend(c);
    }
  }
  if (state.ticks.length) {
    // Latency: server receive time (rt) to this paint, on the server's clock.
    const serverNow = Date.now() + state.offset;
    for (const t of state.ticks) state.latency.push(serverNow - t.rt);
    if (state.latency.length > 500) state.latency.splice(0, state.latency.length - 500);
    state.ticks = [];
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

setInterval(() => {
  $('fps').textContent = String(frames);
  $('ups').textContent = String(state.updates);
  frames = 0;
  state.updates = 0;
  if (state.latency.length) {
    const s = [...state.latency].sort((a, b) => a - b);
    $('p50').textContent = `${Math.round(s[Math.floor(s.length * 0.5)])} ms`;
    $('p95').textContent = `${Math.round(s[Math.floor(s.length * 0.95)])} ms`;
  }
}, 1000);

chart.subscribeCrosshairMove((p) => {
  const d = p.time ? (p.seriesData.get(series) as Bar | undefined) : undefined;
  hovering = Boolean(d);
  showLegend(d ?? state.last);
});

function showLegend(c: Bar | null): void {
  if (!c) return;
  const f = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 5 : 2 });
  const t = new Date(c.time * 1000).toISOString().replace('T', ' ').slice(0, 16);
  $('legend').innerHTML = `${t} UTC &nbsp; O <b>${f(c.open)}</b> H <b>${f(c.high)}</b> L <b>${f(c.low)}</b> C <b>${f(c.close)}</b>`;
}

$('tf').addEventListener('click', (e) => {
  const button = e.target as HTMLElement;
  const interval = button.dataset.i;
  if (!interval) return;
  document.querySelectorAll('#tf button').forEach((b) => b.classList.toggle('on', b === button));
  switchTo(state.symbol, interval);
});
$('symbol').addEventListener('change', (e) => switchTo((e.target as HTMLSelectElement).value, state.interval));

async function init(): Promise<void> {
  connect();
  const { symbols } = (await (await fetch('/api/symbols')).json()) as { symbols: string[] };
  $('symbol').innerHTML = symbols.map((s) => `<option>${s}</option>`).join('');
  const want = new URLSearchParams(location.search).get('symbol') ?? '';
  const symbol = symbols.includes(want) ? want : symbols[0];
  ($('symbol') as HTMLSelectElement).value = symbol;
  await switchTo(symbol, state.interval);
}
init();
