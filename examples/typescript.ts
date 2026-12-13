// TypeScript use, with a bundler or tsc: import the library, get full types.
// This file is type-checked by `npm run typecheck`, so it cannot go stale.
import { createChart, createHeadlessChart, type Candle, type Chart, type ChartState, type UpdateResult } from '../lib/index.ts';
import { connectFeed, type Feed } from '../lib/feed/index.ts';

export function mountChart(container: HTMLElement, symbol: string): { chart: Chart; feed: Feed } {
  const chart = createChart(container, { timeframe: '5m', barSpacing: 10, theme: { up: '#2aa198', down: '#dc322f' } });
  chart.setSeries('price', { type: 'candles', label: symbol });

  chart.on('update', ({ result }) => {
    const late: UpdateResult[] = ['merged', 'inserted'];
    if (late.includes(result)) console.info('late data was merged by time');
  });
  chart.on('crosshair', (c) => {
    if (c?.candle) console.debug(c.time, c.candle.close);
  });

  // Your server, your message format: the adapter only needs these two functions.
  const feed = connectFeed(chart, {
    url: 'wss://example.com/stream',
    seriesId: 'price',
    history: async (timeframe, since): Promise<Candle[]> => {
      const res = await fetch(`/candles?symbol=${symbol}&tf=${timeframe}${since ? `&since=${since}` : ''}`);
      return res.json();
    },
    parse: (message) => {
      const m = message as { t: number; p: number };
      return typeof m.p === 'number' ? { time: m.t, price: m.p } : null;
    },
  });
  return { chart, feed };
}

// The same chart with no DOM: build a frame's draw commands in Node, a worker, or a test.
export function sceneSize(candles: Candle[]): { commands: number; state: ChartState } {
  const chart = createHeadlessChart({ timeframe: '1m' });
  chart.setSeries('price');
  chart.setHistory('price', candles);
  const scene = chart.buildScene(800, 400);
  const out = { commands: scene.count, state: chart.getState() };
  chart.destroy();
  return out;
}
