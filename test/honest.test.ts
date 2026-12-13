// Honest data: gaps, revisions and the stale flag, all headless.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessChart, type Revision } from '../lib/index.ts';
import { gapText, revisionText } from '../lib/core/scene.ts';

const T = 1_797_120_000; // 2026-12-13 00:00 UTC
const candle = (i: number, close = 100, interval = 60) => ({ time: T + i * interval, open: 100, high: 101, low: 99, close });
const texts = (scene: { commands: Array<{ kind: string; text: string }>; count: number }) => scene.commands.slice(0, scene.count).filter((c) => c.kind === 'text').map((c) => c.text);

// A clock and timer the test moves by hand.
function clock(start = 1_000_000) {
  let now = start;
  let next = 0;
  const pending = new Map<number, { fn: () => void; due: number }>();
  return {
    timers: {
      now: () => now,
      set: (fn: () => void, ms: number) => { pending.set(++next, { fn, due: now + ms }); return next; },
      clear: (h: unknown) => { pending.delete(h as number); },
    },
    pending,
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        const due = [...pending].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
        if (!due) break;
        now = due[1].due;
        pending.delete(due[0]);
        due[1].fn();
      }
      now = end;
    },
  };
}

test('gaps: holes in history are found, counted and hatched; the readout names the hole', () => {
  const chart = createHeadlessChart({ barSpacing: 10 });
  chart.setSeries('p');
  // Minutes 0-2, then 3, 4 and 5 missing, 6-9, then 10 missing, 11.
  chart.setHistory('p', [0, 1, 2, 6, 7, 8, 9, 11].map((i) => candle(i)));
  const s = chart.getState();
  assert.equal(s.integrity.gaps, 4);
  assert.deepEqual(s.series.p.gaps.ranges, [{ from: T + 180, to: T + 300 }, { from: T + 600, to: T + 600 }]);

  const scene = chart.buildScene(800, 400);
  const hatches = scene.commands.slice(0, scene.count).filter((c) => c.kind === 'path');
  assert.equal(hatches.length, 2, 'one hatch per gap');
  assert.ok(hatches.every((h) => h.n >= 6));

  assert.equal(gapText(T + 180, T + 300, 60), 'No data, 3 min (00:03 to 00:05 UTC)');
  assert.equal(gapText(T + 600, T + 600, 60), 'No data, 1 min (00:10 UTC)');
  assert.equal(gapText(T + 3600, T + 3 * 3600, 3600), 'No data, 3 h (01:00 to 03:00 UTC)');
});

test('gaps: a gap wider than the screen is clipped to it, not skipped', () => {
  const core = createHeadlessChart({ barSpacing: 10 });
  core.setSeries('p');
  core.setHistory('p', [candle(0), candle(5000)]);
  const scene = core.buildScene(800, 400);
  const band = scene.commands.slice(0, scene.count).find((c) => c.kind === 'rect' && c.h === scene.plotHeight && c.w < scene.plotWidth && c.x === 0);
  assert.ok(band, 'band starts at the left edge of the plot');
  const hatch = scene.commands.slice(0, scene.count).find((c) => c.kind === 'path')!;
  assert.ok(hatch.n / 6 < 200, `hatch segments are bounded by the screen: ${hatch.n / 6}`);
  for (let i = 0; i < hatch.n; i += 2) {
    const x = hatch.points[i];
    if (x === x) assert.ok(x >= 0 && x <= scene.plotWidth);
  }
});

test('gap event: fires when a new candle skips intervals', () => {
  const chart = createHeadlessChart();
  chart.setSeries('p');
  chart.setHistory('p', [candle(0), candle(1)]);
  const seen: unknown[] = [];
  chart.on('gap', (g) => seen.push(g));
  chart.update('p', candle(2));
  chart.update('p', { time: T + 6 * 60 + 5, price: 100 });
  assert.deepEqual(seen, [{ id: 'p', from: T + 180, to: T + 300, count: 3 }]);
});

test('revision: a late tick that changes a closed candle is recorded; the live candle never is', () => {
  const c = clock();
  const chart = createHeadlessChart({ timers: c.timers });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => candle(i)));
  const seen: Revision[] = [];
  chart.on('revision', (e) => seen.push(e.revision));

  chart.update('p', { time: T + 3 * 60 + 10, price: 105 }); // the live candle: an ordinary update
  assert.equal(chart.getState().integrity.revisions, 0);

  c.advance(2500);
  assert.equal(chart.update('p', { time: T + 60 + 30, price: 103 }), 'merged'); // minute 1 closed long ago
  const s = chart.getState();
  assert.equal(s.integrity.revisions, 1);
  assert.equal(s.integrity.outOfOrder, 1);
  assert.deepEqual(seen, [{
    time: T + 60,
    before: { time: T + 60, open: 100, high: 101, low: 99, close: 100 },
    after: { time: T + 60, open: 100, high: 103, low: 99, close: 100 },
    at: 1_002_500,
    cause: 'late',
  }]);
  assert.deepEqual(s.integrity.lastRevision, seen[0]);
});

test('revision: a merge that leaves OHLC unchanged is not a revision', () => {
  const chart = createHeadlessChart();
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => candle(i)));
  // Inside the candle's high and low, and a closed candle from history keeps its close.
  assert.equal(chart.update('p', { time: T + 60 + 30, price: 100.5 }), 'merged');
  assert.equal(chart.getState().integrity.revisions, 0, 'nothing changed, nothing recorded');
  assert.equal(chart.update('p', candle(2)), 'duplicate');
  assert.equal(chart.getState().integrity.revisions, 0);
  assert.equal(chart.update('p', { time: T - 600, price: 100 }), 'inserted'); // fills an empty slot: not a revision
  assert.equal(chart.getState().integrity.revisions, 0);
});

test('revision: a refetch after a reconnect that changes closed candles is recorded as "refetch"', () => {
  const chart = createHeadlessChart();
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 3].map((i) => candle(i)));
  const causes: string[] = [];
  chart.on('revision', (e) => causes.push(`${(e.revision.time - T) / 60}:${e.revision.cause}`));
  // Minute 1 comes back different, minute 2 the same, minute 3 (the live one) different, 4 is new.
  chart.setHistory('p', [candle(1, 100.7), candle(2), candle(3, 100.9), candle(4)], { merge: true });
  assert.deepEqual(causes, ['1:refetch']);
});

test('revision: on a higher timeframe, a late 1min update that moves the closed candle is recorded', () => {
  const chart = createHeadlessChart({ timeframe: '5m' });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2].map((i) => candle(i, 100, 300)));
  chart.update('p', { time: T + 2 * 300 + 30, price: 100 });
  chart.update('p', { time: T + 300 + 90, price: 104 }); // inside the closed 00:05 candle
  const r = chart.getState().integrity.lastRevision!;
  assert.equal(r.time, T + 300);
  assert.equal(r.before.high, 101);
  assert.equal(r.after.high, 104);
});

test('revision: the scene draws a ghost of the old candle and the readout says what changed', () => {
  const c = clock(Date.UTC(2026, 11, 13, 14, 3, 12));
  const chart = createHeadlessChart({ timers: c.timers, barSpacing: 10 });
  chart.setSeries('p', { label: 'X' });
  chart.setHistory('p', [0, 1, 2, 3].map((i) => candle(i)));
  const before = chart.buildScene(800, 400).count;
  chart.update('p', { time: T + 60 + 30, price: 103 });
  const scene = chart.buildScene(800, 400);
  assert.equal(scene.count - before, 7, '6 dashed outline lines and a dot');
  const dashed = scene.commands.slice(0, scene.count).filter((k) => k.kind === 'line' && k.dash === 2 && k.color === '#e3b341');
  assert.equal(dashed.length, 6);

  const mark = { first: chart.getState().integrity.lastRevision!, last: chart.getState().integrity.lastRevision!, n: 1 };
  assert.equal(revisionText(mark as any, 2), 'Revised 14:03:12, high 101.00 -> 103.00 (late update)');
});

test('revision: the log keeps the last 500 and counts the rest', () => {
  const chart = createHeadlessChart();
  chart.setSeries('p');
  chart.setHistory('p', Array.from({ length: 1000 }, (_, i) => candle(i)));
  let events = 0;
  chart.on('revision', () => events++);
  for (let i = 0; i < 700; i++) chart.update('p', { time: T + i * 60 + 59, price: 102 + i / 1000 });
  const g = chart.getState().integrity;
  assert.equal(events, 700);
  assert.equal(g.revisions, 700);
  assert.equal(g.revisionsDropped, 200);
  // The marks the scene draws are bounded with the log.
  const scene = chart.buildScene(20000, 400);
  const dots = scene.commands.slice(0, scene.count).filter((k) => k.kind === 'rect' && k.w === 3 && k.h === 3);
  assert.equal(dots.length, 500);
});

test('honestData: false records and draws none of it', () => {
  const chart = createHeadlessChart({ honestData: false });
  chart.setSeries('p');
  chart.setHistory('p', [0, 1, 2, 6].map((i) => candle(i)));
  chart.update('p', { time: T + 60 + 30, price: 103 });
  assert.equal(chart.getState().integrity.revisions, 0);
  const scene = chart.buildScene(800, 400);
  assert.equal(scene.commands.slice(0, scene.count).filter((k) => k.kind === 'path').length, 0);
});

test('stale: no update for staleAfterMs flags the feed; the next update clears it', () => {
  const c = clock();
  const chart = createHeadlessChart({ timers: c.timers, staleAfterMs: 5000 });
  chart.setSeries('p');
  chart.setHistory('p', [candle(0)]);
  const seen: string[] = [];
  chart.on('stale', (e) => seen.push(`${e.stale}:${e.seconds}`));

  c.advance(60_000);
  assert.equal(chart.getState().integrity.stale, false, 'history alone starts no clock');

  chart.update('p', { time: T + 5, price: 100 });
  c.advance(4000);
  chart.update('p', { time: T + 9, price: 100 });
  assert.equal(c.pending.size, 1, 'one timer, however many updates');
  c.advance(4900);
  assert.equal(chart.getState().integrity.stale, false);
  c.advance(100);
  assert.equal(chart.getState().integrity.stale, true);
  c.advance(4000);
  assert.equal(chart.getState().integrity.staleSeconds, 9);
  assert.deepEqual(seen, ['true:5', 'true:6', 'true:7', 'true:8', 'true:9']);
  const line = chart.buildScene(800, 400);
  assert.ok(line.commands.slice(0, line.count).some((k) => k.kind === 'line' && k.dash === 6), 'last-price line is dashed');

  chart.update('p', { time: T + 20, price: 100 });
  assert.equal(chart.getState().integrity.stale, false);
  assert.equal(seen.at(-1), 'false:0');
});

test('stale: destroy() clears the timer', () => {
  const c = clock();
  const chart = createHeadlessChart({ timers: c.timers });
  chart.setSeries('p');
  chart.update('p', { time: T, price: 100 });
  assert.equal(c.pending.size, 1);
  chart.destroy();
  assert.equal(c.pending.size, 0);
  c.advance(60_000);
  assert.equal(c.pending.size, 0);
});

test('readout: hovering a gap says how long it is; hovering a revised candle says what changed', () => {
  const c = clock(Date.UTC(2026, 11, 13, 14, 3, 12));
  const chart = createHeadlessChart({ timers: c.timers, barSpacing: 10 });
  chart.setSeries('p', { label: 'X' });
  chart.setHistory('p', [0, 1, 2, 6, 7, 8].map((i) => candle(i)));
  chart.update('p', { time: T + 7 * 60 + 30, price: 103 });
  chart.buildScene(800, 400);
  const state = chart.getState();
  const xOf = (time: number) => (time + 30 - state.visibleRange!.from) / 60 * 10;
  chart.setCrosshair(xOf(T + 4 * 60), 100);
  assert.ok(texts(chart.buildScene(800, 400)).includes('No data, 3 min (00:03 to 00:05 UTC)'));
  chart.setCrosshair(xOf(T + 7 * 60), 100);
  assert.ok(texts(chart.buildScene(800, 400)).some((t: string) => t.startsWith('Revised 14:03:12, high 101.00 -> 103.00')));
});

test('stale: a 7 s quiet gap is a quiet market, not a stale feed (default 15 s)', () => {
  const c = clock();
  const chart = createHeadlessChart({ timers: c.timers });
  chart.setSeries('p');
  const seen: string[] = [];
  chart.on('stale', (e) => seen.push(`${e.stale}:${e.seconds}`));
  chart.update('p', { time: T, price: 100 });
  c.advance(7000);
  assert.equal(chart.getState().integrity.stale, false, '7 s without a tick');
  assert.deepEqual(seen, []);
  chart.update('p', { time: T + 7, price: 100.1 }); // the burst after the quiet gap
  c.advance(7000);
  c.advance(7000);
  assert.equal(chart.getState().integrity.stale, false, '14 s after the last tick');
  c.advance(1000);
  assert.equal(chart.getState().integrity.stale, true, '15 s after the last tick');
  assert.equal(seen[0], 'true:15');
  chart.destroy();
});

test('stale: heartbeats carry how long the upstream has been silent', () => {
  const c = clock();
  const chart = createHeadlessChart({ timers: c.timers });
  chart.setSeries('p');
  const seen: boolean[] = [];
  chart.on('stale', (e) => { if (seen.at(-1) !== e.stale) seen.push(e.stale); });
  const line = () => { const s = chart.buildScene(800, 400); return s.commands.slice(0, s.count).some((k) => k.kind === 'line' && k.color === '#6e7681' && k.dash > 0); };
  chart.setHistory('p', [0, 1, 2].map((i) => ({ time: T + i * 60, open: 100, high: 101, low: 99, close: 100 })));

  // The server is alive and the upstream ticked 7 s ago: not stale, however long that goes on.
  for (let i = 0; i < 20; i++) { chart.heartbeat(7000); c.advance(2000); }
  assert.equal(chart.getState().integrity.stale, false);

  // Heartbeats keep coming but the upstream's last tick gets older: stale at 15 s, with no update() at all.
  for (const silent of [9000, 11000, 13000]) { chart.heartbeat(silent); c.advance(2000); }
  assert.equal(chart.getState().integrity.stale, true);
  assert.equal(chart.getState().integrity.staleSeconds, 15);
  assert.equal(line(), true, 'the last-price line is dashed and grey');

  // A heartbeat that still reports an old tick does not clear it; one that reports a recent tick does.
  chart.heartbeat(17000);
  assert.equal(chart.getState().integrity.stale, true);
  chart.heartbeat(500);
  assert.equal(chart.getState().integrity.stale, false);
  assert.equal(line(), false);
  assert.deepEqual(seen, [true, false]);

  // Heartbeats stop (the server is gone): the last known tick ages on the chart's own clock.
  c.advance(14000);
  assert.equal(chart.getState().integrity.stale, false);
  c.advance(1000);
  assert.equal(chart.getState().integrity.stale, true);
  chart.destroy();
  chart.heartbeat(0); // after destroy: nothing
  assert.equal(c.pending.size, 0);
});
