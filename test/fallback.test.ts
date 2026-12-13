// Live -> replay fallback: 5 minutes without a live tick, and back on the first live tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { FallbackFeed, type Stoppable } from '../src/feed/fallback.ts';
import { ReplayFeed } from '../src/feed/replay.ts';
import type { Feed } from '../src/types.ts';

class Fake extends EventEmitter implements Stoppable {
  state = 'connecting';
  started = 0;
  stopped = 0;
  start(): void { this.started++; }
  stop(): void { this.stopped++; }
  tick(price: number): void { this.emit('tick', { symbol: 'BTC/USD', price, ts: 0, rt: 0 }); }
}

function setup() {
  let now = 0;
  const live = new Fake();
  const replays: Fake[] = [];
  const feed = new FallbackFeed({ live: live as Feed, makeReplay: () => { replays.push(new Fake()); return replays.at(-1)!; }, afterMs: 300_000, now: () => now, checkMs: 1 << 30 });
  const seen: string[] = [];
  feed.on('tick', (t) => seen.push(`tick ${t.price}`));
  feed.on('switch', (to) => seen.push(`switch ${to}`));
  feed.start();
  return { live, replays, feed, seen, advance: (ms: number) => { now += ms; feed.check(); } };
}

test('a live feed that keeps ticking never falls back', () => {
  const { live, replays, feed, seen, advance } = setup();
  for (let i = 0; i < 10; i++) { advance(299_000); live.tick(i); }
  assert.equal(feed.mode, 'live');
  assert.equal(replays.length, 0);
  assert.equal(seen.length, 10);
  feed.stop();
});

test('rejected from boot: replay after 5 minutes, labelled replay, live kept running', async () => {
  const { live, replays, feed, seen, advance } = setup();
  live.emit('status', { state: 'down', detail: 'TWELVE_DATA_API_KEY is not set' });
  advance(299_999);
  assert.equal(feed.mode, 'live');
  advance(1);
  assert.equal(feed.mode, 'replay');
  assert.equal(feed.state, 'replay');
  await new Promise((r) => setImmediate(r));
  assert.equal(replays[0].started, 1);
  assert.equal(live.started, 1, 'the live feed is not restarted or stopped: it retries by itself');
  replays[0].tick(7);
  assert.deepEqual(seen, ['switch replay', 'tick 7']);
  live.emit('status', { state: 'reconnecting', detail: 'closed (1006)' });
  assert.equal(feed.state, 'replay', 'live feed status does not change the label during replay');
  feed.stop();
});

test('silent mid-stream, then back: the first live tick ends the replay, and it can fall back again', () => {
  const { live, replays, feed, seen, advance } = setup();
  live.tick(1);
  advance(300_000);
  replays[0].tick(50);
  live.tick(2);
  assert.equal(feed.mode, 'live');
  assert.equal(replays[0].stopped, 1);
  replays[0].tick(51); // a straggler from the stopped replay
  assert.deepEqual(seen, ['tick 1', 'switch replay', 'tick 50', 'switch live', 'tick 2']);
  advance(300_000);
  assert.equal(feed.mode, 'replay');
  assert.equal(replays.length, 2);
  assert.equal(feed.fallbacks, 2);
  feed.stop();
});

test('no usable recording: stays on live and says why', () => {
  let now = 0;
  const live = new Fake();
  const feed = new FallbackFeed({ live: live as Feed, makeReplay: () => { throw new Error('no file'); }, now: () => now, checkMs: 1 << 30 });
  const details: string[] = [];
  feed.on('status', (s) => details.push(s.detail));
  feed.start();
  now = 300_000;
  feed.check();
  assert.equal(feed.mode, 'live');
  assert.match(details.at(-1)!, /cannot fall back to replay: no file/);
  feed.stop();
});

test('the shipped recording replays, and stop() leaves no timers', async () => {
  const replay = new ReplayFeed({ file: 'data/ticks-2026-12-12.jsonl', symbols: ['BTC/USD'] });
  assert.ok(replay.history().length > 1000);
  let ticks = 0;
  replay.on('tick', () => ticks++);
  replay.start();
  replay.stop();
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(ticks, 0); // and the test process exits: no timer is left
});
