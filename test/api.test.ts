// The REST API over a store, without a server: makeApi's handler with a fake response.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeApi } from '../src/api/api.ts';
import { CandleStore } from '../src/candles/store.ts';

const T = 1_797_120_000;

function api(candles = 6000) {
  const store = new CandleStore();
  store.mergeHistory('X', '1min', Array.from({ length: candles }, (_, i) => ({ time: T + i * 60, open: 10, high: 12, low: 9, close: 11 })));
  const handle = makeApi({ store, symbols: ['X'], health: () => ({ ok: true }) });
  return (path: string): { status: number; body: any } => {
    let status = 0, text = '';
    const res = { writeHead: (s: number) => { status = s; }, end: (b: string) => { text = b; } };
    assert.equal(handle({ method: 'GET' } as any, res as any, new URL(path, 'http://x')), true);
    return { status, body: text.startsWith('{') ? JSON.parse(text) : text };
  };
}

test('limit: 1 to 5000; anything else is bad_limit and says what to use', () => {
  const get = api();
  for (const limit of ['0', '5001', '-1', '1.5', 'many']) {
    const r = get(`/api/candles?symbol=X&interval=1min&limit=${limit}`);
    assert.equal(r.status, 400, limit);
    assert.equal(r.body.error.code, 'bad_limit');
    assert.match(r.body.error.fix, /1 to 5000/);
  }
  assert.equal(get('/api/candles?symbol=X&interval=1min&limit=1').body.count, 1);
  assert.equal(get('/api/candles?symbol=X&interval=1min').body.count, 300, 'default');
});

test('the store keeps 5,000 candles per interval and limit=5000 returns them all, oldest first', () => {
  const r = api(6000)('/api/candles?symbol=X&interval=1min&limit=5000');
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 5000);
  assert.equal(r.body.candles[0].time, T + 1000 * 60, 'the oldest 1,000 of 6,000 were dropped');
  assert.equal(r.body.candles[4999].time, T + 5999 * 60);
});

test('to= with a limit: the candles just before that time, which is how the page loads older history', () => {
  const get = api(6000);
  const first = get('/api/candles?symbol=X&interval=1min&limit=1500').body.candles;
  const older = get(`/api/candles?symbol=X&interval=1min&to=${first[0].time}&limit=5000`).body.candles;
  assert.equal(older.length, 3500);
  assert.equal(older[older.length - 1].time, first[0].time - 60, 'ends right before the first request, no hole and no overlap');
  assert.equal(get(`/api/candles?symbol=X&interval=1min&to=${first[0].time}&limit=100`).body.candles[0].time, first[0].time - 100 * 60);
});

test('the docs name the same maximum: /api, /openapi.json and /llms.txt', () => {
  const get = api(10);
  assert.match(JSON.stringify(get('/api').body), /limit \(1-5000/);
  assert.match(JSON.stringify(get('/openapi.json').body), /"maximum":5000/);
  const llms = get('/llms.txt').body as string;
  assert.ok(!/3000|3,000/.test(llms), 'no old maximum left in llms.txt');
});
