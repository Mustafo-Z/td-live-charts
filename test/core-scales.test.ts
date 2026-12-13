import assert from 'node:assert/strict';
import test from 'node:test';
import { autoRange, decimalsFor, niceStep, priceAtY, yOfPrice } from '../lib/core/pricescale.ts';
import { clampView, formatTick, pan, retime, slotAtX, timeAtX, timeStep, xOfTime, zoomAt, MIN_SPACING } from '../lib/core/timescale.ts';
import { createHeadlessChart } from '../lib/index.ts';

const T = 1_797_120_000; // a UTC midnight
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('time scale: every interval owns one slot, so a missing candle leaves a hole', () => {
  const v = { interval: 60, right: T / 60 + 10, spacing: 8 };
  // 10 slots fit left of the right edge; consecutive minutes are 8 px apart.
  near(xOfTime(v, 800, T + 60) - xOfTime(v, 800, T), 8);
  // Minute T+300 sits 5 slots after T whether or not T+60..T+240 have candles.
  near(xOfTime(v, 800, T + 300) - xOfTime(v, 800, T), 40);
  near(xOfTime(v, 800, T), 800 - 9.5 * 8);
});

test('time scale: x -> time -> x round trip', () => {
  const v = { interval: 300, right: T / 300 + 3.25, spacing: 6.5 };
  for (const x of [0, 123.4, 799]) near(xOfTime(v, 800, timeAtX(v, 800, x)) - v.spacing / 2, x);
});

test('time scale: pan moves by pixels, zoom keeps the time under the cursor', () => {
  const v = { interval: 60, right: T / 60, spacing: 8 };
  pan(v, 80);
  near(v.right, T / 60 - 10);
  const before = timeAtX(v, 800, 250);
  zoomAt(v, 800, 250, 1.5);
  near(v.spacing, 12);
  near(timeAtX(v, 800, 250), before);
  zoomAt(v, 800, 250, 0.0001);
  assert.equal(v.spacing, MIN_SPACING);
  near(timeAtX(v, 800, 250), before);
});

test('time scale: changing the interval keeps the time under the cursor', () => {
  const v = { interval: 60, right: T / 60 + 100, spacing: 8 };
  const before = timeAtX(v, 800, 400);
  retime(v, 800, 400, 3600);
  near(timeAtX(v, 800, 400), before);
});

test('time scale: clamp keeps data on screen, with at most a quarter of the plot empty on either side', () => {
  // 100 slots across the plot, 400 slots of data (100 to 500).
  const v = { interval: 60, right: 5000, spacing: 8 };
  clampView(v, 800, 100, 500);
  assert.equal(v.right, 500 + 25, 'a quarter of the plot after the newest candle');
  v.right = -50;
  clampView(v, 800, 100, 500);
  assert.equal(v.right, 100 + 75, 'a quarter of the plot before the first candle');
  v.right = 300;
  clampView(v, 800, 100, 500);
  assert.equal(v.right, 300, 'inside the limits nothing moves');
  // The room kept after the newest candle is allowed even when it is more than a quarter.
  v.right = 5000;
  clampView(v, 800, 100, 500, 40);
  assert.equal(v.right, 540);
  // Too few candles for both limits (20 slots of data, 100 across): 3 slots stay on screen.
  v.right = 5000;
  clampView(v, 800, 100, 120);
  assert.equal(v.right, 120 - 3 + 100);
  v.right = -50;
  clampView(v, 800, 100, 120);
  assert.equal(v.right, 103);
});

test('time scale: label steps are round and at least 84 px apart', () => {
  assert.equal(timeStep({ interval: 60, right: 0, spacing: 8 }), 900);
  assert.equal(timeStep({ interval: 60, right: 0, spacing: 1 }), 7200);
  assert.equal(timeStep({ interval: 86400, right: 0, spacing: 8 }), 2592000);
  assert.equal(timeStep({ interval: 14400, right: 0, spacing: 8 }), 172800);
  assert.equal(formatTick(T), '13 Dec');
  assert.equal(formatTick(T + 3660), '01:01');
});

test('price scale: price <-> y, top is max', () => {
  const r = { min: 100, max: 200 };
  assert.equal(yOfPrice(r, 400, 200), 0);
  assert.equal(yOfPrice(r, 400, 100), 400);
  assert.equal(yOfPrice(r, 400, 150), 200);
  near(priceAtY(r, 400, yOfPrice(r, 400, 137.25)), 137.25);
});

test('price scale: autoscale pads the visible range and survives a flat one', () => {
  const r = { min: 0, max: 0 };
  autoRange(100, 200, r);
  near(r.min, 92);
  near(r.max, 208);
  autoRange(50, 50, r);
  assert.ok(r.min < 50 && r.max > 50 && r.max - r.min > 0);
  autoRange(0, 0, r);
  assert.ok(r.max > r.min);
});

test('price scale: tick steps are 1, 2, 2.5 or 5 times a power of ten', () => {
  assert.equal(niceStep(100, 10), 10);
  assert.equal(niceStep(100, 6), 20);
  assert.equal(niceStep(100, 4), 25);
  assert.equal(niceStep(100, 3), 50);
  near(niceStep(0.0042, 5), 0.001);
  assert.equal(niceStep(91_000, 8), 20_000);
  assert.equal(decimalsFor(10), 0);
  assert.equal(decimalsFor(0.5), 1);
  assert.equal(decimalsFor(0.25), 2);
  assert.equal(decimalsFor(2.5), 1);
  assert.equal(decimalsFor(0.001), 3);
});

test('headless chart: a scene is plain draw commands, with a hole where data is missing', () => {
  const chart = createHeadlessChart({ barSpacing: 10 });
  chart.setSeries('p', { label: 'TEST' });
  const candles = [0, 1, 2, 6, 7].map((i) => ({ time: T + i * 60, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i }));
  chart.setHistory('p', candles);
  const scene = chart.buildScene(800, 400);
  const cmds = scene.commands.slice(0, scene.count);
  assert.ok(cmds.every((c) => ['rect', 'line', 'text', 'path'].includes(c.kind)));
  const bodies = cmds.filter((c) => c.kind === 'rect' && c.w === 7).map((c) => c.x); // 10 px slots -> 7 px bodies
  assert.equal(bodies.length, 5);
  near(bodies[1] - bodies[0], 10);
  near(bodies[3] - bodies[2], 40); // three empty slots between minute 2 and minute 6
  assert.equal(chart.getState().series.p.gaps.count, 3);
  assert.equal(chart.buildScene(800, 400), scene); // the command buffer is reused
});

test('headless chart: the view follows new candles on the live edge and stays put when panned away', () => {
  const chart = createHeadlessChart();
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 200 }, (_, i) => ({ time: T + i * 60, open: 1, high: 2, low: 0, close: 1 })));
  chart.buildScene(800, 400);
  const a = chart.getState();
  assert.equal(a.following, true);
  chart.update('p', { time: T + 200 * 60, price: 1 });
  const b = chart.getState();
  assert.equal(b.visibleRange!.to - a.visibleRange!.to, 60);
  // Reconnect refetch: merged history must not move the view either.
  chart.setHistory('p', [{ time: T + 200 * 60, open: 1, high: 3, low: 0, close: 2 }], { merge: true });
  assert.deepEqual(chart.getState().visibleRange, b.visibleRange);
  assert.equal(chart.getState().series.p.candles, 201);
});

test('getState is a frozen snapshot with no candle arrays', () => {
  const chart = createHeadlessChart();
  chart.setSeries('p');
  chart.setHistory('p', [{ time: T, open: 1, high: 2, low: 0, close: 1 }]);
  const s = chart.getState();
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.series) && Object.isFrozen(s.series.p));
  assert.equal(JSON.stringify(s).includes('['), true); // gap ranges only
  assert.equal(Object.keys(chart).includes('core'), false);
});
