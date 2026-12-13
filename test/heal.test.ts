// The server heals its own holes from REST history (src/candles/heal.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CandleStore, type Bar, type Candle, type Change } from '../src/candles/store.ts';
import { healGaps } from '../src/candles/heal.ts';
import { createHeadlessChart } from '../lib/index.ts';

const T = Date.UTC(2026, 11, 13, 11, 10, 0) / 1000; // 11:10:00 UTC, a 5min boundary
const tick = (dt: number, price: number) => ({ symbol: 'X', price, ts: T + dt, rt: 0 });
const bar = (minute: number, open: number, high: number, low: number, close: number): Bar => ({ time: T + minute * 60, open, high, low, close });
const ohlc = (c: Candle) => [c.open, c.high, c.low, c.close];
const snapshot = (s: CandleStore, interval: string) => JSON.stringify(s.get('X', interval, 3000));

// Ticks for 11:10 to 11:16, the server is down for 11:17 and 11:18, ticks again from 11:19.
function storeWithHole(): CandleStore {
  const s = new CandleStore();
  for (let m = 0; m <= 6; m++) { s.applyTick(tick(m * 60, 100 + m)); s.applyTick(tick(m * 60, 100.5 + m)); }
  for (let m = 9; m <= 11; m++) { s.applyTick(tick(m * 60, 110 + m)); s.applyTick(tick(m * 60, 109 + m)); }
  return s;
}
// What REST answers at 11:21:30: every minute from 11:05 on, with its own numbers, and the minute in progress.
const rest = (): Bar[] => Array.from({ length: 17 }, (_, i) => bar(i - 5, 50, 500, 5, 55));

test('a hole is filled from REST; candles built from ticks are unchanged', () => {
  const s = storeWithHole();
  const before = s.get('X', '1min').map((c) => ({ ...c }));
  assert.deepEqual(before.map((c) => (c.time - T) / 60), [0, 1, 2, 3, 4, 5, 6, 9, 10, 11]);

  const changes = s.fillGaps('X', rest(), T + 11 * 60); // now is inside 11:21
  const after = s.get('X', '1min');
  assert.deepEqual(after.map((c) => (c.time - T) / 60), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 'both missing minutes are there, in order');
  assert.deepEqual(changes.filter((c) => c.interval === '1min').map((c) => (c.candle.time - T) / 60), [7, 8]);
  assert.deepEqual(ohlc(after[7]), [50, 500, 5, 55], 'the filled minute is the REST bar');
  assert.equal(after[7].ticks, 0);
  for (const c of before) assert.deepEqual(after.find((a) => a.time === c.time), c, 'a candle a tick built is exactly as it was');
  assert.equal(s.stats.filled, 2);

  // Nothing before the oldest candle (11:05 to 11:09 are not holes, they are before our range),
  // and a second pass with the same answer changes nothing.
  assert.equal(s.fillGaps('X', rest(), T + 11 * 60).length, 0);
  assert.equal(s.stats.filled, 2);
});

test('the minute still forming is never taken from REST', () => {
  const s = storeWithHole();
  const changes = s.fillGaps('X', [...rest(), bar(12, 1, 2, 0, 1)], T + 12 * 60);
  assert.ok(!changes.some((c) => c.candle.time === T + 12 * 60));
  assert.equal(s.get('X', '1min').at(-1)!.time, T + 11 * 60);
  // And an empty store has no holes: that is the boot backfill's job.
  assert.equal(new CandleStore().fillGaps('X', rest()).length, 0);
});

test('a filled minute widens the higher intervals that missed it, and keeps their close', () => {
  const s = storeWithHole();
  const five = s.get('X', '5min').find((c) => c.time === T + 300)!; // 11:15 to 11:20: ticks at 11:15, 11:16, 11:19
  const was = ohlc(five);
  const changes = s.fillGaps('X', rest(), T + 11 * 60);
  assert.deepEqual(ohlc(five), [was[0], 500, 5, was[3]], 'range widened; open and close are still the ticks\'');
  assert.ok(changes.some((c) => c.interval === '5min' && c.candle === five));
  // The 11:10 candle had no hole in it: untouched.
  assert.deepEqual(ohlc(s.get('X', '5min').find((c) => c.time === T)!), [100, 104.5, 100, 104.5]);
});

test('a higher-interval candle that came whole from REST is left alone; a missing one is built', () => {
  const s = new CandleStore();
  s.applyTick(tick(0, 100));
  s.applyTick(tick(16 * 60, 116)); // down from 11:01 to 11:15: the whole 11:05 and 11:10 candles are missing on 5min
  s.mergeHistory('X', '5min', [{ time: T + 300, open: 7, high: 9, low: 6, close: 8 }]); // 11:05 came from REST, complete
  const changes = s.fillGaps('X', Array.from({ length: 15 }, (_, i) => bar(i + 1, 50 + i, 60 + i, 40 + i, 51 + i)), T + 17 * 60);
  assert.equal(changes.filter((c) => c.interval === '1min').length, 15);
  const five = s.get('X', '5min');
  assert.deepEqual(five.map((c) => (c.time - T) / 60), [0, 5, 10, 15]);
  assert.deepEqual(ohlc(five[1]), [7, 9, 6, 8], 'REST saw that whole candle already');
  assert.deepEqual(ohlc(five[2]), [59, 73, 49, 64], '11:10 to 11:15 put together from its five minutes: first open, last close');
});

test('healGaps: one REST call per symbol, filled candles go to the hub, a failure is logged and skipped', async () => {
  const s = storeWithHole();
  const calls: string[] = [];
  const sent: Array<{ symbol: string; changes: Change[] }> = [];
  const lines: string[] = [];
  const filled = await healGaps({
    store: s,
    rest: { timeSeries: async (symbol, interval, n) => { calls.push(`${symbol} ${interval} ${n}`); if (symbol === 'Y') throw new Error('no such symbol'); return rest(); } },
    hub: { onCandles: (symbol, changes) => sent.push({ symbol, changes }) },
    symbols: ['Y', 'X'],
    now: () => (T + 11 * 60 + 30) * 1000,
    log: (l) => lines.push(l),
  });
  assert.equal(filled, 2);
  assert.deepEqual(calls, ['Y 1min 30', 'X 1min 30']);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].changes.filter((c) => c.interval === '1min').map((c) => (c.candle.time - T) / 60), [7, 8]);
  assert.ok(lines[0].includes('Y failed') && lines[1].includes('filled 2 missing 1min candle(s) from REST: 11:17, 11:18'));
});

test('healGaps applies nothing if the feed changed while REST was answering', async () => {
  const s = storeWithHole();
  const before = snapshot(s, '1min');
  let live = true;
  const filled = await healGaps({
    store: s, symbols: ['X'], hub: { onCandles: () => assert.fail('nothing to send') },
    rest: { timeSeries: async () => { live = false; return rest(); } },
    ok: () => live,
  });
  assert.equal(filled, 0);
  assert.equal(snapshot(s, '1min'), before);
});

test('REST has no bar for the minute either: it stays missing', () => {
  const s = storeWithHole();
  s.fillGaps('X', rest().filter((b) => b.time !== T + 8 * 60), T + 11 * 60);
  assert.deepEqual(s.get('X', '1min').map((c) => (c.time - T) / 60), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11]);
});

test('an open chart closes the hatch: the filled minute arrives as a normal candle and is inserted', () => {
  const s = storeWithHole();
  const chart = createHeadlessChart({ timeframe: '1m' });
  chart.setSeries('price');
  chart.setHistory('price', s.get('X', '1min').map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
  assert.equal(chart.getState().series.price.gaps.count, 2);
  const results = s.fillGaps('X', rest(), T + 11 * 60).filter((c) => c.interval === '1min')
    .map(({ candle: { time, open, high, low, close } }) => chart.update('price', { time, open, high, low, close }));
  assert.deepEqual(results, ['inserted', 'inserted']);
  assert.equal(chart.getState().series.price.gaps.count, 0);
  assert.equal(chart.getState().integrity.revisions, 0, 'filling a hole is not a revision of a closed candle');
});

test('the hub sends filled candles only to clients watching that series, with no tick needed', async () => {
  const { Hub } = await import('../src/stream/hub.ts');
  const hub = new Hub({ minGapMs: 1 });
  const client = (sub: object) => {
    const handlers: Record<string, (raw?: unknown) => void> = {};
    const out: any[] = [];
    const ws = { readyState: 1, bufferedAmount: 0, on: (e: string, fn: (raw?: unknown) => void) => { handlers[e] = fn; }, send: (m: string) => out.push(JSON.parse(m)) };
    hub.add(ws as any);
    handlers.message(JSON.stringify(sub));
    return { out, close: () => handlers.close() };
  };
  const watching = client({ type: 'sub', symbol: 'X', interval: '1min' });
  const other = client({ type: 'sub', symbol: 'Z', interval: '1min' });
  const s = storeWithHole();
  hub.onCandles('X', s.fillGaps('X', rest(), T + 11 * 60));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(watching.out.length, 1);
  assert.deepEqual(watching.out[0].candles.map((c: any) => [c.s, c.i, (c.c.time - T) / 60, c.c.close]), [['X', '1min', 7, 55], ['X', '1min', 8, 55]]);
  assert.deepEqual(watching.out[0].ticks, []);
  assert.equal(other.out.length, 0);
  watching.close(); other.close();
});
