// Candle X-ray, headless: ranges, the high/low order, missing minutes, the view, cleanup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessChart, type Candle } from '../lib/index.ts';
import { Columns } from '../lib/core/columns.ts';
import { fade, xrayText } from '../lib/core/scene.ts';
import { DEFAULT_THEME } from '../lib/core/types.ts';
import { detailRange, unwarpX, warpX, xrayStats, xrayWarp } from '../lib/core/xray.ts';

const T = 1_797_120_000; // 2026-12-13 00:00 UTC
const HOUR = 3600;
const hour = (i: number, o = 100, h = 102, l = 99, c = 101): Candle => ({ time: T + i * HOUR, open: o, high: h, low: l, close: c });
const minute = (time: number, h = 100.5, l = 99.5): Candle => ({ time, open: 100, high: h, low: l, close: 100 });
const texts = (scene: { commands: Array<{ kind: string; text: string }>; count: number }) => scene.commands.slice(0, scene.count).filter((c) => c.kind === 'text').map((c) => c.text);
// Every minute is "kept" unless a test says otherwise, so the tests do not depend on today's date.
const KEPT = { detailFrom: () => 0 };
const tick = () => new Promise((r) => setImmediate(r));

function columns(candles: Candle[]): Columns {
  const k = new Columns();
  for (const c of candles) k.upsert(c.time, c.open, c.high, c.low, c.close);
  return k;
}

test('a slot maps to its 1-minute range, exactly at the bucket edges', () => {
  assert.deepEqual(detailRange(T + 14 * HOUR, HOUR), { from: T + 14 * HOUR, to: T + 15 * HOUR });
  assert.deepEqual(detailRange(T + 15 * HOUR - 1, HOUR), { from: T + 14 * HOUR, to: T + 15 * HOUR }, 'last second of the hour');
  assert.deepEqual(detailRange(T + 15 * HOUR, HOUR), { from: T + 15 * HOUR, to: T + 16 * HOUR }, 'first second of the next');
  assert.deepEqual(detailRange(T + 86400 + 5, 86400), { from: T + 86400, to: T + 2 * 86400 });
  assert.deepEqual(detailRange(T + 7 * 300 + 299, 300), { from: T + 7 * 300, to: T + 8 * 300 });

  const asked: number[][] = [];
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: async (_id, from, to) => { asked.push([from, to]); return []; } });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => hour(i)));
  assert.equal(chart.setXray(T + 2 * HOUR - 1), true); // any time inside the candle opens that candle
  assert.deepEqual(asked, [[T + HOUR, T + 2 * HOUR]]);
  assert.equal(chart.getState().xray!.time, T + HOUR);
});

test('only minutes inside [from, to) are used, whatever the host returns', async () => {
  const from = T + HOUR;
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: async () => [minute(from - 60, 500), minute(from), minute(from + 59 * 60), minute(from + HOUR, 500)] });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => hour(i)));
  chart.setXray(from);
  await tick();
  const x = chart.getState().xray!;
  assert.equal(x.status, 'ready');
  assert.equal(x.minutes, 2);
  assert.equal(x.high, 100.5);
});

test('high and low: which came first; ties go to the first occurrence', () => {
  const from = T + 14 * HOUR;
  const k = columns([
    minute(from + 12 * 60, 100.5, 98), // the low, first time
    minute(from + 20 * 60, 100.5, 98), // the same low again: not the first
    minute(from + 47 * 60, 103, 99.5), // the high, first time
    minute(from + 50 * 60, 103, 99.5), // the same high again
  ]);
  const st = xrayStats(k, from, 60);
  assert.deepEqual([st.high, st.highTime, st.low, st.lowTime, st.first], [103, from + 47 * 60, 98, from + 12 * 60, 'low']);
  assert.equal(xrayText({ status: 'ready', time: from, slots: 60 }, st, 2), '14:00 to 15:00: the low (98.00) came at 14:12, the high (103.00) at 14:47, so the low came first. 4 of 60 minutes.');

  const st2 = xrayStats(columns([minute(from, 103, 99.5), minute(from + 60, 100.5, 98)]), from, 60);
  assert.equal(st2.first, 'high');
  const st3 = xrayStats(columns([minute(from + 60, 103, 98), minute(from + 120, 103, 98)]), from, 60);
  assert.equal(st3.first, 'same');
  assert.equal(st3.highTime, from + 60);
  assert.equal(xrayText({ status: 'ready', time: from, slots: 60 }, st2, 2), '14:00 to 15:00: the high (103.00) came at 14:00, the low (98.00) at 14:01, so the high came first. 2 of 60 minutes.');
  assert.equal(xrayText({ status: 'ready', time: from, slots: 60 }, st3, 2), '14:00 to 15:00: the high (103.00) and the low (98.00) both came at 14:01. 2 of 60 minutes.');
  assert.ok(xrayText({ status: 'ready', time: 1797120000, slots: 1440 }, st2, 2).startsWith('13 Dec: the high'), 'a daily candle is named by its day');
  assert.equal(xrayStats(columns([]), from, 60).first, null);
});

test('missing minutes are counted and hatched', async () => {
  const from = T + HOUR;
  const detail = Array.from({ length: 60 }, (_, m) => minute(from + m * 60)).filter((_, m) => m !== 7 && m !== 8 && m !== 30);
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', barSpacing: 10, loadDetail: async () => detail });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => hour(i)));
  const plain = chart.buildScene(800, 400);
  const pathsBefore = plain.commands.slice(0, plain.count).filter((c) => c.kind === 'path').length;
  chart.setXray(from);
  assert.equal(chart.getState().xray!.status, 'loading');
  assert.ok(texts(chart.buildScene(800, 400)).includes('Loading 1-minute detail...'));
  await tick();
  const x = chart.getState().xray!;
  assert.deepEqual([x.minutes, x.expected], [57, 60]);
  const scene = chart.buildScene(800, 400);
  const paths = scene.commands.slice(0, scene.count).filter((c) => c.kind === 'path').length;
  assert.equal(paths - pathsBefore, 2, 'one hatch per run of missing minutes');
  assert.ok(texts(scene).some((t) => t.endsWith('57 of 60 minutes.')));
});

test('the opened slot takes 40% of the plot; the plot edges and the cursor candle stay put', async () => {
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', barSpacing: 10, loadDetail: async () => [] });
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 200 }, (_, i) => hour(i)));
  const scene = chart.buildScene(800, 400);
  const w = scene.plotWidth;
  const s = chart.getState();
  const view = { interval: HOUR, right: s.visibleRange!.to / HOUR, spacing: s.barSpacing };
  for (const time of [T + 150 * HOUR, T + 196 * HOUR, s.visibleRange!.from + HOUR]) {
    const wp = xrayWarp(view, w, time)!;
    assert.equal(Math.round(wp.B - wp.A), Math.round(w * 0.4));
    assert.ok(Math.abs(warpX(wp, 0)) < 1e-9 && Math.abs(warpX(wp, w) - w) < 1e-9, 'edges fixed');
    assert.ok(wp.A <= wp.a + 1e-9 && wp.B >= wp.b - 1e-9, 'the slot still covers where the candle was, so the cursor is still on it');
    for (const x of [0, 100, wp.a, (wp.a + wp.b) / 2, wp.b, 500, w]) assert.ok(Math.abs(unwarpX(wp, warpX(wp, x)) - x) < 1e-6);
  }
});

test('setXray(null) restores exactly the view from before', async () => {
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', barSpacing: 10, loadDetail: async (_id, from) => [minute(from)] });
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 200 }, (_, i) => hour(i)));
  chart.buildScene(800, 400);
  chart.panBy(137);
  chart.zoomBy(1.3, 300);
  const snap = (c: typeof chart) => {
    const scene = c.buildScene(800, 400); // first: the visible range is measured on the plot as last drawn
    const { visibleRange, barSpacing, following, timeframe, interval } = c.getState();
    // The command buffer is reused, so only the fields each kind of command uses are compared.
    const used = (c: any) => c.kind === 'rect' ? [c.kind, c.color, c.x, c.y, c.w, c.h]
      : c.kind === 'line' ? [c.kind, c.color, c.x, c.y, c.x2, c.y2, c.dash]
      : c.kind === 'text' ? [c.kind, c.color, c.x, c.y, c.text, c.align, c.size, c.bold]
      : [c.kind, c.color, c.width, Array.from(c.points.slice(0, c.n))];
    return JSON.stringify({ visibleRange, barSpacing, following, timeframe, interval, commands: scene.commands.slice(0, scene.count).map(used) });
  };
  const before = snap(chart);
  const events: unknown[] = [];
  chart.on('xray', (x) => events.push(x?.status ?? null));
  assert.equal(chart.setXray(T + 150 * HOUR), true);
  await tick();
  assert.notEqual(snap(chart), before, 'opened: the drawing changed');
  // The right edge and the bar spacing hold. The left edge may move by the few
  // pixels the price axis gains or loses when its labels change with the fitted scale.
  const open = JSON.parse(snap(chart));
  assert.equal(open.visibleRange.to, JSON.parse(before).visibleRange.to, 'but not the right edge');
  assert.equal(open.barSpacing, JSON.parse(before).barSpacing, 'nor the bar spacing');
  chart.setXray(null);
  assert.equal(chart.getState().xray, null);
  assert.equal(snap(chart), before);
  assert.deepEqual(events, ['loading', 'ready', null]);
});

test('nothing to open: the 1m timeframe, an empty slot, no series, no loadDetail', () => {
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1m' });
  assert.equal(chart.setXray(T), false);
  chart.setSeries('p');
  chart.setHistory('p', [0, 1].map((i) => minute(T + i * 60)));
  assert.equal(chart.setXray(T), false);
  chart.setTimeframe('1h');
  chart.setHistory('p', [hour(0), hour(2)]);
  assert.equal(chart.setXray(T + HOUR), false, 'a gap has no candle to open');
  assert.equal(chart.setXray(T), true);
  chart.setTimeframe('4h');
  assert.equal(chart.getState().xray, null, 'changing timeframe closes it');
});

test('a candle older than the 1-minute detail kept is not opened: false, and the readout says why', () => {
  // The clock says T + 100 h; detail is kept for 2 days (the default), so from T + 52 h.
  let asked = 0;
  const chart = createHeadlessChart({ timeframe: '1h', barSpacing: 10, timers: { now: () => (T + 100 * HOUR) * 1000, set: () => 0, clear: () => {} }, loadDetail: async (_id, from) => { asked++; return [minute(from)]; } });
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 100 }, (_, i) => hour(i)));
  const plain = chart.buildScene(800, 400);
  const rects = (sc: typeof plain) => sc.commands.slice(0, sc.count).filter((c) => c.kind === 'rect').length;
  const paths = (sc: typeof plain) => sc.commands.slice(0, sc.count).filter((c) => c.kind === 'path').length;
  const [rectsBefore, pathsBefore] = [rects(plain), paths(plain)];
  const events: unknown[] = [];
  chart.on('xray', (x) => events.push(x));

  assert.equal(chart.setXray(T + 51 * HOUR), false, 'begins before the oldest kept minute');
  assert.equal(chart.getState().xray, null);
  assert.equal(asked, 0, 'the host is not asked');
  assert.deepEqual(events, []);
  const scene = chart.buildScene(800, 400);
  assert.ok(texts(scene).includes('1-minute detail is kept for 2 days'));
  assert.equal(rects(scene), rectsBefore, 'nothing widened');
  assert.equal(paths(scene), pathsBefore, 'nothing hatched: hatch means missing data, and this is not');

  chart.panBy(10);
  assert.ok(!texts(chart.buildScene(800, 400)).includes('1-minute detail is kept for 2 days'), 'the note goes when the view moves');
  assert.equal(chart.setXray(T + 52 * HOUR), true, 'the oldest fully kept candle opens');
  assert.equal(asked, 1);

  // The host can say exactly what it keeps, and in its own words.
  const own = createHeadlessChart({ timeframe: '1h', detailFrom: () => T + 2 * HOUR, detailUnavailableText: 'Minutes are kept for a week', loadDetail: async () => [] });
  own.setSeries('p');
  own.setHistory('p', [0, 1, 2, 3].map((i) => hour(i)));
  assert.equal(own.setXray(T + HOUR), false);
  assert.ok(texts(own.buildScene(800, 400)).includes('Minutes are kept for a week'));
  // Opening an old candle while another is open closes that one: the readout has one subject.
  assert.equal(own.setXray(T + 3 * HOUR), true);
  assert.equal(own.setXray(T + HOUR), false);
  assert.equal(own.getState().xray, null);
});

test('an empty or failed answer closes the candle again and says why; nothing stays hatched', async () => {
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: async () => [] });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  const events: unknown[] = [];
  chart.on('xray', (x) => events.push(x?.status ?? null));
  assert.equal(chart.setXray(T), true);
  const loading = chart.buildScene(800, 400);
  assert.equal(loading.commands.slice(0, loading.count).filter((c) => c.kind === 'path').length, 0, 'no hatch while loading: nothing is known to be missing');
  await tick();
  assert.equal(chart.getState().xray, null);
  assert.deepEqual(events, ['loading', null]);
  assert.ok(texts(chart.buildScene(800, 400)).includes('1-minute detail is kept for 2 days'));

  const failing = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: () => Promise.reject(new Error('offline')) });
  failing.setSeries('p');
  failing.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  failing.setXray(T);
  await tick();
  assert.equal(failing.getState().xray, null);
  assert.ok(texts(failing.buildScene(800, 400)).includes('1-minute detail could not be loaded'));

  const throwing = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: () => { throw new Error('bug in the host'); } });
  throwing.setSeries('p');
  throwing.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  assert.equal(throwing.setXray(T), true);
  await tick();
  assert.equal(throwing.getState().xray, null);

  // A failed load on the live candle still shows the minutes the chart built itself.
  const live = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: () => Promise.reject(new Error('offline')) });
  live.setSeries('p');
  live.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  live.update('p', { time: T + 2 * HOUR + 30, price: 100 });
  live.setXray(T + 2 * HOUR);
  await tick();
  assert.deepEqual([live.getState().xray!.status, live.getState().xray!.minutes], ['ready', 1]);
});

test('the live candle: new 1-minute updates appear inside the X-ray as they arrive', async () => {
  const from = T + 3 * HOUR;
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: async () => [minute(from), minute(from + 60)] });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => hour(i, 100, 100.5, 99.5, 100)));
  chart.update('p', { time: from + 125, price: 100.2 }); // minute 2, before opening: the chart already holds it
  chart.setXray(from);
  await tick();
  assert.deepEqual([chart.getState().xray!.minutes, chart.getState().xray!.expected], [3, 3]);

  chart.update('p', { time: from + 4 * 60 + 10, price: 104 }); // minute 4 arrives; minute 3 never did
  const x = chart.getState().xray!;
  assert.deepEqual([x.minutes, x.expected], [4, 5]);
  assert.deepEqual([x.high, x.highTime], [104, from + 4 * 60]);
  chart.update('p', { time: from + 4 * 60 + 40, price: 98 });
  assert.equal(chart.getState().xray!.first, 'same');
  assert.equal(chart.getState().xray!.low, 98);
});

test('destroy() while loadDetail is pending: no throw, the late result is ignored', async () => {
  let resolve!: (c: Candle[]) => void;
  let reject!: (e: Error) => void;
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: () => new Promise<Candle[]>((ok) => { resolve = ok; }) });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  let events = 0;
  chart.on('xray', () => events++);
  chart.setXray(T);
  assert.equal(events, 1);
  chart.destroy();
  resolve([minute(T)]);
  await tick();
  assert.equal(events, 1, 'no event after destroy');
  assert.equal(chart.getState().xray, null);
  assert.equal(chart.setXray(T), false);

  const other = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: () => new Promise<Candle[]>((_ok, no) => { reject = no; }) });
  other.setSeries('p');
  other.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  other.setXray(T);
  other.destroy();
  reject(new Error('socket closed'));
  await tick(); // an unhandled rejection would fail the test run
});

test('a result for a candle that was closed, or replaced by another, is dropped', async () => {
  const resolvers: Array<(c: Candle[]) => void> = [];
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', loadDetail: () => new Promise<Candle[]>((ok) => resolvers.push(ok)) });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2].map((i) => hour(i)));
  chart.setXray(T);
  chart.setXray(T + HOUR); // opened another before the first answered
  resolvers[0]([minute(T, 500)]);
  await tick();
  assert.equal(chart.getState().xray!.status, 'loading');
  resolvers[1]([minute(T + HOUR)]);
  await tick();
  const x = chart.getState().xray!;
  assert.deepEqual([x.time, x.status, x.minutes, x.high], [T + HOUR, 'ready', 1, 100.5]);
});

test('crosshair inside the opened candle reads out the minute under it', async () => {
  const from = T + 150 * HOUR;
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', barSpacing: 10, loadDetail: async () => Array.from({ length: 60 }, (_, m) => ({ time: from + m * 60, open: 100, high: 100 + m / 100, low: 99.5, close: 100.1 })) });
  chart.setSeries('p', { label: 'X' });
  chart.setHistory('p', Array.from({ length: 200 }, (_, i) => hour(i)));
  chart.setXray(from);
  await tick();
  const scene = chart.buildScene(800, 400);
  const s = chart.getState();
  const wp = xrayWarp({ interval: HOUR, right: s.visibleRange!.to / HOUR, spacing: s.barSpacing }, scene.plotWidth, from)!;
  chart.setCrosshair(wp.A + ((47 + 0.5) * (wp.B - wp.A)) / 60, 100);
  assert.equal(chart.getState().crosshair!.time, from, 'still the opened candle');
  const out = texts(chart.buildScene(800, 400));
  assert.ok(out.some((t) => t.startsWith('06:47  O 100.00  H 100.47')), out.join(' | '));
});

test('while a candle is open the price scale fits it (10% margin); closing restores the range', async () => {
  // 40 hours spanning 100 to 4000; the opened hour spans 10.
  const candles = Array.from({ length: 40 }, (_, i) => ({ time: T + i * HOUR, open: 100 + i * 100, high: 110 + i * 100, low: 100 + i * 100, close: 105 + i * 100 }));
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', barSpacing: 10, loadDetail: async (_id, from) => Array.from({ length: 60 }, (_, m) => ({ time: from + m * 60, open: 2000 + m / 10, high: 2001 + m / 10, low: 2000 + m / 10, close: 2000.5 + m / 10 })) });
  chart.setSeries('p');
  chart.setHistory('p', candles);
  const normal = { ...chart.buildScene(800, 400).range };
  assert.ok(normal.max - normal.min > 3000, 'the screen spans thousands');

  chart.setXray(T + 19 * HOUR); // low 2000, high 2010
  const loading = { ...chart.buildScene(800, 400).range };
  assert.ok(Math.abs(loading.min - 1999) < 1e-9 && loading.max > 2011 - 1e-9 && loading.max < 2014, 'fitted to the parent at once: 10% of its span below, at least 10% above');
  await tick();
  const scene = chart.buildScene(800, 400);
  assert.deepEqual({ ...scene.range }, loading);
  // The minutes now use the plot's height: the first minute's low and the last one's high are far apart.
  const bodies = scene.commands.slice(0, scene.count).filter((c) => c.kind === 'rect' && c.w === 1 && c.y >= 0 && c.y + c.h <= scene.plotHeight);
  const ys = bodies.map((c) => c.y);
  assert.ok(Math.max(...ys) - Math.min(...ys) > scene.plotHeight * 0.4, 'the detail spans a large part of the plot height');
  // One scale: the frame lines sit on the parent's high and low.
  const frame = scene.commands.slice(0, scene.count).filter((c) => c.kind === 'line' && c.dash === 2).map((c) => c.y).sort((a, b) => a - b);
  const y = (price: number) => Math.round(((scene.range.max - price) / (scene.range.max - scene.range.min)) * scene.plotHeight);
  assert.deepEqual(frame, [y(2010), y(2000)]);
  assert.equal(frame[0], 84, 'the high sits below the legend and the readout');

  chart.setXray(null);
  assert.deepEqual({ ...chart.buildScene(800, 400).range }, normal, 'the normal auto-range is back');
});

test('the readout does not say "Loading..." once every expected minute is there', () => {
  const st = { high: 2, highTime: T, low: 1, lowTime: T + 60, first: 'high' as const, minutes: 60, expected: 60 };
  const at = { time: T, slots: 60 };
  assert.ok(!xrayText({ status: 'loading', ...at }, st, 2).includes('Loading'), '60/60 while the answer is on its way');
  assert.ok(xrayText({ status: 'loading', ...at }, { ...st, minutes: 12 }, 2).endsWith('12 of 60 minutes. Loading...'));
  assert.ok(!xrayText({ status: 'ready', ...at }, { ...st, minutes: 12 }, 2).includes('Loading'));
});

test('while a candle is open its neighbours are faded; closing brings their colours back', async () => {
  const { up, down, background } = DEFAULT_THEME;
  const candles = Array.from({ length: 40 }, (_, i) => (i % 2 ? hour(i, 101, 102, 99, 100) : hour(i)));
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', barSpacing: 10, loadDetail: async (_id, from) => Array.from({ length: 60 }, (_, m) => minute(from + m * 60)) });
  chart.setSeries('p');
  chart.setHistory('p', candles);
  // Rect colours in the plot, without the last-price label on the axis.
  const colours = () => { const s = chart.buildScene(800, 400); return s.commands.slice(0, s.count).filter((c) => c.kind === 'rect' && c.x + c.w <= s.plotWidth).map((c) => c.color); };
  const count = (list: string[], colour: string) => list.filter((c) => c === colour).length;

  const before = colours();
  assert.ok(count(before, up) > 10 && count(before, down) > 10);
  assert.equal(count(before, fade(up, background)) + count(before, fade(down, background)), 0);

  chart.setXray(T + 19 * HOUR);
  await tick();
  const open = colours();
  // Every neighbour is faded: two rects each (wick and body), for every candle but the opened one.
  assert.equal(count(open, fade(up, background)) + count(open, fade(down, background)), count(before, up) + count(before, down) - 2);
  // Full strength is left for the opened candle's minutes only: 60 of them, each a wick and a body.
  assert.equal(count(open, up) + count(open, down), 120);
  const scene = chart.buildScene(800, 400);
  const lines = scene.commands.slice(0, scene.count).filter((c) => c.kind === 'line' && c.color === DEFAULT_THEME.xray);
  assert.ok(lines.length >= 4, 'the frame and the H and L lines keep the X-ray colour');

  chart.setXray(null);
  assert.deepEqual(colours(), before, 'closed: exactly the colours from before');
});

test('fade: 28% of the colour, the rest background; other colour formats still draw', () => {
  assert.equal(fade('#ffffff', '#000000'), '#474747');
  assert.equal(fade('#86b8ae', '#0b0e14'), '#2d3e3f');
  assert.equal(fade('#fff', '#000'), '#474747', 'short hex');
  assert.equal(fade('rgb(255, 255, 255)', 'rgb(0 0 0)'), '#474747', 'rgb(), commas or spaces');
  assert.equal(fade('#ffffff80', '#000000'), '#47474780', 'a see-through colour keeps its alpha');
  assert.equal(fade('rgba(255, 255, 255, 0.5)', '#000000'), '#47474780');
  assert.equal(fade('#ffffff', 'black'), '#ffffff47', 'a background it cannot read: the colour made more transparent');
  assert.equal(fade('teal', '#000000'), 'teal', 'a colour it cannot read is left as it is, so the candle still draws');
  assert.equal(fade('hsl(170 30% 60%)', '#000000'), 'hsl(170 30% 60%)');

  // And through the public API: a theme in rgb() and a series colour by name.
  const chart = createHeadlessChart({ ...KEPT, timeframe: '1h', theme: { up: 'rgb(134, 184, 174)', down: 'crimson' }, loadDetail: async () => [] });
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 10 }, (_, i) => (i % 2 ? hour(i, 101, 102, 99, 100) : hour(i))));
  chart.resize(800, 400);
  assert.ok(chart.setXray(T + 4 * HOUR));
  const s = chart.buildScene(800, 400);
  const seen = new Set(s.commands.slice(0, s.count).filter((c) => c.kind === 'rect').map((c) => c.color));
  assert.ok(seen.has('#2d3e3f'), 'rgb() up colour is faded');
  assert.ok(seen.has('crimson'), 'a named down colour is drawn as given');
});
