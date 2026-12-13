# td-live-charts

A charting library built from scratch (no Chart.js, no Lightweight Charts, no
uPlot), plus a live demo: one TypeScript service reads the Twelve Data
WebSocket, builds candles from ticks, and feeds the chart.

Production: https://tdcharts.mziyo.com

The task brief is in [BRIEF.md](BRIEF.md), every design choice in
[DECISIONS.md](DECISIONS.md), and what happens to each update in
[docs/UPDATE-RULES.md](docs/UPDATE-RULES.md).

## Use the library

```html
<div id="chart" style="height: 400px"></div>
<script src="https://tdcharts.mziyo.com/tdcharts.js"></script>
<script>
  const chart = TDCharts.createChart(document.getElementById('chart'), { timeframe: '1m' });
  chart.setSeries('price', { type: 'candles', label: 'BTC/USD' });
  chart.setHistory('price', [{ time: 1797148800, open: 1, high: 2, low: 0.5, close: 1.5 }]);
  chart.update('price', { time: 1797148860, price: 1.6 });   // a tick, or a 1-minute candle
</script>
```

| Method | What it does |
|---|---|
| `createChart(container, options)` | A chart on a canvas inside `container`. |
| `createHeadlessChart(options)` | The same chart with no DOM, plus `buildScene(width, height)`: the draw commands for a frame. Runs in Node. |
| `setSeries(id, options)` | Adds a series (`type: 'candles' \| 'line'`) or changes its options. |
| `setHistory(id, candles, { timeframe?, merge? })` | Sets history for the shown timeframe; `merge: true` merges instead (reconnect). |
| `update(id, tickOrCandle)` | One live update; returns `appended`, `updated`, `merged`, `inserted`, `duplicate`, `dropped` or `invalid`. |
| `setTimeframe(tf)` | `1m`, `5m`, `15m`, `1h`, `4h`, `1D`. Fires `timeframe`; load that timeframe's history then. |
| `resize(width?, height?)` | Fixed size, or refit to the container. The chart also follows its container by itself. |
| `on(event, fn)` / `off(event, fn)` | `update`, `timeframe`, `range`, `crosshair`, `destroy`. |
| `getState()` | Frozen snapshot: timeframe, visible range, crosshair, counters, gaps. |
| `destroy()` | Removes the canvas and every listener, observer, frame and timer. |

Input, built in: drag to pan, wheel to zoom at the cursor (shift + wheel pans),
double click for the newest candle; on touch, one finger pans, two pinch, a long
press shows the crosshair. Keys when the chart has focus: arrows pan and zoom,
`End` goes to the newest candle, `1`-`6` pick the timeframe.

Examples, all served by the demo server under `/examples/`:

- [harness.html](examples/harness.html): a scripted feed with one button per failure (duplicates, out-of-order tick, too-old tick, gap, reconnect, 100,000-tick burst, destroy) and live counters.
- [vanilla.html](examples/vanilla.html): one script tag, no build step.
- [embed.html](examples/embed.html): two charts inside an ordinary page, one fluid, one fixed size.
- [typescript.ts](examples/typescript.ts): typed use with the feed adapter and the headless chart; checked by `npm run typecheck`.

`connectFeed(chart, options)` (optional, `lib/feed/`) connects a WebSocket with
reconnect, backoff and jitter, and refetches history after a reconnect.

## Data hygiene

Anything sent to a browser can be read by the person using it; no client-side
code can prevent that, and this library does not claim to. What it does:

- The demo requests only the window it shows (one timeframe, at most 1,500 candles).
- The library puts nothing on `window` except the `TDCharts` functions in the
  script-tag build. Series live inside closures: the object `createChart`
  returns has no property that leads to the candle arrays.
- `getState()` returns counters, the view and the last candle, not the series.
- The API key stays on the server; the browser never talks to Twelve Data.

## Starting point

The first code commit, "Port practice spike (built 12 Dec) to TypeScript", is a
port of a JavaScript practice spike written on 12 December 2026, the evening
before the hackathon task was published. The spike proved one path against the
Twelve Data feed: WebSocket ticks -> candle store -> browser chart. The port
carries over the feed client, candle store, browser hub and chart page, plus
`data/ticks-2026-12-12.jsonl`, a stream recorded from the live feed that evening
and used for `FEED=replay`. Everything committed after that commit was built on
the day, after the task brief. The spike's chart page used lightweight-charts;
it was deleted when the brief arrived and nothing of it remains.

## Run

```bash
npm ci
npm run build                 # dist/lib (ESM + .d.ts), dist/tdcharts.js (one file), demo
npm run typecheck             # includes the core's no-DOM build
FEED=replay npm start         # recorded ticks, labelled REPLAY
FEED=sim npm start            # random walk, labelled SIM
npm test
```

`FEED=live` needs `TWELVE_DATA_API_KEY` and runs only in production: Twelve Data
allows 3 WebSocket connections per key and a 4th closes the oldest.

Open http://localhost:5197. The API index is at `/api`.

## Layout

```
lib/core/       the chart with zero DOM: store + update rules, aggregation, scales, view, scene builder
lib/canvas/     the only DOM code: canvas painter, resize, one disposables list
lib/feed/       optional WebSocket adapter (reconnect, refetch), public API only
lib/index.ts    public API: createChart, createHeadlessChart
demo/           the page at the production URL, public API only
src/server.ts   demo data source: feed -> candle store -> hub, HTTP server
src/feed/       Twelve Data WebSocket client, REST backfill client, replay and sim sources
src/candles/    server candle store: every interval built from ticks, history merge
src/stream/     browser WebSocket hub: per-client subscriptions, conflated display stream
src/api/        REST API, /openapi.json, /llms.txt
test/           node:test
```
