import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CandleStore, bucketStart, type Candle } from '../src/candles/store.ts';

const T = Date.UTC(2026, 11, 13, 10, 0, 0) / 1000; // 10:00:00 UTC, a 1h boundary
const tick = (dt: number, price: number) => ({ symbol: 'X', price, ts: T + dt, rt: 0 });
const ohlc = (c: Candle) => [c.open, c.high, c.low, c.close];

test('bucket edges are UTC floors', () => {
  assert.equal(bucketStart(T + 59, 60), T);
  assert.equal(bucketStart(T + 59.9, 60), T);
  assert.equal(bucketStart(T + 60, 60), T + 60);
  assert.equal(bucketStart(T - 1, 60), T - 60);
  assert.equal(bucketStart(T + 299, 300), T);
  assert.equal(bucketStart(T + 3599, 3600), T);
  assert.equal(bucketStart(T + 3600, 86400), T - 10 * 3600, '1day starts at 00:00 UTC');
});

test('OHLC from ticks, every interval at once', () => {
  const s = new CandleStore();
  for (const [dt, p] of [[1, 100], [10, 105], [20, 95], [59, 101], [60, 102]]) s.applyTick(tick(dt, p));
  const m1 = s.get('X', '1min');
  assert.equal(m1.length, 2);
  assert.deepEqual(ohlc(m1[0]), [100, 105, 95, 101]);
  assert.deepEqual([m1[1].time, m1[1].open], [T + 60, 102], 'a tick on the edge opens the next candle');
  const m5 = s.get('X', '5min');
  assert.equal(m5.length, 1);
  assert.deepEqual(ohlc(m5[0]), [100, 105, 95, 102]);
});

test('out-of-order ticks update the right candle', () => {
  const s = new CandleStore();
  s.applyTick(tick(10, 100));
  s.applyTick(tick(70, 101)); // next minute
  s.applyTick(tick(5, 90)); // late, earliest in the first minute: becomes its open
  s.applyTick(tick(50, 99)); // late, latest in the first minute: becomes its close
  const [a, b] = s.get('X', '1min');
  assert.deepEqual(ohlc(a), [90, 100, 90, 99]);
  assert.deepEqual([a.firstTs, a.lastTs, a.ticks], [T + 5, T + 50, 3]);
  assert.equal(b.close, 101);
  assert.equal(s.lastTick('X')!.price, 101, 'a late tick does not move the last price back');
  assert.equal(s.stats.late, 2);
});

test('equal timestamps fall back to arrival order', () => {
  // The free feed stamps every tick on the minute, so this is the normal case.
  const s = new CandleStore();
  for (const p of [100, 103, 98, 101]) s.applyTick(tick(0, p));
  assert.deepEqual(ohlc(s.get('X', '1min')[0]), [100, 103, 98, 101]);
  assert.equal(s.timestampResolution(), 'minute');
});

test('an exact repeat is counted, not treated as a trade', () => {
  const s = new CandleStore();
  s.applyTick(tick(0, 100));
  assert.deepEqual(s.applyTick(tick(0, 100)), []);
  assert.equal(s.stats.repeats, 1);
  assert.equal(s.get('X', '1min')[0].ticks, 1);
});

test('history merge: REST open, wider range, tick-built close, no duplicates', () => {
  const s = new CandleStore();
  s.applyTick(tick(30, 100));
  const history = [
    { time: T - 60, open: 95, high: 97, low: 94, close: 96 },
    { time: T, open: 96, high: 99, low: 96, close: 98 },
  ];
  s.mergeHistory('X', '1min', history);
  s.mergeHistory('X', '1min', history); // merging twice changes nothing
  const m1 = s.get('X', '1min');
  assert.deepEqual(m1.map((c) => c.time), [T - 60, T]);
  assert.deepEqual(ohlc(m1[0]), [95, 97, 94, 96]);
  assert.deepEqual(ohlc(m1[1]), [96, 100, 96, 100]);
  s.applyTick(tick(-30, 93)); // a late tick still lands in the REST candle
  assert.equal(s.get('X', '1min')[0].low, 93);
});

test('100k ticks stay fast and bounded', () => {
  const s = new CandleStore({ maxCandles: 1000 });
  const t0 = performance.now();
  for (let i = 0; i < 100_000; i++) s.applyTick(tick(i * 0.5, 100 + Math.sin(i)));
  const ms = performance.now() - t0;
  assert.ok(s.get('X', '1min', 5000).length <= 1000);
  assert.ok(ms < 1500, `100k ticks took ${ms.toFixed(0)} ms`);
});
