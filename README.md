# Molniya (td-live-charts)

Молния is Russian for lightning, and the name of the express telegram that was delivered the moment it arrived. Every update here is shown as it arrives too, including the late and the missing ones.

The package, the file names and the `TDCharts` global keep their names: renaming the API on the last day is a risk with no gain.

For a data provider, the worst bug report is "your chart is wrong". This chart shows what it
received and what it didn't, and any candle opens to the minutes it was built from.

A candlestick charting library written from scratch for the Twelve Data hackathon:
no Chart.js, no Lightweight Charts, no uPlot, no framework. 14.7 kB gzipped, zero
runtime dependencies (`npm run size`): the library imports nothing. The four packages under
`dependencies` in `package.json` (`ws`, `tsx`, `esbuild`, `typescript`) are the demo server's and the
deploy's, which builds and runs from source; none is in the bundle. One TypeScript service reads the Twelve Data WebSocket and
feeds the demo.

- **Live demo:** https://tdcharts.mziyo.com (BTC/USD, pill says LIVE, REPLAY or SIM)
- **Test harness:** https://tdcharts.mziyo.com/examples/harness.html?run=1 (runs 10 checks through the public API and prints expected, got and PASS or FAIL for each; then one button per failure to try by hand)
- **Embedded views:** https://tdcharts.mziyo.com/examples/embed.html (in page content, and in a resizable iframe the way a WebView hosts a page)
- **Your own Twelve Data key:** https://tdcharts.mziyo.com/examples/twelvedata.html (the library wired straight to Twelve Data's REST and WebSocket from the browser; our server is not involved)
- **Why each choice:** [DECISIONS.md](DECISIONS.md) (29 entries, each with what was rejected; a one-screen table of all of them and a [list of what didn't work](DECISIONS.md#what-didnt-work) are at the top). Research: [RESEARCH.md](RESEARCH.md). Brief: [BRIEF.md](BRIEF.md).

<p>
  <img src="docs/img/gap-and-ghost.png" alt="Test harness: a revised candle keeps a dashed outline of what it first showed, and five minutes without data stay on the axis, hatched" width="41%">
  <img src="docs/img/xray.png" alt="Candle X-ray: a 1h candle opened in place to show its sixty 1-minute candles, with the readout saying whether the high or the low came first" width="41%">
  <img src="docs/img/phone.png" alt="The demo at 375x812, phone size" width="15.5%">
</p>

Left: honest data in the harness, a late tick leaves a dashed outline of the candle as it first was, and a gap stays hatched instead of closing up.
Middle: Candle X-ray, a 1h candle opened in place, with the readout. Right: the demo at phone size (375x812).

## Why these two features

Each one answers something users of other charts already ask about. Every row was read against its source on 13 Dec 2026, and says only what the source says.

| The friction | Source | What we built | Where to see it |
|---|---|---|---|
| **A late tick is refused.** In Lightweight Charts, `series.update()` takes a bar at or after the latest one. An older one throws "Cannot update oldest data", and the maintainer's answer was "You can ignore these updates yourself". Since then `update(bar, true)` replaces an older bar, but the app has to build the whole bar and nothing shows that it changed. | Issue [#592](https://github.com/tradingview/lightweight-charts/issues/592); [`update()` docs](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi#update) | `update()` takes a tick for any minute still kept. It widens that candle, returns `'merged'`, logs a revision and leaves a dashed outline of the candle as it was. | [Harness](https://tdcharts.mziyo.com/examples/harness.html?run=1), check 2, or "Send a late tick" |
| **A gap in the data is not on the time axis.** In Lightweight Charts every data point gets the next evenly spaced position, so missing time takes no room; the maintainer's workaround is to add "whitespace" items yourself for every missing time. | Issue [#1426](https://github.com/tradingview/lightweight-charts/issues/1426); [`WhitespaceData`](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/WhitespaceData) | Every interval owns a slot whether or not a candle arrived. Empty slots are hatched, counted, and reported as a `gap` event. The host adds nothing. | Harness, check 4, or "Skip 5 minutes"; "Show missing data" on the [main page](https://tdcharts.mziyo.com) |
| **Quiet periods are hidden by default.** TradingView's Advanced Charts library "hides periods with no trading activity to keep the chart continuous"; showing them is a featureset (`inactivity_gaps`) the integrator turns on, and it applies inside the trading session only. | [Advanced Charts docs, "Show/hide gaps on the chart"](https://www.tradingview.com/charting-library-docs/latest/ui_elements/Chart/#showhide-gaps-on-the-chart) | Showing the gap is the default, with no setting to find. The readout names the minutes that did not arrive. | Same as above |
| **Did the high or the low come first?** A candle does not say. TradingView reads the lower-timeframe bars inside a bar for this in one place: Bar Magnifier, a strategy backtesting setting that makes order fills more realistic. The pricing table lists it ("High detalization of historical bars") for Premium and Ultimate only. | [Help: Bar Magnifier](https://www.tradingview.com/support/solutions/43000669285-what-is-bar-magnifier-backtesting-mode/); [pricing table](https://www.tradingview.com/pricing/) | Candle X-ray: double click any candle above 1m. It opens in place into its 1-minute candles, and one sentence says which of the high and the low came first, and when. | "Look inside a candle" on the [main page](https://tdcharts.mziyo.com) |

The longer list of friction points, with links, is in [RESEARCH.md](RESEARCH.md).

## Quick start

Script tag, no build step:

```html
<div id="chart" style="height: 400px"></div>
<script src="https://tdcharts.mziyo.com/tdcharts.js"></script>
<script>
  const chart = TDCharts.createChart(document.getElementById('chart'), { timeframe: '1m' });
  chart.setSeries('price', { type: 'candles', label: 'BTC/USD' });
  chart.setHistory('price', [{ time: 1797148800, open: 1, high: 2, low: 0.5, close: 1.5 }]);
  chart.update('price', { time: 1797148860, price: 1.6 });   // a tick, or a 1-minute candle
  // later: chart.destroy();
</script>
```

TypeScript (ES modules with `.d.ts` in `dist/lib` after `npm run build`):

```ts
import { createChart, type Candle } from './dist/lib/index.js';
import { connectFeed } from './dist/lib/feed/index.js';

const chart = createChart(document.getElementById('chart')!, {
  timeframe: '1h',
  loadDetail: async (id, from, to): Promise<Candle[]> =>          // for Candle X-ray
    (await (await fetch(`/api/candles?interval=1min&from=${from}&to=${to}`)).json()).candles,
});
chart.setSeries('price');
chart.on('revision', (e) => console.log('a closed candle changed', e.revision));
```

A full typed example with the feed adapter and the headless chart is
[examples/typescript.ts](examples/typescript.ts); `npm run typecheck` compiles it.

> **What we measured about the Twelve Data feed**
> Production server, BTC/USD and ETH/USD on the WebSocket, 13 December 2026, one 10-minute window (11:07 to 11:17 UTC), read from `/api/health` at both ends and from the server's 2-second heartbeat. Ten minutes on one day, not a characterisation of the feed.
> - **Tick timestamps are whole minutes.** All 864 ticks in the window had a timestamp on a minute boundary. So ticks inside a minute cannot be ordered by time, and the same (time, price) pair recurs.
> - **About 1.4 ticks per second for the two symbols together** (864 ticks in 601 s). The server does not count per symbol.
> - **307 of the 864 ticks (36%) repeated the tick before them**: same symbol, same timestamp, same price. The server drops them as duplicates. With minute timestamps, some may be separate trades at an unchanged price; the feed gives no way to tell (decision [20](DECISIONS.md#20-a-tick-is-a-duplicate-only-if-it-repeats-the-tick-before-it)).
> - **0 late ticks and 0 ticks older than the kept window.** No tick carried an earlier timestamp than the one before it for its symbol.
> - **A minute our server misses is in Twelve Data's REST history.** A restart or a dropped connection costs the minutes it lasts. The server asks REST for the last 30 one-minute bars 2 minutes after boot, after every reconnect and every 5 minutes, and puts a bar only where it has no candle; `/api/health` counts them as `gaps_filled_from_rest`. What stays hatched is a minute REST does not have either.
> - **Longest silence: between 8.7 and 10.5 s.** 8.7 s is the largest silence a heartbeat reported; heartbeats are 2 s apart, so the true figure can be up to 2 s more. It is why `STALE` waits 15 s (decision [17](DECISIONS.md#17-stale-means-the-upstream-is-silent-reconnecting-means-the-server-is)).

## Straight from Twelve Data

`time_series` maps to `setHistory`, and one `price` event from the WebSocket is one `update`. The chart builds the candles.

```js
const chart = TDCharts.createChart(el, { timeframe: '1m' });
chart.setSeries('BTC/USD', { type: 'candles' });
const rest = await (await fetch(`https://api.twelvedata.com/time_series?symbol=BTC/USD&interval=1min&outputsize=500&timezone=UTC&order=asc&apikey=${key}`)).json();
chart.setHistory('BTC/USD', rest.values.map((v) => ({ time: Date.parse(v.datetime.replace(' ', 'T') + 'Z') / 1000, open: +v.open, high: +v.high, low: +v.low, close: +v.close })));
const ws = new WebSocket(`wss://ws.twelvedata.com/v1/quotes/price?apikey=${key}`);
ws.onopen = () => ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: 'BTC/USD' } }));
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.event === 'price') chart.update(m.symbol, { time: m.timestamp, price: m.price }); };
```

[examples/twelvedata.html](examples/twelvedata.html) ([open it](https://tdcharts.mziyo.com/examples/twelvedata.html)) is this with your own key, plus what a real page needs: `connectFeed` for reconnect with backoff, a refetch from the last candle with `merge: true` after each reconnect, the 10-second heartbeat Twelve Data's socket expects, and `destroy()` on symbol change and when the page is hidden. The key is in the browser there, so it is for trying things out; the demo keeps its key on the server.

## Wire it into your own test harness

`createHeadlessChart` is the same chart without a canvas, so it runs in Node. Every
`update()` returns what happened to it as a string, and `getState()` has the counters:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessChart } from './lib/index.ts';

test('duplicates, late ticks and bad timestamps', () => {
  const chart = createHeadlessChart({ timeframe: '1m' });
  chart.setSeries('price');
  chart.setHistory('price', [{ time: 1797148800, open: 100, high: 101, low: 99, close: 100 }]);

  assert.equal(chart.update('price', { time: 1797148860, price: 100.5 }), 'appended');
  assert.equal(chart.update('price', { time: 1797148860, price: 100.5 }), 'duplicate');
  assert.equal(chart.update('price', { time: 1797148980, price: 102 }), 'appended');   // skips one minute
  assert.equal(chart.getState().series.price.gaps.count, 1);
  assert.equal(chart.update('price', { time: 1797148920, price: 101 }), 'inserted');   // late: fills it
  assert.equal(chart.update('price', { time: Date.now(), price: 101 }), 'invalid');    // milliseconds

  const { counters, gaps } = chart.getState().series.price;
  assert.deepEqual([counters.duplicate, counters.invalid, gaps.count], [1, 1, 0]);
  assert.equal(chart.getCandles('price').length, 4);
});
```

Run it with `node --import tsx --test your.test.ts` from this repository (I ran exactly this
file; it passes). For more cases, [test/vectors/update-rules.json](test/vectors/update-rules.json)
has 42 of them as data (history, updates, the result expected for each, the final candles), and
[test/vectors.test.ts](test/vectors.test.ts) is the 47 lines that run them. In a browser, the
[harness](https://tdcharts.mziyo.com/examples/harness.html?run=1) runs 10 checks the same way and
prints the API lines each one calls.

## API

| Method | What it does |
|---|---|
| `createChart(container, options)` | A chart on a canvas inside `container`. |
| `createHeadlessChart(options)` | The same chart with no DOM, plus `buildScene(width, height)` (the draw commands for a frame) and `panBy`, `zoomBy`, `scrollToLive`, `setCrosshair`, `clearCrosshair`, `press`. Runs in Node. |
| `setSeries(id, options)` | Adds a series (`type: 'candles' \| 'line'`) or changes its options. |
| `setHistory(id, candles, { timeframe?, merge? })` | Sets history for the shown timeframe; `merge: true` merges instead (reconnect refetch). |
| `update(id, tickOrCandle)` | One live update; returns `appended`, `updated`, `merged`, `inserted`, `duplicate`, `dropped` or `invalid`. |
| `scrollTo(time)` | Moves the view so that time is in the middle, e.g. to show a gap from `getState()`. |
| `setTimeframe(tf)` | `1m`, `5m`, `15m`, `1h`, `4h`, `1D`. Fires `timeframe`; load that timeframe's history then. Live updates keep aggregating into whatever is shown. |
| `setXray(time \| null)` | Opens the candle containing `time` to show its 1-minute candles; `null` closes. Returns false if there is nothing to open: the 1m timeframe, no candle there, or a candle older than the 1-minute detail kept (the readout then says "1-minute detail is kept for 2 days"). |
| `heartbeat(silentMs)` | The source is alive and its upstream last had data `silentMs` ago. Feeds the stale check; `connectFeed` calls it from your server's heartbeat. |
| `resize(width?, height?)` | Fixed size, or refit to the container. The chart also follows its container by itself. |
| `on(event, fn)` / `off(event, fn)` | `update`, `timeframe`, `range`, `crosshair`, `revision`, `gap`, `stale`, `xray`, `frame`, `destroy`. |
| `getState()` | Frozen snapshot: timeframe, visible range, crosshair, `integrity`, `xray`, per-series counters and gaps. Never the series. |
| `getCandles(id)` | A copy of the shown timeframe's candles, oldest first. For tests and exports; the chart keeps no reference to it. |
| `destroy()` | Removes the canvas and every listener, observer, frame and timer. Safe to call twice; later calls to the chart do nothing. |

Options: `timeframe`, `maxCandles` (5000), `barSpacing`, `theme`, `honestData` (true),
`staleAfterMs` (15000), `loadDetail`, `detailFrom` (2 days ago), `detailUnavailableText`, `timers`.

Input, built in: drag pans, wheel zooms at the cursor (shift + wheel pans), double
click opens a candle (X-ray) and means nothing else on any timeframe. When the view
is not on the newest candle a **Latest →** button appears at the bottom right of
the plot; click it, or press `End`, to go back. Touch: one finger pans, two pinch, long press shows
the crosshair, double tap opens a candle. Keys with focus: arrows pan and zoom,
plus and minus zoom, `End` goes to the newest candle, `1`-`6` pick the timeframe,
`Esc` closes the X-ray. The canvas is focusable (`role="img"`, `tabindex="0"`), its
`aria-label` names these controls, and keyboard focus draws an outline.

`connectFeed(chart, options)` (optional, `lib/feed/`) connects a WebSocket with
reconnect, backoff and jitter, and refetches and merges history after a reconnect.
It uses only the public API above.

## The two original features

Both were picked from the research, not from a checklist: [RESEARCH.md](RESEARCH.md)
section 2 lists the friction points with links, section 4 says why these two.

**How they fit together.** They answer the two questions you ask of any candle:
"can I trust it?" and "what happened inside it?". Honest data marks the candles
not to trust: a gap stays on the axis hatched, a candle revised after it closed
keeps an outline of what it first showed, and a silent feed turns the price line
grey. X-ray opens one candle and shows its minutes, and a missing minute inside
it is hatched by the same function that hatches a gap on the main axis. The
minutes sit in the same store class as every other candle, so the same update
rules apply to them, and they are drawn by the same scene on the one price
scale. X-ray adds a slot that widens and one drawing function, not a second
chart.

**A. Honest data.** Other charts hide what went wrong with the data. Lightweight
Charts' index axis squeezes missing intervals out, so a 3-hour outage looks like
continuous trading; a candle that changes after it closed changes silently.
Here:
- A missing interval is an empty, hatched slot. The crosshair over it reads "No data, 3 min (12:03 to 12:05 UTC)".
- A closed candle that a late update or a refetch changes keeps a dashed ghost of its old shape and a dot. The readout says "Revised 14:03:12, high 101.20 -> 101.50 (late update)". The last 500 are in a log; `on('revision')` reports each.
- Upstream silent for `staleAfterMs` (15 s): the last-price line turns grey and dashed and the pill reads `STALE 15s`. The server sends every browser a heartbeat every 2 s with the time of its last upstream tick, so a quiet market (heartbeats arrive, last tick recent) is not called stale, and a lost server (no heartbeat for 6 s) reads `RECONNECTING` instead. Decision [17](DECISIONS.md#17-stale-means-the-upstream-is-silent-reconnecting-means-the-server-is). (Not claimed as research-backed; RESEARCH.md says why.)
- `getState().integrity` has the counts. Decision [11](DECISIONS.md#11-original-feature-a-honest-data).

**B. Candle X-ray.** A 1h candle with a long wick does not say whether the spike
came first or last, and switching to 1m to find out loses your place. Double
click (or double tap) the candle: its slot widens in place and shows the sixty
1-minute candles inside it. While it is open the price scale fits that candle
(its high and low plus 10%), so the minutes are tall enough to read; it is still
one scale, so they line up with the candle's own high and low. The readout answers the
question in one sentence: "03:00 to 04:00: the high (48145.33) came at 03:32, the low
(47949.30) at 03:55, so the high came first. 60 of 60 minutes." Missing minutes are hatched (that is A). A candle older than the
1-minute detail kept is not opened: hatch means missing data, and that is not
missing data, so the readout says "1-minute detail is kept for 2 days" and
nothing widens. On the live candle, new minutes appear as they arrive. The view does not move, so closing restores the
exact picture. Decision [12](DECISIONS.md#12-original-feature-b-candle-x-ray).

On the [live page](https://tdcharts.mziyo.com) the two buttons next to the pill go straight to them:
**Look inside a candle** opens the last finished 1h candle, and **Show missing data** moves the view to the
newest gap (it reads "No missing data" when the feed has sent every candle). The line under the header
says what hatching, a dashed outline and a grey price line mean.

To see them in one minute: open the [harness](https://tdcharts.mziyo.com/examples/harness.html)
and press **Send a late tick**, **Skip 5 minutes**, **Pause the feed**, **Open a candle (X-ray)**.

## Architecture

```
                 +--------------------------- lib/ (the library) ---------------------------+
                 |                                                                          |
 your code  -->  |  index.ts   public API: createChart, createHeadlessChart                 |
                 |     |                                                                    |
                 |     v                                                                    |
                 |  core/      NO DOM (compiled with lib: ["ES2022"] only)                  |
                 |     columns.ts     candles as Float64Array columns                       |
                 |     store.ts       update rules, counters, bounded retention             |
                 |     series.ts      1m -> shown timeframe aggregation, revisions, gaps    |
                 |     timescale.ts   slot-based time axis        pricescale.ts             |
                 |     xray.ts        widened-slot geometry, high/low order                 |
                 |     chart.ts       state: view, crosshair, stale timer, events           |
                 |     scene.ts       state -> draw commands (rect, line, text, path)       |
                 |     |                                                                    |
                 |     v  Scene                                                             |
                 |  canvas/    the only DOM code: paint.ts (52 lines), input.ts, mount.ts   |
                 |             (ResizeObserver, one rAF when dirty, one disposables list)   |
                 |                                                                          |
                 |  feed/      optional WebSocket adapter; public API only                  |
                 +--------------------------------------------------------------------------+

 demo/  the production page: public API only          examples/  harness, vanilla, embed, typescript
 src/   demo server: Twelve Data WebSocket + REST -> candle store -> hub -> browsers; REST API
```

Size, measured by `npm run size` (minified, gzip level 9):

```
lib/core (no DOM: data, scales, scene)    11.3 kB gzipped  (30.5 kB minified)
whole library (core + canvas + feed)      14.5 kB gzipped  (38.3 kB minified)
dist/tdcharts.js (IIFE, one <script>)     14.7 kB gzipped  (38.8 kB minified)
runtime dependencies: 0
```

The dependency count is taken from the library's own import statements; the
packages in `package.json` (`ws`, `tsx`, `esbuild`, `typescript`) run the demo
server and the build, and none of them is in the bundle.

## Where each judging criterion lives

| Criterion | Where | Proof |
|---|---|---|
| Live feed, scales, edge cases | [lib/core/store.ts](lib/core/store.ts) and [docs/UPDATE-RULES.md](docs/UPDATE-RULES.md) (what happens to every kind of update); [timescale.ts](lib/core/timescale.ts), [pricescale.ts](lib/core/pricescale.ts); reconnect in [lib/feed/index.ts](lib/feed/index.ts) | `test/core-store.test.ts`, `core-scales.test.ts`, `core-view.test.ts`, `feed.test.ts`; harness buttons: 100 duplicates, late tick, too-old tick, gap, reconnect, 100k burst |
| API, integration, cleanup | [lib/index.ts](lib/index.ts) (the whole public surface, 108 lines); [examples/](examples/) for vanilla JS, embedded in a page and in a resizable iframe ([embed.html](https://tdcharts.mziyo.com/examples/embed.html)), TypeScript; touch in [lib/canvas/input.ts](lib/canvas/input.ts); [disposables.ts](lib/canvas/disposables.ts) | `test/destroy.test.ts`; the harness counts listeners, frames, timers and observers after `destroy()` and shows 0, also after 200 charts in a row ([measured below](#cleanup-measured)) |
| Architecture, portability | `lib/core/` has its own tsconfig without DOM types, so a DOM call in it does not compile; the painter is 52 lines | [docs/PORTING.md](docs/PORTING.md): the core to Dart/Flutter; every test runs headless in Node; the update rules are also data, [test/vectors/update-rules.json](test/vectors/update-rules.json) (42 cases), which a port must pass; [ports/dart](ports/dart) is the store and the update rules in Dart and passes them with `dart test` |
| Product judgment, original features | [RESEARCH.md](RESEARCH.md), features A and B above | `test/honest.test.ts`, `test/xray.test.ts`, the harness |
| Decision-making | [DECISIONS.md](DECISIONS.md): chose / why / rejected / cost for each, including what changed on the way | entries 3 and 6 record a first plan that was dropped; 12 records the rejected gestures and designs |
| Data hygiene | next section | `getState()` is frozen and has no series; nothing on `window` |

## Data hygiene

Anything sent to a browser can be read by the person using it, in the network
tab or with a debugger. No client-side code can prevent that, and this library
does not claim to. What it does do:

- **Only what the chart can hold.** The demo requests one timeframe at a time: the one shown, or the one whose button the pointer is on. It asks for 1,500 candles first, then for the older ones behind them, up to the chart's cap of 5,000. A timeframe visited in the last 2 minutes is shown from memory and then refreshed from its last candle on; X-ray requests the minutes of one candle. A frame draws only the visible slots (about 700 commands for 5,000 candles of history).
- **No globals.** The script-tag build puts the `TDCharts` functions on `window` and nothing else. Series live in closures: the object `createChart` returns has no property that leads to the candle arrays. `getCandles()` returns a copy, new objects on every call, so changing what it returns changes nothing in the chart. (`?debug=1` on the demo page puts the chart object, not the data, on `window.__chart` for test scripts.)
- **No DOM storage.** One canvas, no data attributes, no hidden nodes, no `localStorage`.
- **State, not data.** `getState()` returns counters, the view and the last candle. Events carry the one candle they are about.
- **Bounded.** Candles per series and timeframe are capped (`maxCandles`), the revision log at 500; older entries are dropped and counted.
- **No third-party code.** The library and the demo page load nothing from another origin and send nothing anywhere but the demo server. The demo host sits behind Cloudflare, which can inject its own scripts into HTML (`static.cloudflareinsights.com/beacon.min.js`, `/cdn-cgi/rum`, `/cdn-cgi/challenge-platform`). The server now sends `Cache-Control: no-cache, no-transform` on HTML, and after that I found none of them in the served HTML or in Chrome's request log on the main page and the harness. That is the CDN's choice per zone and per visitor, not something the origin controls: if you see them, they are the host's, not the library's, and any listeners or timers they add are not the chart's. The harness counts only registrations made from `tdcharts.js`.
- **Enforced by the browser.** Every HTML page is sent with a `Content-Security-Policy` header: scripts, styles, frames and fonts from this origin only, images from this origin or inline `data:`, and network calls (`fetch`, WebSocket) to this host only. A script that tried to load or call anything else would be blocked by the browser. The main page allows no inline script or style at all. The example pages are single files, so they allow inline code, and the own-key example may also call `api.twelvedata.com` and `ws.twelvedata.com`.
- **The key stays on the server.** The browser never talks to Twelve Data. The server's API serves only what it holds in memory (5,000 candles per interval).

## Speed, measured

The demo's stats strip shows two numbers the page measures itself: **first candle**
(navigation start to the first painted frame that has candles) and **timeframe
switch** (click to the first painted frame after that timeframe's history arrived).
Against production from a test VM about 0.4 s of round trip away, phone viewport,
cold cache: first candle 1,054 ms median (2,424 ms before the requests were made
parallel), timeframe switch about 440 ms. Both are one network round trip plus a
few milliseconds; method and raw numbers are in [NOTES.md](NOTES.md).

## Bounded memory, measured

`test/soak.test.ts` sends 1,000,000 updates to one headless chart on the 5m
timeframe (about 49 days of ticks, 1 in 10 late, 1 in 50 an exact repeat, a
20-minute gap every 1,000), building a frame every 2,000 updates. On Node 22:

| | |
|---|---|
| Time | about 5 s (about 190,000 updates a second) |
| Candles kept | 5,000 of about 14,000 created (the `maxCandles` cap) |
| Revisions | 14,830 recorded; 500 kept, 14,330 dropped and counted |
| Counters | 50,000 appended, 850,000 updated, 97,000 merged, 3,000 inserted, 20,000 duplicate: every update counted once |
| Heap after GC at 250k / 500k / 750k / 1M updates | 8.6 / 8.6 / 8.6 / 8.6 MB |
| One frame | 713 draw commands |

## Cleanup, measured

"Does `destroy()` clean up every listener, loop and timer?" The
[harness](https://tdcharts.mziyo.com/examples/harness.html) has a button for it:
**Create and destroy 200 charts**. Each chart gets history, 50 updates, a
resize, one drawn frame and an X-ray opened and closed, then `destroy()`. The
page wraps `addEventListener`, `setTimeout`, `requestAnimationFrame` and
`ResizeObserver` before the library loads and counts only what `tdcharts.js`
registers. Headless Chrome, 13 December, desktop size and 375 x 812 with touch:

| | |
|---|---|
| Charts created and destroyed | 200 |
| Registered while one chart is alive | 14 (listeners, one observer, frames, timers) |
| Left afterwards: listeners / timers / animation frames / ResizeObservers / DOM nodes | 0 / 0 / 0 / 0 / 0 |
| Time | about 3.3 s, nearly all of it the one frame each chart waits for (200 frames at 60 Hz) |

The same is asserted without a browser in `test/destroy.test.ts` and
`test/public-api.test.ts` (calls after `destroy()` schedule nothing). In the
iframe example, removing the iframe closes its window and the page hears nothing
from it afterwards; the host page never loads the library, so it has nothing of
the chart's to clean up.

## Unattended operation

Production runs `FEED=live`. If no live tick arrives for 5 minutes (key
rejected, socket closed, stream silent), the server clears its candles, replays
a recording (the newest one it recorded itself with `RECORD=1`, else
`data/ticks-2026-12-12.jsonl`) and the pill says REPLAY. The live client keeps
reconnecting with backoff; its first tick ends the replay, the candles are
rebuilt from REST, and the pill says LIVE again. Open pages reload their history
on each switch. Code: [src/feed/fallback.ts](src/feed/fallback.ts), test:
`test/fallback.test.ts`. `/api/health` shows `mode`, `configured` and
`fallbacks_to_replay`.

Asset URLs carry a content hash (`/demo.js?v=...`), because the CDN in front of
production caches `.js` and `.css` for 4 hours.

## Not done

- **One X-ray at a time, on the first series.** Its loading bar does not animate.
- **The Latest button is drawn on the canvas,** so a screen reader does not announce it; the `End` key does the same and is named in the canvas label.
- **Touch was tested on two real phones**, an Android (Chrome) and an iPhone, and with Chrome's emulated touch at 375 x 812. The iPhone check was by hand on 13 December and found nothing wrong; it has no written list of what was pressed. No iPad and no other iOS browser.
- **The fallback has not fired in production.** It is tested with fake feeds and was run locally without a key (pill went from "live: down" to REPLAY); the switch back to live is covered only by the unit test.
- **The shipped recording has BTC/USD and EUR/USD only** (6 minutes, looped). During a fallback, a symbol that is not in the recording (ETH/USD in production) shows an empty chart, unless the server recorded its own ticks with `RECORD=1`.
- **During a replay fallback, timeframes above 1m show synthetic history** before the replayed minutes. The pill says REPLAY throughout.
- **A late tick repeated exactly** is counted as `merged`, not `duplicate`.
- **UTC only.** No time-zone setting, no indicators, no drawing tools, no multiple panes: left out on purpose, [decision 14](DECISIONS.md#14-left-out).
- **The own-key example was not run against Twelve Data's WebSocket.** Its history was tested against the real REST API with Twelve Data's public `demo` key, which the WebSocket refuses. Live ticks, the reconnect and the refetch were tested against a local stand-in that speaks the same messages (`subscribe`, `subscribe-status`, `price`, `heartbeat`). It shows 1m only.
- **No paging past 5,000 candles per timeframe.** That is the memory bound (`maxCandles`, and what the server keeps). Scrolling further back would need `end_date` paging against Twelve Data.
- **Not published to npm.** Use `dist/lib` or the single file.
- **The Dart port is the data layer only:** [ports/dart](ports/dart) has the store, the update rules and the timeframe aggregation, and passes the 42 shared cases with `dart test`. The view, scales, scene and painter are not ported; for those, [docs/PORTING.md](docs/PORTING.md) is a guide, not code. No Flutter widget was built.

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
src/feed/       Twelve Data WebSocket client, REST backfill client, replay and sim sources, live -> replay fallback
src/candles/    server candle store: every interval built from ticks, history merge
src/stream/     browser WebSocket hub: per-client subscriptions, conflated display stream
src/api/        REST API, /openapi.json, /llms.txt
test/           node:test
```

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
