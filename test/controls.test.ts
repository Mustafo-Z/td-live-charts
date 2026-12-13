// The "Latest" button, what a double click means, and the empty first frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessChart, type Candle } from '../lib/index.ts';
import { ChartCore } from '../lib/core/chart.ts';

const T = 1_797_120_000;
const candle = (i: number, interval = 60): Candle => ({ time: T + i * interval, open: 100, high: 101, low: 99, close: 100.5 });
const texts = (scene: { commands: Array<{ kind: string; text: string }>; count: number }) => scene.commands.slice(0, scene.count).filter((c) => c.kind === 'text').map((c) => c.text);
const LATEST = 'Latest \u2192';

test('"Latest" button: shown only while the view is off the newest candle; pressing it goes back', () => {
  const chart = createHeadlessChart({ timeframe: '1m', barSpacing: 10 });
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 300 }, (_, i) => candle(i)));
  let scene = chart.buildScene(800, 400);
  assert.equal(chart.getState().following, true);
  assert.ok(!texts(scene).includes(LATEST), 'following: no button');
  assert.equal(chart.press(scene.plotWidth - 40, scene.plotHeight - 20), false, 'nothing to press there');

  chart.panBy(400);
  assert.equal(chart.getState().following, false);
  scene = chart.buildScene(800, 400);
  const button = scene.commands.slice(0, scene.count).find((c) => c.kind === 'text' && c.text === LATEST)!;
  assert.ok(button, 'not following: the button is drawn');
  assert.ok(button.x > scene.plotWidth - 100 && button.x < scene.plotWidth && button.y > scene.plotHeight - 40 && button.y < scene.plotHeight, 'bottom right of the plot');

  assert.equal(chart.press(100, 100), false, 'a click elsewhere is not the button');
  assert.equal(chart.getState().following, false);
  assert.equal(chart.press(button.x, button.y), true);
  assert.equal(chart.getState().following, true);
  assert.ok(!texts(chart.buildScene(800, 400)).includes(LATEST));

  // New candles while following: still no button. scrollToLive() is what the End key calls.
  chart.update('p', { time: T + 300 * 60, price: 100 });
  assert.ok(!texts(chart.buildScene(800, 400)).includes(LATEST));
  chart.panBy(400);
  chart.scrollToLive();
  assert.equal(chart.getState().following, true);
});

test('double click means X-ray everywhere: on 1m it does nothing, and never moves the view', async () => {
  const core = new ChartCore({ timeframe: '1m', barSpacing: 10, detailFrom: () => 0, loadDetail: async (_id, from) => [candle(0), { ...candle(0), time: from }] });
  core.setSeries('p');
  core.setHistory('p', Array.from({ length: 300 }, (_, i) => candle(i)));
  core.buildScene(800, 400);
  core.panBy(400);
  const before = core.getState().visibleRange;
  core.activate(300);
  assert.deepEqual(core.getState().visibleRange, before, 'the old "back to the newest candle" is gone');
  assert.equal(core.getState().following, false);
  assert.equal(core.getState().xray, null);

  core.setTimeframe('5m');
  core.setHistory('p', Array.from({ length: 300 }, (_, i) => candle(i, 300)));
  core.buildScene(800, 400);
  const range = core.getState().visibleRange;
  core.activate(300);
  assert.ok(core.getState().xray, 'above 1m the same gesture opens the candle');
  assert.deepEqual(core.getState().visibleRange, range);
  core.activate(300);
  assert.equal(core.getState().xray, null, 'and closes it');
});

test('first frame, before any data: axes, title and "Loading history"; gone once history is set', () => {
  const chart = createHeadlessChart({ timeframe: '1m' });
  chart.setSeries('p', { label: 'BTC/USD' });
  const empty = chart.buildScene(800, 400);
  assert.ok(texts(empty).includes('Loading history...'));
  assert.ok(texts(empty).includes('BTC/USD · 1m'));
  assert.ok(texts(empty).includes('UTC'), 'the time axis is there');
  assert.deepEqual(texts(empty).sort(), ['BTC/USD · 1m', 'Loading history...', 'UTC'], 'no price or time labels yet: there is nothing to label');
  const plot = [empty.plotWidth, empty.plotHeight];
  chart.setHistory('p', [candle(0), candle(1)]);
  const full = chart.buildScene(800, 400);
  assert.ok(!texts(full).includes('Loading history...'));
  assert.equal(full.plotHeight, plot[1], 'the plot does not change height when data arrives');
  // An empty answer is not "loading" either.
  const none = createHeadlessChart({ timeframe: '1m' });
  none.setSeries('p');
  none.setHistory('p', []);
  assert.ok(!texts(none.buildScene(800, 400)).includes('Loading history...'));
});
