// The feed adapter against a fake WebSocket and a mocked clock: heartbeats,
// STALE vs RECONNECTING, and history loading in parallel with the socket.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessChart, type Candle } from '../lib/index.ts';
import { connectFeed } from '../lib/feed/index.ts';

const T = 1_797_120_000;
const candle = (i: number, close = 100): Candle => ({ time: T + i * 60, open: 100, high: 101, low: 99, close });

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.all.push(this); }
  send(s: string): void { this.sent.push(s); }
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = 1; this.onopen?.(); }
  say(message: object): void { this.onmessage?.({ data: JSON.stringify(message) }); }
}

function setup(history: (tf: string, since?: number) => Promise<Candle[]>) {
  FakeSocket.all = [];
  (globalThis as any).WebSocket = FakeSocket;
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const chart = createHeadlessChart({ timeframe: '1m', timers: { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as any) } });
  chart.setSeries('p');
  const statuses: string[] = [];
  const feed = connectFeed(chart, {
    url: 'ws://test', seriesId: 'p', history,
    heartbeat: (m: any) => (m.type === 'status' ? m.silent_ms : undefined),
    parse: (m: any) => (m.type === 'u' ? m.candles : null),
    onOpen: (send) => send({ type: 'sub' }),
    onStatus: (s) => statuses.push(s),
  });
  return { chart, feed, statuses, socket: () => FakeSocket.all.at(-1)!, done: () => { chart.destroy(); mock.timers.reset(); } };
}
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('feed: a 7 s quiet upstream is not STALE and not RECONNECTING while heartbeats arrive', async () => {
  const f = setup(async () => [candle(0), candle(1)]);
  f.socket().open();
  await settle();
  f.socket().say({ type: 'u', candles: [candle(2)] });
  // The server heartbeats every 2 s; its upstream ticked once and then went quiet for 7 s.
  for (let silent = 2000; silent <= 7000; silent += 2000) {
    mock.timers.tick(2000);
    f.socket().say({ type: 'status', silent_ms: silent });
  }
  mock.timers.tick(1000);
  assert.equal(f.chart.getState().integrity.stale, false, '7 s of upstream silence');
  assert.deepEqual(f.statuses, ['connecting', 'open']);
  assert.equal(FakeSocket.all.length, 1, 'no reconnect');

  // The upstream stays silent: STALE at 15 s, and still not RECONNECTING, because the server is answering.
  for (let silent = 9000; silent <= 15000; silent += 2000) {
    f.socket().say({ type: 'status', silent_ms: silent });
    mock.timers.tick(2000);
  }
  assert.equal(f.chart.getState().integrity.stale, true);
  assert.deepEqual(f.statuses, ['connecting', 'open']);
  // A tick arrives upstream: the next heartbeat clears it even before a candle does.
  f.socket().say({ type: 'status', silent_ms: 100 });
  assert.equal(f.chart.getState().integrity.stale, false);
  f.done();
});

test('feed: nothing from the server for 6 s is RECONNECTING, not STALE', async () => {
  const f = setup(async () => [candle(0), candle(1)]);
  f.socket().open();
  await settle();
  f.socket().say({ type: 'status', silent_ms: 300 });
  mock.timers.tick(5000);
  assert.deepEqual(f.statuses, ['connecting', 'open'], '5 s: still waiting');
  mock.timers.tick(1000);
  assert.equal(f.statuses.at(-1), 'reconnecting', '6 s without a heartbeat');
  assert.equal(f.chart.getState().integrity.stale, false, 'the upstream is not known to be silent');
  assert.equal(FakeSocket.all[0].readyState, 3, 'the dead socket was closed');
  mock.timers.tick(1000); // backoff 0.5 s plus jitter
  assert.equal(FakeSocket.all.length, 2, 'a new socket');
  f.socket().open();
  await settle();
  assert.equal(f.statuses.at(-1), 'open');
  f.feed.close();
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 2, 'close() stops the watchdog and the retry');
  f.done();
});

test('feed: history and socket start together; updates wait for the history', async () => {
  let deliver!: (c: Candle[]) => void;
  let asked = 0;
  const f = setup(() => { asked++; return new Promise((r) => { deliver = r; }); });
  assert.equal(asked, 1, 'history is requested before the socket has opened');
  assert.equal(FakeSocket.all.length, 1, 'and the socket is opened without waiting for it');
  f.socket().open();
  assert.deepEqual(f.socket().sent, ['{"type":"sub"}'], 'subscribed at once');
  f.socket().say({ type: 'u', candles: [candle(2, 105)] });
  f.socket().say({ type: 'u', candles: [candle(2, 106), candle(3, 107)] });
  assert.equal(f.chart.getState().series.p.candles, 0, 'held: nothing on the chart before the history');
  deliver([candle(0), candle(1), candle(2, 101)]);
  await settle();
  const s = f.chart.getState().series.p;
  assert.equal(s.candles, 4);
  assert.equal(s.last!.close, 107, 'held updates applied after the history, in order');
  f.socket().say({ type: 'u', candles: [candle(4, 108)] });
  assert.equal(f.chart.getState().series.p.candles, 5, 'then updates go straight through');
  f.done();
});

test('feed: a timeframe visited in the last 2 minutes is shown at once, then refreshed from its last complete candle', async () => {
  const calls: string[] = [];
  let refresh = () => {};
  const hourly = (n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ time: T + i * 3600, open: 100, high: 101, low: 99, close: 100 + i }));
  const f = setup(async (tf, since) => {
    calls.push(`${tf}${since === undefined ? '' : ` since ${since - T}`}`);
    if (tf === '1m') return since === undefined ? [candle(0), candle(1)] : [];
    if (since === undefined) return hourly(5);
    return new Promise<Candle[]>((r) => { refresh = () => r(hourly(6).filter((c) => c.time >= since)); });
  });
  f.socket().open();
  await settle();
  f.chart.setTimeframe('1h');
  await settle();
  assert.deepEqual(calls, ['1m', '1h'], 'first visit: one request per timeframe');
  f.chart.setTimeframe('1m');
  await settle();
  mock.timers.tick(60_000); // a minute later, inside the 2 minutes
  f.socket().say({ type: 'status', silent_ms: 0 });
  calls.length = 0;
  f.chart.setTimeframe('1h');
  await settle();
  assert.equal(f.chart.getState().series.p.candles, 4, 'the kept history is on the chart before any answer, without its forming candle');
  refresh();
  await settle();
  assert.deepEqual(calls.slice(0, 1), [`1h since ${3 * 3600}`], 'then only what changed is fetched, from the last complete candle');
  assert.equal(f.chart.getState().series.p.candles, 6, 'merged: the forming candle and a new one');
  assert.equal(f.chart.getState().integrity.revisions, 0, 'a refresh is not a revision');

  // After 2 minutes the kept copy is gone: a full request again.
  f.chart.setTimeframe('1m');
  await settle();
  mock.timers.tick(121_000);
  calls.length = 0;
  f.chart.setTimeframe('1h');
  await settle();
  assert.deepEqual(calls, ['1h']);
  f.done();
});

test('feed: prefetch() starts the request early and the switch uses that answer; nothing else is fetched', async () => {
  const calls: string[] = [];
  let deliver!: (c: Candle[]) => void;
  const f = setup((tf, since) => {
    calls.push(`${tf}${since === undefined ? '' : ' since'}`);
    if (tf === '1m') return Promise.resolve([candle(0), candle(1)]);
    return new Promise((r) => { deliver = r; });
  });
  f.socket().open();
  await settle();
  f.feed.prefetch('1h'); // the pointer is on the 1h button
  f.feed.prefetch('1h');
  f.feed.prefetch('1m'); // the shown timeframe: nothing to do
  assert.deepEqual(calls, ['1m', '1h'], 'one request, for the one timeframe pointed at');
  mock.timers.tick(250);
  f.chart.setTimeframe('1h'); // the click
  deliver([{ time: T, open: 1, high: 2, low: 1, close: 2 }, { time: T + 3600, open: 2, high: 3, low: 2, close: 3 }]);
  await settle();
  assert.deepEqual(calls, ['1m', '1h'], 'the click did not ask again');
  assert.equal(f.chart.getState().series.p.last!.close, 3);
  f.done();
});
