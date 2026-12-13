// REST API. It reads the same candle store the chart does, so a number an API
// client reads is the number a person sees under the crosshair.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { INTERVALS, publicCandle, type CandleStore } from '../candles/store.ts';

export interface ApiContext {
  store: CandleStore;
  symbols: string[];
  health: () => object;
}

type Result = { status: number; body: object };
type Query = Record<string, string>;

const ok = (body: object): Result => ({ status: 200, body });
// Every error says what to change: {"error":{"code","message","fix"}} with a 4xx.
const err = (status: number, code: string, message: string, fix: string): Result => ({ status, body: { error: { code, message, fix } } });

const ENDPOINTS = [
  { path: '/api/health', summary: 'Feed mode and state, ticks per second, clients, uptime, observed tick timestamp resolution' },
  { path: '/api/symbols', summary: 'Symbols and intervals served' },
  { path: '/api/candles', summary: 'OHLC candles built from ticks, oldest first, times in UNIX seconds UTC', params: 'symbol (required), interval (required), limit (1-3000, default 300), since (UNIX seconds: only candles from then on), from and to (UNIX seconds: candles with from <= time < to; limit then defaults to 3000)' },
];

export function makeApi(ctx: ApiContext) {
  const { store, symbols } = ctx;
  const intervals = Object.keys(INTERVALS);

  const routes: Record<string, (q: Query) => Result> = {
    '/api': () => ok({ name: 'td-live-charts', endpoints: ENDPOINTS, websocket: '/ws', openapi: '/openapi.json', llms: '/llms.txt' }),
    '/api/health': () => ok(ctx.health()),
    '/api/symbols': () => ok({ symbols, intervals }),
    '/api/candles': (q) => {
      if (!q.symbol) return err(400, 'missing_symbol', 'symbol is required', `add ?symbol=${encodeURIComponent(symbols[0])}`);
      if (!symbols.includes(q.symbol)) return err(404, 'unknown_symbol', `no data for symbol "${q.symbol}"`, `use one of: ${symbols.join(', ')}`);
      if (!q.interval) return err(400, 'missing_interval', 'interval is required', 'add &interval=1min');
      if (!(q.interval in INTERVALS)) return err(400, 'unknown_interval', `no interval "${q.interval}"`, `use one of: ${intervals.join(', ')}`);
      const ranged = q.from !== undefined || q.to !== undefined;
      const limit = q.limit === undefined ? (ranged ? 3000 : 300) : Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 3000) return err(400, 'bad_limit', `limit "${q.limit}" is not valid`, 'use a whole number from 1 to 3000');
      const since = q.since === undefined ? -Infinity : Number(q.since);
      if (Number.isNaN(since)) return err(400, 'bad_since', `since "${q.since}" is not valid`, 'use UNIX seconds, e.g. since=1797148800');
      const from = q.from === undefined ? -Infinity : Number(q.from);
      const to = q.to === undefined ? Infinity : Number(q.to);
      if (Number.isNaN(from) || Number.isNaN(to) || to <= from) return err(400, 'bad_range', `from "${q.from}" to "${q.to}" is not valid`, 'use UNIX seconds with from < to, e.g. from=1797148800&to=1797152400');
      let candles = store.get(q.symbol, q.interval, ranged ? 3000 : limit, Math.max(since, from)).map(publicCandle);
      if (ranged) candles = candles.filter((c) => c.time < to).slice(-limit);
      return ok({ symbol: q.symbol, interval: q.interval, timezone: 'UTC', count: candles.length, candles });
    },
    '/openapi.json': () => ok(openapi()),
  };

  // Returns false when the path is not an API path, so the caller can serve the web app.
  return function handle(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    if (url.pathname === '/llms.txt') return send(res, 200, llmsTxt(symbols), 'text/plain; charset=utf-8');
    const route = routes[url.pathname];
    if (!route) {
      if (!url.pathname.startsWith('/api/')) return false;
      return sendJson(res, err(404, 'not_found', `no route ${url.pathname}`, 'GET /api lists every endpoint'));
    }
    if (req.method !== 'GET') return sendJson(res, err(405, 'method_not_allowed', `${req.method} is not supported`, 'use GET'));
    return sendJson(res, route(Object.fromEntries(url.searchParams)));
  };
}

function sendJson(res: ServerResponse, out: Result): boolean {
  return send(res, out.status, JSON.stringify(out.body), 'application/json');
}

function send(res: ServerResponse, status: number, body: string, type: string): boolean {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(body);
  return true;
}

function openapi(): object {
  const paths: Record<string, object> = {};
  for (const e of ENDPOINTS) {
    const parameters = e.path !== '/api/candles' ? [] : [
      { name: 'symbol', in: 'query', required: true, schema: { type: 'string' }, example: 'BTC/USD' },
      { name: 'interval', in: 'query', required: true, schema: { type: 'string', enum: Object.keys(INTERVALS) } },
      { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 3000, default: 300 } },
      { name: 'since', in: 'query', schema: { type: 'number' }, description: 'UNIX seconds; only candles from then on' },
      { name: 'from', in: 'query', schema: { type: 'number' }, description: 'UNIX seconds; candles with time >= from' },
      { name: 'to', in: 'query', schema: { type: 'number' }, description: 'UNIX seconds; candles with time < to' },
    ];
    paths[e.path] = { get: { summary: e.summary, parameters, responses: { 200: { description: 'OK' }, '4XX': { description: 'Error: {"error":{"code","message","fix"}}' } } } };
  }
  return { openapi: '3.1.0', info: { title: 'td-live-charts', version: '0.1.0' }, paths };
}

function llmsTxt(symbols: string[]): string {
  return [
    '# td-live-charts',
    '',
    '> Live OHLC candles built from Twelve Data price ticks. JSON over HTTP, no key needed.',
    '',
    ...ENDPOINTS.map((e) => `- GET ${e.path}: ${e.summary}${e.params ? `. Parameters: ${e.params}` : ''}`),
    '- GET /openapi.json: OpenAPI 3.1 description',
    '',
    `Symbols: ${symbols.join(', ')}. Intervals: ${Object.keys(INTERVALS).join(', ')}.`,
    `Example: /api/candles?symbol=${encodeURIComponent(symbols[0])}&interval=1min&limit=100`,
    'Errors are {"error":{"code","message","fix"}} with a 4xx status; "fix" says what to change.',
    '',
  ].join('\n');
}
