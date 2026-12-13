// View behaviour through the headless public API plus the core's input actions.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ChartCore } from '../lib/core/chart.ts';

const T = 1_797_120_000;
const flat = (n: number, interval = 60, start = T) => Array.from({ length: n }, (_, i) => ({ time: start + i * interval, open: 10, high: 12, low: 9, close: 11 }));
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

function chart(n = 500) {
  let frames = 0;
  const core = new ChartCore({}, () => frames++);
  core.setSeries('p', { label: 'T' });
  core.setHistory('p', flat(n));
  core.buildScene(800, 400);
  return { core, frames: () => frames };
}

test('pan moves the view, leaves the live edge, and new candles then do not move it', () => {
  const { core } = chart();
  const a = core.getState();
  core.panBy(160); // 20 slots back at 8 px
  const b = core.getState();
  assert.equal(b.visibleRange!.to - a.visibleRange!.to, -20 * 60);
  assert.equal(b.following, false);
  core.update('p', { time: T + 500 * 60, price: 11 });
  assert.deepEqual(core.getState().visibleRange, b.visibleRange);
  core.scrollToLive();
  assert.equal(core.getState().following, true);
});

test('pan cannot lose the data', () => {
  const { core } = chart(100);
  core.panBy(1e7);
  assert.ok(core.getState().visibleRange!.to > T);
  core.panBy(-1e7);
  assert.ok(core.getState().visibleRange!.from < T + 100 * 60);
});

test('zoom keeps the time under the cursor', () => {
  const { core } = chart();
  core.setCrosshair(300, 100);
  const before = core.getState().crosshair!.time;
  core.zoomBy(1.7, 300);
  core.setCrosshair(300, 100);
  assert.equal(core.getState().crosshair!.time, before);
  assert.ok(Math.abs(core.getState().barSpacing - 8 * 1.7) < 1e-9);
});

test('timeframe switch keeps the time under the cursor when panned away from live', () => {
  const { core } = chart();
  core.panBy(800);
  core.setCrosshair(300, 100);
  const before = core.getState().crosshair!.time;
  core.clearCrosshair(); // the pointer left to click a timeframe button
  core.setTimeframe('5m');
  core.setCrosshair(300, 100);
  const after = core.getState().crosshair!.time;
  assert.equal(after, Math.floor(before / 300) * 300); // the 5min slot that holds that minute
  assert.equal(core.getState().timeframe, '5m');
});

test('timeframe switch on the live edge stays on the live edge', () => {
  const { core } = chart();
  core.setTimeframe('1h');
  assert.equal(core.getState().following, true);
  core.setHistory('p', flat(300, 3600, T - 290 * 3600));
  assert.equal(core.getState().following, true);
});

test('crosshair reports time, price and the candle; a gap reports no candle', () => {
  const { core } = chart();
  const events: Array<{ time: number; candle: unknown } | null> = [];
  core.on('crosshair', (e) => events.push(e));
  core.setCrosshair(400, 200);
  const e = events[0]!;
  assert.equal(e.time % 60, 0);
  assert.deepEqual(e.candle, { time: e.time, open: 10, high: 12, low: 9, close: 11 });
  near(core.getState().crosshair!.price, 10.5, 0.2);
  core.clearCrosshair();
  assert.equal(events[1], null);
  assert.equal(core.getState().crosshair, null);
});

test('resize keeps the right edge and the bar spacing', () => {
  const { core } = chart();
  const a = core.getState();
  core.resize(400, 300);
  core.buildScene();
  const b = core.getState();
  assert.equal(b.visibleRange!.to, a.visibleRange!.to);
  assert.equal(b.barSpacing, a.barSpacing);
  assert.ok(b.visibleRange!.from > a.visibleRange!.from);
});

test('nothing visible changed -> no frame requested', () => {
  const { core, frames } = chart();
  const n = frames();
  core.update('p', { time: T + 499 * 60, price: 11 }); // new tick: frame
  assert.equal(frames(), n + 1);
  core.update('p', { time: T + 499 * 60, price: 11 }); // duplicate: no frame
  core.update('p', { time: NaN, price: 1 }); // invalid: no frame
  core.resize(800, 400); // same size: no frame
  core.clearCrosshair(); // no crosshair to clear: no frame
  assert.equal(frames(), n + 1);
});

test('events can be removed, and destroy removes the rest', () => {
  const { core } = chart();
  let n = 0;
  const fn = () => n++;
  core.on('range', fn);
  core.panBy(10);
  core.off('range', fn);
  core.panBy(10);
  assert.equal(n, 1);
  core.on('range', fn);
  let destroyed = 0;
  core.on('destroy', () => destroyed++);
  core.destroy();
  core.destroy();
  assert.equal(destroyed, 1);
});

// How much of the plot the loaded candles cover, 0 to 1.
function covered(core: ChartCore, n: number): number {
  const s = core.getState();
  const plot = core.buildScene(800, 400).plotWidth;
  const perPx = (s.visibleRange!.to - s.visibleRange!.from) / plot; // seconds per pixel
  const from = Math.max(s.visibleRange!.from, T);
  const to = Math.min(s.visibleRange!.to, T + n * 60);
  return Math.max(0, to - from) / perPx / plot;
}

for (const n of [120, 1440]) {
  for (const [edge, x] of [['left', 0], ['right', 1e9]] as const) {
    test(`zooming out 40 times at the ${edge} edge with ${n} candles never leaves more than a quarter of the plot empty`, () => {
      const { core } = chart(n);
      const anchor = Math.min(x, core.buildScene(800, 400).plotWidth);
      for (let i = 0; i < 40; i++) {
        core.zoomBy(0.8, anchor);
        const c = covered(core, n);
        assert.ok(c >= 0.75 - 1e-9, `after zoom ${i + 1}: candles cover ${(c * 100).toFixed(1)}% of the plot`);
      }
      // The bars never get thinner than the floor.
      const s = core.getState();
      // Anchored at the right edge the newest candle stays put, so the view ends on all of them.
      if (edge === 'right') {
        assert.ok(s.visibleRange!.from <= T && s.visibleRange!.to >= T + n * 60, 'all candles visible');
        assert.ok(covered(core, n) > 0.95, 'and they fill the plot');
      }
      assert.ok(s.barSpacing >= 0.5);
    });
  }
}

test('zoom out away from both edges, pan to either end: the empty part stays within a quarter', () => {
  const { core } = chart(1440);
  for (let i = 0; i < 6; i++) core.zoomBy(0.8, 300);
  core.panBy(1e7); // as far back as it goes
  assert.ok(covered(core, 1440) >= 0.75 - 1e-9);
  assert.ok(core.getState().visibleRange!.from < T, 'some room before the first candle is allowed');
  core.panBy(-1e7); // and as far forward
  assert.ok(covered(core, 1440) >= 0.75 - 1e-9);
  // Zooming in is never held back by the floor.
  const before = core.getState().barSpacing;
  core.zoomBy(1.25, 300);
  near(core.getState().barSpacing, before * 1.25);
});
