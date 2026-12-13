// The update rules in docs/UPDATE-RULES.md, one test per rule.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SeriesStore } from '../lib/core/store.ts';
import { Series } from '../lib/core/series.ts';

const T = 1_797_120_000; // a UTC midnight
const candle = (time: number, o: number, h = o, l = o, c = o) => ({ time, open: o, high: h, low: l, close: c });
const times = (s: SeriesStore) => Array.from(s.candles.time.subarray(0, s.candles.length));

test('same interval as the last candle updates it', () => {
  const s = new SeriesStore(60, 100);
  assert.equal(s.apply({ time: T, price: 10 }), 'appended');
  assert.equal(s.apply({ time: T + 20, price: 12 }), 'updated');
  assert.equal(s.apply({ time: T + 59, price: 9 }), 'updated');
  assert.deepEqual(s.candles.get(0), candle(T, 10, 12, 9, 9));
  assert.equal(s.candles.length, 1);
});

test('newer interval appends', () => {
  const s = new SeriesStore(60, 100);
  s.apply({ time: T, price: 10 });
  assert.equal(s.apply({ time: T + 60, price: 11 }), 'appended');
  assert.deepEqual(times(s), [T, T + 60]);
});

test('older tick merges into its own candle and never reorders or changes a newer close', () => {
  const s = new SeriesStore(60, 100);
  s.apply({ time: T + 10, price: 10 });
  s.apply({ time: T + 50, price: 11 });
  s.apply({ time: T + 60, price: 12 });
  assert.equal(s.apply({ time: T + 30, price: 20 }), 'merged');
  assert.deepEqual(s.candles.get(0), candle(T, 10, 20, 10, 11)); // high widened, close kept
  assert.deepEqual(times(s), [T, T + 60]);
});

test('older tick for an interval with no candle is inserted in time order', () => {
  const s = new SeriesStore(60, 100);
  s.apply({ time: T, price: 10 });
  s.apply({ time: T + 180, price: 13 });
  assert.equal(s.apply({ time: T + 60, price: 11 }), 'inserted');
  assert.deepEqual(times(s), [T, T + 60, T + 180]);
});

test('equal timestamps: arrival order decides the close', () => {
  const s = new SeriesStore(60, 100);
  for (const price of [10, 12, 11]) s.apply({ time: T, price });
  assert.deepEqual(s.candles.get(0), candle(T, 10, 12, 10, 11));
});

test('exact duplicate is ignored and reported', () => {
  const s = new SeriesStore(60, 100);
  s.apply({ time: T, price: 10 });
  assert.equal(s.apply({ time: T, price: 10 }), 'duplicate');
  s.applyCandle(candle(T + 60, 1, 2, 0, 1));
  assert.equal(s.applyCandle(candle(T + 60, 1, 2, 0, 1)), 'duplicate');
  assert.equal(s.applyCandle(candle(T + 60, 1, 3, 0, 2)), 'updated');
});

test('older than the kept window is dropped and reported', () => {
  const s = new SeriesStore(60, 3);
  for (let i = 0; i < 5; i++) s.apply({ time: T + i * 60, price: i });
  assert.deepEqual(times(s), [T + 120, T + 180, T + 240]);
  assert.equal(s.apply({ time: T, price: 99 }), 'dropped');
  assert.equal(s.candles.length, 3);
});

test('non-finite input is rejected', () => {
  const s = new SeriesStore(60, 3);
  assert.equal(s.apply({ time: T, price: NaN }), 'invalid');
  assert.equal(s.apply(candle(NaN, 1)), 'invalid');
  assert.equal(s.candles.length, 0);
});

test('missing intervals are counted with their ranges', () => {
  const s = new SeriesStore(60, 100);
  s.setHistory([candle(T, 1), candle(T + 60, 1), candle(T + 240, 1), candle(T + 360, 1)]);
  assert.deepEqual(s.gaps(), { count: 3, ranges: [{ from: T + 120, to: T + 180 }, { from: T + 300, to: T + 300 }] });
});

test('setHistory sorts, and the last candle for a time wins', () => {
  const s = new SeriesStore(60, 100);
  s.setHistory([candle(T + 60, 2), candle(T, 1), candle(T + 60, 3)]);
  assert.deepEqual(times(s), [T, T + 60]);
  assert.equal(s.candles.close[1], 3);
});

test('refetch after a reconnect merges without duplicates', () => {
  const s = new Series({}, 60, 100);
  s.setHistory([candle(T, 1), candle(T + 60, 2)], 60, false);
  s.update({ time: T + 70, price: 2.5 });
  // The server's view from the last candle on: T+60 has moved, T+120 and T+180 are new.
  s.setHistory([candle(T + 60, 2, 3, 2, 3), candle(T + 120, 3), candle(T + 180, 4)], 60, true);
  assert.equal(s.shown.length, 4);
  assert.deepEqual(s.gaps().count, 0);
  s.setHistory([candle(T + 180, 4)], 60, true);
  assert.equal(s.counters.duplicate, 1);
});

test('live 1min updates build the current candle of a higher timeframe', () => {
  const s = new Series({}, 60, 100);
  s.setTimeframe(300);
  s.setHistory([candle(T, 10, 12, 9, 11), candle(T + 300, 11, 13, 11, 12)], 300, false);
  // History says the 5min candle at T+300 is 11/13/11/12; live ticks move on from there.
  s.update({ time: T + 400, price: 14 });
  assert.deepEqual(s.shown.get(1), candle(T + 300, 11, 14, 11, 14));
  s.update({ time: T + 410, price: 10 });
  assert.deepEqual(s.shown.get(1), candle(T + 300, 11, 14, 10, 10));
  // The next 5min interval opens a new candle.
  s.update({ time: T + 600, price: 10.5 });
  assert.equal(s.shown.length, 3);
  assert.deepEqual(s.shown.get(2), candle(T + 600, 10.5));
  // A late tick for a closed candle widens it but does not move its close.
  s.update({ time: T + 30, price: 20 });
  assert.deepEqual(s.shown.get(0), candle(T, 10, 20, 9, 11));
});

test('switching timeframe swaps history and keeps the 1min candles', () => {
  const s = new Series({}, 60, 100);
  s.setHistory([candle(T, 1), candle(T + 60, 2), candle(T + 300, 3)], 60, false);
  s.setTimeframe(300); // before 5min history arrives, 5min candles come from the 1min ones
  assert.deepEqual(s.shown.get(0), candle(T, 1, 2, 1, 2));
  assert.equal(s.shown.length, 2);
  assert.equal(s.setHistory([candle(T, 1)], 900, false), false); // a late response for another timeframe
  s.setTimeframe(60);
  assert.equal(s.shown.length, 3);
});

test('a 1min window can be loaded while a higher timeframe is shown', () => {
  const s = new Series({}, 60, 100);
  s.setTimeframe(3600);
  s.setHistory([candle(T, 10, 15, 5, 12)], 3600, false);
  assert.equal(s.setHistory([candle(T + 600, 11), candle(T + 660, 12)], 60, false), true);
  assert.equal(s.base.candles.length, 2);
  assert.deepEqual(s.shown.get(0), candle(T, 10, 15, 5, 12)); // the hour is still the hour
});

test('100,000 ticks stay inside the window', () => {
  const s = new SeriesStore(60, 500);
  for (let i = 0; i < 100_000; i++) s.apply({ time: T + i * 7, price: 100 + Math.sin(i / 50) });
  assert.equal(s.candles.length, 500);
  assert.deepEqual(s.gaps().count, 0);
});
