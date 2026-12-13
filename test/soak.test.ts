// Soak: 1,000,000 updates into one headless chart. Everything it keeps stays bounded.
// Prints the numbers quoted in the README.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessChart } from '../lib/index.ts';
import { REVISION_LOG } from '../lib/core/series.ts';

test('1,000,000 updates: candles, revision log and heap stay bounded', () => {
  const MAX = 5000;
  const UPDATES = 1_000_000;
  const chart = createHeadlessChart({ timeframe: '5m', maxCandles: MAX, timers: { now: () => 0, set: () => 0, clear: () => {} } });
  chart.setSeries('p');
  let events = 0;
  chart.on('revision', () => events++);

  // A deterministic feed: 20 ticks a minute for about 49 days, so every store
  // overflows many times. Every 10th tick is 3 minutes late (a revision), every
  // 50th is an exact repeat, every 1000th skips 20 minutes (a gap).
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let t = 1_797_120_000;
  let price = 100;
  const heap = () => { (globalThis as any).gc?.(); return process.memoryUsage().heapUsed; };
  const samples: number[] = [];
  const started = performance.now();
  for (let i = 1; i <= UPDATES; i++) {
    t += 3;
    if (i % 1000 === 1) t += 1200;
    price = Math.max(1, price + (rnd() - 0.5) * 0.2);
    const tick = { time: i % 10 === 0 ? t - 180 : t, price: Math.round(price * 100) / 100 };
    chart.update('p', tick);
    if (i % 50 === 7) chart.update('p', tick);
    if (i % 2000 === 0) chart.buildScene(1200, 600);
    if (i % 250_000 === 0) samples.push(heap());
  }
  const ms = performance.now() - started;

  const s = chart.getState();
  const c = s.series.p.counters;
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  assert.equal(s.series.p.candles, MAX, 'the shown timeframe holds exactly maxCandles');
  assert.equal(total, UPDATES + UPDATES / 50, 'every update is counted exactly once');
  assert.ok(s.integrity.revisions > REVISION_LOG, 'far more revisions happened than the log holds');
  assert.equal(events, s.integrity.revisions);
  assert.ok(s.integrity.revisionsDropped >= s.integrity.revisions - REVISION_LOG * 2, 'the rest were dropped and counted');
  // The heap does not grow with the number of updates: the last quarter adds less than 2 MB.
  const grew = samples[3] - samples[1];
  // Without --expose-gc (npm test passes it) there is no gc() to call, and heapUsed
  // then includes garbage not collected yet: the number means nothing, so it is
  // not asserted. Everything else in this test still is.
  if (typeof (globalThis as any).gc === 'function') {
    assert.ok(grew < 2 * 1024 * 1024, `heap grew ${grew} bytes between update 500k and 1M`);
  } else console.log('soak: heap assertion skipped, gc() is not available. Run `npm test`, or add --expose-gc, to check the heap.');
  const scene = chart.buildScene(1200, 600);
  assert.ok(scene.count > 0 && scene.count < 3000, `a frame is ${scene.count} commands, however much history there is`);

  console.log(`soak: ${UPDATES.toLocaleString('en')} updates in ${Math.round(ms)} ms (${Math.round(UPDATES / ms * 1000).toLocaleString('en')}/s)`);
  console.log(`soak: candles kept ${s.series.p.candles} (cap ${MAX}); revisions ${s.integrity.revisions}, kept ${s.integrity.revisions - s.integrity.revisionsDropped}, dropped ${s.integrity.revisionsDropped}; gaps ${s.integrity.gaps}`);
  console.log(`soak: counters ${JSON.stringify(c)}`);
  console.log(`soak: heap MB at 250k/500k/750k/1M: ${samples.map((b) => (b / 1048576).toFixed(1)).join(' / ')}; frame ${scene.count} commands`);
  chart.destroy();
});
