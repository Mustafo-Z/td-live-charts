// destroy() must leave nothing registered. There is no browser here, so this
// file supplies the few browser functions the canvas layer uses, each one
// wrapped to count what is registered and what is removed again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChart } from '../lib/index.ts';
import { connectFeed } from '../lib/feed/index.ts';

class Target {
  listeners = new Set<string>();
  constructor(readonly name: string, readonly book: Book) {}
  addEventListener(type: string, fn: unknown): void {
    this.listeners.add(type);
    this.book.listeners.set(this.#key(type, fn), fn);
    this.book.added++;
  }
  removeEventListener(type: string, fn: unknown): void {
    this.book.listeners.delete(this.#key(type, fn));
  }
  #key(type: string, fn: unknown): string {
    return `${this.name}:${type}:${this.book.id(fn)}`;
  }
}

class Book {
  listeners = new Map<string, unknown>();
  frames = new Map<number, () => void>();
  timers = new Map<number, () => void>();
  observers = new Set<object>();
  sockets = new Set<FakeSocket>();
  added = 0;
  framesAsked = 0;
  timersAsked = 0;
  #ids = new Map<unknown, number>();
  #next = 0;
  id(fn: unknown): number {
    if (!this.#ids.has(fn)) this.#ids.set(fn, ++this.#next);
    return this.#ids.get(fn)!;
  }
  left(): Record<string, number> {
    return {
      listeners: this.listeners.size,
      frames: this.frames.size,
      timers: this.timers.size,
      observers: this.observers.size,
      sockets: [...this.sockets].filter((s) => s.readyState !== 3).length,
    };
  }
}

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    current.sockets.add(this);
  }
  send(): void {}
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

let current: Book;

function fakeBrowser(): { book: Book; container: any; canvases: any[]; restore(): void } {
  const book = (current = new Book());
  const g = globalThis as any;
  const saved = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'WebSocket'].map((k) => [k, g[k]] as const);
  const canvases: any[] = [];
  const context = new Proxy({}, { get: () => () => {}, set: () => true });

  const win = new Target('window', book) as any;
  win.devicePixelRatio = 2;
  g.window = win;
  g.document = {
    createElement() {
      const el = new Target('canvas', book) as any;
      Object.assign(el, {
        style: {}, attached: false, width: 0, height: 0,
        setAttribute() {}, setPointerCapture() {},
        getContext: () => context,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
        remove() { el.attached = false; },
      });
      canvases.push(el);
      return el;
    },
  };
  g.ResizeObserver = class {
    observe(): void { book.observers.add(this); }
    disconnect(): void { book.observers.delete(this); }
  };
  let n = 0;
  g.requestAnimationFrame = (fn: () => void) => { book.framesAsked++; book.frames.set(++n, fn); return n; };
  g.cancelAnimationFrame = (id: number) => { book.frames.delete(id); };
  g.setTimeout = (fn: () => void) => { book.timersAsked++; book.timers.set(++n, fn); return n; };
  g.clearTimeout = (id: number) => { book.timers.delete(id); };
  g.WebSocket = FakeSocket;

  const container = { appendChild(el: any) { el.attached = true; } };
  return { book, container, canvases, restore: () => { for (const [k, v] of saved) g[k] = v; } };
}

const T = 1_797_120_000;
const candles = Array.from({ length: 50 }, (_, i) => ({ time: T + i * 60, open: 10, high: 12, low: 9, close: 11 }));
const pointer = (type: string, x: number, pointerType = 'touch') => ({ type, pointerId: 1, pointerType, clientX: x, clientY: 100, preventDefault() {} });

test('destroy() removes every listener, observer, frame and timer it registered', () => {
  const b = fakeBrowser();
  try {
    const chart = createChart(b.container, {});
    chart.setSeries('p');
    chart.setHistory('p', candles);
    const canvas = b.canvases[0];

    // Leave one of each pending: a frame (from the data), and a long-press timer (finger down).
    b.book.listeners.forEach((fn, key) => { if (key.startsWith('canvas:pointerdown:')) (fn as any)(pointer('pointerdown', 100)); });
    const during = b.book.left();
    assert.ok(during.listeners >= 8, `listeners registered: ${during.listeners}`);
    assert.ok(canvas.listeners.has('wheel') && canvas.listeners.has('keydown') && canvas.listeners.has('pointermove'));
    assert.equal(during.observers, 1);
    assert.equal(during.frames, 1, 'one frame pending, however many updates came in');
    assert.equal(during.timers, 1, 'long-press timer pending');
    assert.equal(canvas.attached, true);

    chart.destroy();
    assert.deepEqual(b.book.left(), { listeners: 0, frames: 0, timers: 0, observers: 0, sockets: 0 });
    assert.equal(canvas.attached, false, 'canvas removed from the page');

    // Nothing comes back to life afterwards.
    chart.update('p', { time: T + 9999, price: 11 });
    chart.resize(300, 200);
    chart.destroy();
    assert.deepEqual(b.book.left(), { listeners: 0, frames: 0, timers: 0, observers: 0, sockets: 0 });
  } finally {
    b.restore();
  }
});

test('destroy() also closes the feed adapter: its socket and its reconnect timer', () => {
  const b = fakeBrowser();
  try {
    const chart = createChart(b.container, {});
    chart.setSeries('p');
    const feed = { url: 'ws://x', seriesId: 'p', history: async () => candles, parse: () => null };

    connectFeed(chart, feed);
    assert.equal(b.book.left().sockets, 1);
    chart.destroy();
    assert.equal(b.book.left().sockets, 0, 'open socket closed');
    assert.equal(b.book.left().timers, 0, 'closing on destroy does not schedule a reconnect');

    // Second chart: the socket drops, a reconnect timer is waiting, then destroy.
    const chart2 = createChart(b.container, {});
    chart2.setSeries('p');
    connectFeed(chart2, feed);
    [...b.book.sockets].at(-1)!.close();
    assert.equal(b.book.left().timers, 1, 'reconnect scheduled');
    chart2.destroy();
    assert.deepEqual(b.book.left(), { listeners: 0, frames: 0, timers: 0, observers: 0, sockets: 0 });
  } finally {
    b.restore();
  }
});

test('100 create/destroy cycles leave nothing behind', () => {
  const b = fakeBrowser();
  try {
    for (let i = 0; i < 100; i++) {
      const chart = createChart(b.container, {});
      chart.setSeries('p');
      chart.setHistory('p', candles);
      chart.destroy();
    }
    assert.deepEqual(b.book.left(), { listeners: 0, frames: 0, timers: 0, observers: 0, sockets: 0 });
    assert.ok(b.book.added >= 800);
    assert.equal(b.canvases.filter((c) => c.attached).length, 0);
  } finally {
    b.restore();
  }
});
