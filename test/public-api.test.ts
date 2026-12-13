// A judge's harness: only what the package exports, no core imports. Each test
// is an edge case from the brief, checked from the outside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChart, createHeadlessChart, type Candle } from '../lib/index.ts';

const T = 1_797_120_000; // a UTC midnight
const M = 60;
const c = (time: number, o: number, h = o, l = o, cl = o): Candle => ({ time, open: o, high: h, low: l, close: cl });
const hist = (n: number, from = T, step = M) => Array.from({ length: n }, (_, i) => c(from + i * step, 100 + i, 101 + i, 99 + i, 100.5 + i));
const quiet = { now: () => (T + 100_000) * 1000, set: () => 0, clear: () => {} };

// A browser in which a removed canvas measures 0 x 0, as real ones do.
function fakeBrowser() {
  const g = globalThis as any;
  const saved = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'].map((k) => [k, g[k]] as const);
  const frames = new Map<number, () => void>();
  let n = 0;
  let attached = false;
  const target = () => ({ addEventListener() {}, removeEventListener() {} });
  g.window = { ...target(), devicePixelRatio: 2 };
  g.document = {
    createElement: () => ({
      ...target(), style: {}, width: 0, height: 0, setAttribute() {}, setPointerCapture() {},
      getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: attached ? 800 : 0, height: attached ? 400 : 0 }),
      remove() { attached = false; },
    }),
  };
  g.ResizeObserver = class { observe() {} disconnect() {} };
  g.requestAnimationFrame = (fn: () => void) => { frames.set(++n, fn); return n; };
  g.cancelAnimationFrame = (i: number) => { frames.delete(i); };
  return { frames, container: { appendChild() { attached = true; } } as any, restore: () => { for (const [k, v] of saved) g[k] = v; } };
}

test('calls made after destroy() schedule nothing', () => {
  const b = fakeBrowser();
  try {
    const late: string[] = [];
    const after = (name: string, fn: (chart: ReturnType<typeof createChart>) => void) => {
      const chart = createChart(b.container, {});
      chart.setSeries('p');
      chart.setHistory('p', hist(50));
      chart.destroy();
      assert.equal(b.frames.size, 0);
      fn(chart);
      if (b.frames.size) late.push(name);
      b.frames.clear();
    };
    after('resize(300, 200)', (ch) => ch.resize(300, 200));
    after('resize()', (ch) => ch.resize());
    after('setTimeframe', (ch) => ch.setTimeframe('1h'));
    after('setSeries', (ch) => ch.setSeries('q'));
    after('setXray', (ch) => ch.setXray(T));
    after('update', (ch) => ch.update('p', { time: T + 3600, price: 1 }));
    assert.deepEqual(late, [], `scheduled a frame after destroy(): ${late.join(', ')}`);
  } finally {
    b.restore();
  }
});

test('a destroyed chart takes no new series', () => {
  const chart = createHeadlessChart({ timers: quiet });
  chart.setSeries('p');
  chart.destroy();
  chart.setSeries('q');
  assert.deepEqual(Object.keys(chart.getState().series), []);
});

test('a millisecond timestamp is rejected instead of taking over the live edge', () => {
  const chart = createHeadlessChart({ timers: quiet });
  chart.setSeries('p');
  chart.resize(800, 400);
  chart.setHistory('p', [...hist(100), c((T + 100 * M) * 1000, 300)]); // one candle in milliseconds
  assert.equal(chart.getState().series.p.candles, 100);
  assert.equal(chart.getState().series.p.counters.invalid, 1, 'setHistory counts the candle it left out');
  assert.equal(chart.update('p', { time: (T + 100 * M) * 1000, price: 200 }), 'invalid');
  assert.equal(chart.update('p', c((T + 100 * M) * 1000, 200)), 'invalid');
  assert.equal(chart.update('p', { time: T + 100 * M + 5, price: 200 }), 'appended');
  const s = chart.getState();
  assert.equal(s.series.p.last!.time, T + 100 * M);
  assert.equal(s.integrity.gaps, 0);
  assert.equal(s.series.p.counters.invalid, 3);
});

// Distinct timestamps only: ticks that share one cannot be told from new trades (docs/UPDATE-RULES.md).
test('a resent batch of ticks with distinct timestamps leaves every candle as it was', () => {
  const chart = createHeadlessChart({ timers: quiet });
  chart.setSeries('p');
  const ticks = [{ time: T + 1, price: 10 }, { time: T + 30, price: 12 }, { time: T + 61, price: 11 }, { time: T + 62, price: 10.5 }];
  for (const t of ticks) chart.update('p', t);
  const before = chart.getState().series.p.last;
  for (const t of ticks) chart.update('p', t); // the feed resends after a reconnect
  assert.deepEqual(chart.getState().series.p.last, before);
  assert.equal(chart.getState().integrity.revisions, 0);
});

test('scales hold across resize, a timeframe round trip and a zoom round trip', () => {
  const chart = createHeadlessChart({ timers: quiet });
  chart.setSeries('p');
  chart.resize(800, 400);
  chart.setHistory('p', hist(1500));
  chart.buildScene();
  chart.panBy(300); // off the live edge
  const a = chart.getState();
  chart.resize(500, 400);
  chart.buildScene();
  const b = chart.getState();
  assert.equal(b.visibleRange!.to, a.visibleRange!.to, 'resize keeps the right edge');
  assert.equal(b.barSpacing, a.barSpacing, 'resize keeps the bar spacing');
  chart.resize(800, 400);
  chart.buildScene();
  const before = chart.getState().visibleRange!;
  chart.setTimeframe('5m');
  chart.setHistory('p', hist(400, T, 5 * M), { timeframe: '5m' });
  chart.buildScene();
  chart.setTimeframe('1m');
  chart.setHistory('p', hist(1500));
  chart.buildScene();
  const back = chart.getState().visibleRange!;
  assert.ok(Math.abs(back.to - before.to) < 1 && Math.abs(back.from - before.from) < 1, 'timeframe round trip');
  chart.zoomBy(2, 400);
  chart.zoomBy(0.5, 400);
  const z = chart.getState().visibleRange!;
  assert.ok(Math.abs(z.to - before.to) < 1 && Math.abs(z.from - before.from) < 1, 'zoom round trip');
});

test('a late 1-minute candle on 1h widens the shown hour; a 6-minute hole is reported', () => {
  const chart = createHeadlessChart({ timeframe: '1h', timers: quiet });
  chart.setSeries('p');
  const gaps: number[] = [];
  chart.on('gap', (e) => gaps.push(e.count));
  chart.setHistory('p', hist(10, T, 3600), { timeframe: '1h' });
  chart.setHistory('p', hist(30, T + 9 * 3600), { timeframe: '1m' });
  chart.update('p', c(T + 9 * 3600 + 5 * M, 100, 500, 50, 100));
  const last = chart.getState().series.p.last!;
  assert.equal(last.high, 500);
  assert.equal(last.low, 50);
  chart.setTimeframe('1m');
  chart.setHistory('p', hist(30, T + 9 * 3600));
  chart.update('p', c(T + 9 * 3600 + 36 * M, 1)); // minutes 30 to 35 missing
  assert.deepEqual(gaps, [6]);
});

// "No layout jumps": the price axis is as wide as its labels, so a price that
// gains a digit used to narrow the plot and shift every candle sideways.
test('a live tick that adds a digit to the price labels does not move the plot', () => {
  const chart = createHeadlessChart({ timers: quiet });
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 50 }, (_, i) => ({ time: T + i * M, open: 99, high: 99.6, low: 98.8, close: 99.2 })));
  const lastX = (scene: ReturnType<typeof chart.buildScene>) => {
    const bodies = scene.commands.slice(0, scene.count).filter((c) => c.kind === 'rect' && c.h < scene.plotHeight && c.x + c.w <= scene.plotWidth && c.y + c.h <= scene.plotHeight);
    return Math.max(...bodies.map((c) => c.x));
  };
  const a = chart.buildScene(800, 400);
  const before = { plotWidth: a.plotWidth, decimals: a.decimals, x: lastX(a) };
  assert.equal(chart.update('p', { time: T + 49 * M + 5, price: 100.4 }), 'updated');
  const b = chart.buildScene(800, 400);
  assert.notEqual(b.decimals, before.decimals, 'the labels did change: this is the case that used to jump');
  assert.equal(b.plotWidth, before.plotWidth, 'the plot is as wide as before');
  assert.equal(lastX(b), before.x, 'and the last candle is where it was');

  // The other way round: the axis may grow when it must, and then stays.
  const c2 = createHeadlessChart({ timers: quiet });
  c2.setSeries('p');
  c2.setHistory('p', [{ time: T, open: 9, high: 9.5, low: 8.5, close: 9 }]);
  const narrow = c2.buildScene(800, 400).plotWidth;
  c2.update('p', { time: T + M, price: 123456789 });
  const wide = c2.buildScene(800, 400).plotWidth;
  assert.ok(wide < narrow, 'labels that do not fit get a wider axis');
  c2.update('p', { time: T + 2 * M, price: 123456700 });
  assert.equal(c2.buildScene(800, 400).plotWidth, wide);
  // A new view starts again: timeframe, size.
  c2.resize(700, 400);
  c2.setHistory('p', [{ time: T, open: 9, high: 9.5, low: 8.5, close: 9 }]);
  assert.equal(800 - narrow, 700 - c2.buildScene().plotWidth, 'new history at a new size: the axis is as narrow as its labels again');
});

test('scrollTo puts a time in the middle of the plot, and stops at the loaded candles', () => {
  const chart = createHeadlessChart({ timeframe: '1m' });
  chart.resize(800, 400);
  chart.setSeries('price', { type: 'candles' });
  const T0 = 1797120000;
  chart.setHistory('price', Array.from({ length: 600 }, (_, i) => ({ time: T0 + i * 60, open: 10, high: 11, low: 9, close: 10 })));
  chart.buildScene();
  const spacing = chart.getState().barSpacing;
  chart.scrollTo(T0 + 300 * 60);
  const r = chart.getState().visibleRange!;
  assert.equal((r.from + r.to) / 2, T0 + 300 * 60 + 30, 'the middle of the plot is the middle of that candle');
  assert.equal(chart.getState().barSpacing, spacing, 'zoom is kept');
  assert.equal(chart.getState().following, false);
  chart.scrollTo(T0 + 5000 * 60);
  assert.equal(chart.getState().following, true, 'past the newest candle it stops at the live edge');
  chart.scrollTo(NaN);
  assert.equal(chart.getState().following, true, 'not a time: ignored');
  chart.destroy();
  chart.scrollTo(T0);
});

test('older history merged behind what is loaded: the view, the scale and the candles already there do not change', () => {
  const T0 = 1_797_120_000;
  const candle = (i: number) => ({ time: T0 + i * 60, open: 100 + (i % 7), high: 108 + (i % 7), low: 99, close: 101 + (i % 5) });
  const all = Array.from({ length: 5000 }, (_, i) => candle(i));
  for (const panned of [false, true]) {
    const chart = createHeadlessChart();
    chart.setSeries('p');
    chart.setHistory('p', all.slice(3500));
    chart.resize(800, 400);
    chart.buildScene(800, 400);
    if (panned) { chart.zoomBy(0.5, 300); chart.panBy(400); }
    const snap = () => { const sc = chart.buildScene(800, 400), s = chart.getState(); return { range: s.visibleRange, spacing: s.barSpacing, following: s.following, plot: sc.plotWidth, min: sc.range.min, max: sc.range.max }; };
    const before = snap();
    const newest = chart.getCandles('p').slice(-1500);

    assert.equal(chart.setHistory('p', all.slice(0, 3500), { merge: true }), true);
    assert.deepEqual(snap(), before);
    const after = chart.getCandles('p');
    assert.equal(after.length, 5000);
    assert.deepEqual(after, all);
    assert.deepEqual(after.slice(-1500), newest);
    const s = chart.getState();
    assert.equal(s.series.p.counters.inserted, 3500);
    assert.equal(s.integrity.gaps, 0);
    assert.equal(s.integrity.revisions, 0, 'history behind the first candle is not a revision');
  }
});
