// The demo's data source: feed -> candle store -> hub -> browsers, plus the REST
// API. It also serves the built library and demo page from dist/.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { makeApi } from './api/api.ts';
import { healGaps } from './candles/heal.ts';
import { CandleStore, INTERVALS } from './candles/store.ts';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { FallbackFeed } from './feed/fallback.ts';
import { ReplayFeed } from './feed/replay.ts';
import { RestClient } from './feed/rest.ts';
import { SimFeed, syntheticBars } from './feed/sim.ts';
import { TwelveDataFeed } from './feed/twelvedata.ts';
import { Hub } from './stream/hub.ts';
import type { Feed, FeedMode, FeedStatus, Tick } from './types.ts';

try { process.loadEnvFile('.env'); } catch {}
const env = process.env;

const PORT = Number(env.PORT || 5197);
const KEY = env.TWELVE_DATA_API_KEY || '';
const SYMBOLS = (env.SYMBOLS || 'BTC/USD').split(',').map((s) => s.trim()).filter(Boolean);
// Live unless FEED says otherwise: replay and sim never start on their own.
const MODE = (env.FEED || 'live') as FeedMode;
if (!['live', 'replay', 'sim'].includes(MODE)) throw new Error(`FEED="${MODE}" is not valid; use live, replay or sim`);

const store = new CandleStore();
const hub = new Hub();
const rest = new RestClient({ apiKey: KEY, creditsPerMin: Number(env.CREDITS_PER_MIN || 8) });
const SHIPPED_RECORDING = 'data/ticks-2026-12-12.jsonl';

// For the fallback: the newest recording this server made (RECORD=1) that has
// at least 10 minutes of ticks for our symbols, else the one in the repository.
function fallbackReplay(): ReplayFeed {
  const dir = 'data/recorded';
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().reverse().map((f) => `${dir}/${f}`) : [];
  for (const file of [env.REPLAY_FILE, ...files].filter(Boolean) as string[]) {
    try {
      if (statSync(file).size > 64 << 20) continue; // read whole into memory: keep it small
      const replay = new ReplayFeed({ file, symbols: SYMBOLS });
      if (replay.spanSeconds >= 600) return replay;
    } catch {}
  }
  return new ReplayFeed({ file: SHIPPED_RECORDING, symbols: SYMBOLS });
}

// FEED=live is wrapped: 5 minutes without a live tick and a replay takes over until live returns.
const fallback = MODE === 'live'
  ? new FallbackFeed({
      live: new TwelveDataFeed({ apiKey: KEY, symbols: SYMBOLS, record: env.RECORD === '1' }),
      makeReplay: fallbackReplay,
      afterMs: Number(env.FALLBACK_AFTER_S || 300) * 1000,
      // Live <-> replay: start from empty candles so the two price series never share a chart.
      // Browsers see the mode change in the next status message and load history again.
      prepare: async (to) => {
        store.clear();
        if (to === 'replay') await localHistory(fallback!.replay!);
        else if (KEY) void backfill();
      },
    })
  : null;
const feed: Feed =
  fallback ?? (MODE === 'replay' ? new ReplayFeed({ file: env.REPLAY_FILE || SHIPPED_RECORDING, symbols: SYMBOLS }) : new SimFeed({ symbols: SYMBOLS }));
// What the pill shows: the mode data is coming from right now, not the configured one.
const mode = (): FeedMode => fallback?.mode ?? MODE;

let status: FeedStatus = { state: feed.state, detail: '' };
const recent: number[] = []; // receive times of the last 10 s of ticks
let lastTickAt = 0; // when the feed last delivered a tick (ms); 0 = never

function onTick(tick: Tick): void {
  hub.onTick(tick, store.applyTick(tick));
  recent.push(tick.rt);
  lastTickAt = Date.now();
}

// Many ticks at once: 2,000 per turn of the event loop, so clients keep getting
// frames. (One synchronous loop over 100k ticks froze every client for 1.3 s.)
function ingest(ticks: Tick[]): Promise<void> {
  return new Promise((resolve) => {
    let i = 0;
    const chunk = () => {
      const end = Math.min(ticks.length, i + 2000);
      for (; i < end; i++) store.applyTick(ticks[i]);
      if (i < ticks.length) setImmediate(chunk);
      else resolve();
    };
    chunk();
  });
}

function ticksPerSec(): number {
  const cutoff = Date.now() - 10_000;
  while (recent.length && recent[0] < cutoff) recent.shift();
  return recent.length / 10;
}

function health() {
  const { ticks, late, tooOld, repeats, filled } = store.stats;
  return {
    ok: true,
    feed: { mode: mode(), configured: MODE, ...status, symbols: SYMBOLS, fallbacks_to_replay: fallback?.fallbacks ?? 0 },
    ticks_per_sec: ticksPerSec(),
    clients: hub.clients.size,
    uptime_s: Math.round(process.uptime()),
    tick_timestamp_resolution: store.timestampResolution(),
    ticks_total: ticks,
    late_ticks: late,
    too_old_ticks: tooOld,
    repeated_ticks: repeats,
    gaps_filled_from_rest: filled,
    gap_checks: heals,
    ws_frames_sent: hub.sent,
    ws_frames_skipped_slow_client: hub.skipped,
    rest_calls: rest.calls,
    rest_rate_limited: rest.rateLimited,
  };
}

// Also the heartbeat, sent to every browser every HEARTBEAT_MS. last_tick is
// when the feed last delivered a tick and silent_ms how long ago that was on
// this server's clock, so a browser can tell "the market is quiet" (heartbeats
// arrive, silent_ms small) from "the upstream stopped" (heartbeats arrive,
// silent_ms grows) from "the server is gone" (no heartbeats).
const HEARTBEAT_MS = 2000;
const statusMessage = () => ({
  type: 'status', mode: mode(), state: status.state, tps: ticksPerSec(), clients: hub.clients.size,
  now: Date.now(), last_tick: lastTickAt || null, silent_ms: lastTickAt ? Math.max(0, Date.now() - lastTickAt) : null,
});

feed.on('tick', onTick);
feed.on('status', (s: FeedStatus) => {
  // The upstream is back after being away: whatever minutes passed meanwhile are holes now.
  if (s.state === 'live' && status.state !== 'live' && everLive) setTimeout(heal, 5000);
  everLive ||= s.state === 'live';
  status = s;
  console.log(`[feed] ${s.state} ${s.detail}`);
  hub.broadcast(statusMessage());
});

// Holes are filled from REST 2 minutes after boot (the minute the restart cost),
// after every upstream reconnect, and every 5 minutes. Live feed only: a replay
// or a simulation has no REST history to heal from.
let everLive = false;
let healing = false;
let heals = 0;
async function heal(): Promise<void> {
  if (healing || !KEY || mode() !== 'live') return;
  healing = true;
  heals++;
  try {
    await healGaps({ store, rest, hub, symbols: SYMBOLS, ok: () => mode() === 'live', log: console.log });
  } finally {
    healing = false;
  }
}

// REST history, once at boot, 1min first because it is the default view. 5,000
// candles per interval: Twelve Data's maximum for one call (one credit whatever
// the size), and what the store and a chart keep. The gap heal asks for 30.
async function backfill(): Promise<void> {
  for (const interval of Object.keys(INTERVALS)) {
    for (const symbol of SYMBOLS) {
      try {
        const bars = await rest.timeSeries(symbol, interval, 5000);
        store.mergeHistory(symbol, interval, bars);
        console.log(`[backfill] ${symbol} ${interval}: ${bars.length} candles`);
      } catch (e) {
        console.log(`[backfill] ${symbol} ${interval} failed: ${(e as Error).message.slice(0, 120)}`);
      }
    }
  }
}

// Replay and sim build their own history: earlier passes for 1min, synthetic bars above.
async function localHistory(source: Feed): Promise<void> {
  await ingest(source.history!());
  for (const symbol of SYMBOLS) {
    for (const [interval, seconds] of Object.entries(INTERVALS)) {
      const first = store.get(symbol, interval, 5000)[0];
      if (first && interval !== '1min') store.mergeHistory(symbol, interval, syntheticBars(first, seconds, 600));
    }
  }
}

const api = makeApi({ store, symbols: SYMBOLS, health });
const DIST = path.resolve('dist');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.ts': 'text/plain; charset=utf-8', '.map': 'application/json' };

// Content-Security-Policy for every HTML page: the browser, not a promise in the README, stops a page
// from loading or calling anything on another origin. The main page has no inline code, so it gets the
// strict form. The examples are single files with an inline <script> and <style>, so they allow inline.
// The own-key example is the only page that may talk to Twelve Data. 'self' does not cover WebSockets in
// every browser, so the page's own host is named, from the Host header (which keeps localhost working).
function csp(pathname: string, host: string | undefined): string {
  const example = pathname.startsWith('/examples/');
  const inline = example ? " 'unsafe-inline'" : '';
  const own = host && /^[\w.-]+(:\d+)?$/.test(host) ? ` ws://${host} wss://${host}` : '';
  const twelve = pathname === '/examples/twelvedata.html' ? ' https://api.twelvedata.com wss://ws.twelvedata.com' : '';
  return [
    "default-src 'self'",
    `script-src 'self'${inline}`,
    `style-src 'self'${inline}`,
    "img-src 'self' data:",
    `connect-src 'self'${own}${twelve}`,
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (api(req, res, url)) return;
    const file = path.join(DIST, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(DIST)) throw new Error('outside dist');
    let body: Buffer | string = await readFile(file);
    const html = file.endsWith('.html');
    // The page preloads the first symbol's candles; the HTML is written for BTC/USD.
    if (file === path.join(DIST, 'index.html') && SYMBOLS[0] !== 'BTC/USD') body = body.toString().replaceAll('symbol=BTC%2FUSD', `symbol=${encodeURIComponent(SYMBOLS[0])}`);
    // no-transform: asks any proxy or CDN in between not to rewrite the page (for example to inject scripts).
    // An asset asked for by content hash (demo.js?v=3f2a...) never changes under that URL, so it can be kept for a year.
    const hashed = /^[0-9a-f]{10}$/.test(url.searchParams.get('v') ?? '') && /\.(js|css)$/.test(file);
    const cache = html ? 'no-cache, no-transform' : hashed ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers: Record<string, string> = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': cache };
    if (html) headers['content-security-policy'] = csp(url.pathname, req.headers.host);
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'not_found', message: `nothing at ${url.pathname}`, fix: 'open / for the chart or GET /api for the endpoint list' } }));
  }
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  hub.add(ws);
  ws.send(JSON.stringify(statusMessage()));
});
setInterval(() => hub.broadcast(statusMessage()), HEARTBEAT_MS);

server.listen(PORT, async () => {
  console.log(`[server] http://localhost:${PORT} feed=${MODE} symbols=${SYMBOLS.join(',')}`);
  if (MODE === 'live') {
    feed.start();
    if (KEY) backfill();
    setTimeout(heal, Number(env.HEAL_AFTER_S || 120) * 1000);
    setInterval(heal, Number(env.HEAL_EVERY_S || 300) * 1000);
  } else {
    await localHistory(feed);
    feed.start();
  }
});
