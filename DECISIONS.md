# Decisions

One entry per decision: what was chosen, why, and what was tried or rejected.

## 1. Own charting library, no chart dependency
- **Chose:** everything on screen is drawn by `lib/` on a 2D canvas. Runtime dependencies of the library: none.
- **Why:** the brief bans Chart.js, Lightweight Charts and uPlot and asks for our own solution.
- **Rejected:** the practice spike's lightweight-charts page (removed in the first commit after the brief), and Vite with it: esbuild bundles one file in milliseconds with no config.

## 2. Core with zero DOM, renderer as a thin shell
- **Chose:** `lib/core/` holds data, update rules, scales, view state and the scene builder, and compiles with `"lib": ["ES2022"]` (no DOM types; `npm run typecheck` enforces it). `lib/canvas/` is the only code that touches the DOM.
- **Why:** the core runs unchanged in Node (tests, `createHeadlessChart`), and a Flutter or native port only has to rewrite the painter: four command kinds (rect, line, text, path).
- **Rejected:** drawing straight to the canvas from the data code. Faster to write, impossible to test without a browser, and nothing to port.

## 3. Scene builder fills a reused command buffer
- **Chose:** `buildScene(input, scene)` writes draw commands into `scene.commands` and sets `scene.count`. Command objects are created once and overwritten every frame. Same inputs, same commands.
- **Why:** a pure function returning a new array would allocate a few hundred objects per frame; at 60 frames per second during a drag that is steady garbage-collector work and visible stutter.
- **Rejected:** returning a fresh array per frame (simplest, allocates), and a flat Float64Array encoding (no allocation, but text needs strings and it is hard to read in tests).
- **Cost:** a scene is only valid until the next `buildScene` call. Documented on `HeadlessChart.buildScene`.

## 4. Candles in parallel typed arrays
- **Chose:** `Columns`: five `Float64Array`s (time, open, high, low, close), sorted by time, binary search by time.
- **Why:** a frame reads only the visible range with no object per candle; inserting a late candle is one `copyWithin`.
- **Rejected:** array of objects (the spike's store: an allocation per candle and pointer chasing per frame); ring buffer (late candles need insert by time, which a ring makes awkward).

## 5. Slot-based time axis: gaps stay visible
- **Chose:** every interval owns one slot of `barSpacing` pixels whether or not it has a candle. x depends on time only.
- **Why:** the brief says missing intervals are drawn as gaps. It also makes "keep the time under the cursor" exact across zoom and timeframe switches, because time <-> x is one multiplication.
- **Rejected:** TradingView's index-based axis (candle n at slot n). It hides gaps by design, and time <-> x needs a search.
- **Cost:** a market that closes (stocks at night and weekends) shows closed hours as empty bands.

## 6. History per timeframe from the server; live 1min aggregated in the core
- **Chose:** `setHistory` takes candles for the shown timeframe (the demo fetches `/api/candles?interval=5min|15min|1h|4h|1day`). Live updates are always 1-minute data; the core combines them into the current candle of the shown timeframe. Switching timeframe swaps the history set and keeps the time under the cursor in place. The core also accepts 1-minute history while a higher timeframe is shown (`setHistory(id, candles, { timeframe: '1m' })`), so a feature can load the 1-minute path inside a higher-timeframe candle.
- **Why:** one live stream serves every timeframe, and each timeframe gets deep history for one REST call.
- **Rejected:** "aggregate everything from 1min". Daily bars would need about 43,000 1-minute candles per symbol (30 days x 1,440) in memory and in REST credits. 1-minute retention stays at 3,000 on the server (about 2 days).
- **Rejected:** a live stream per timeframe from the server: more messages for the same information.

## 7. The view moves only on the live edge
- **Chose:** new data moves the view only when the newest candle's slot is on screen ("following"). History loads and merges never move it.
- **Why:** a reconnect or refetch must not undo the user's zoom and pan.

## 8. One disposables list
- **Chose:** every listener, observer, animation frame and timer the chart creates is registered in `Disposables`; `destroy()` runs the list. The feed adapter closes itself on the chart's `destroy` event.
- **Why:** one place to check for leaks, and a test can wrap the browser functions and assert nothing is left.

## 9. Frames only when dirty
- **Chose:** the core calls `invalidate()` when something visible changed; the renderer requests one animation frame if none is pending. An idle chart schedules nothing.
- **Rejected:** a permanent requestAnimationFrame loop: simpler, but burns battery on a phone showing a quiet market.

## 10. The chart never opens a socket
- **Chose:** `lib/feed/` is an optional adapter that only calls the public API (`setHistory`, `update`, `getState`, `on`).
- **Why:** the library works with any data source, and the harness can script a feed with the same calls.

## 11. Original feature A: Honest data
- **Chose:** the chart shows where its data cannot be fully trusted. Missing intervals inside the loaded range are hatched and the readout gives their length. A closed candle that an update changes afterwards is recorded as a revision (before, after, when, cause) in a log of the last 500 per series, and drawn as a dashed outline of the old candle with a dot above. If no update arrives for `staleAfterMs` (default 5 s), the last-price line goes grey and dashed and a `stale` event fires every second. All of it is in `getState().integrity` and the `gap`, `revision` and `stale` events; `honestData: false` turns it off.
- **Why (evidence, from [RESEARCH.md](RESEARCH.md) section 2):** hidden or wrongly drawn gaps are the most-reported problem in the sample: Lightweight Charts [#1426](https://github.com/tradingview/lightweight-charts/issues/1426), [#699](https://github.com/tradingview/lightweight-charts/issues/699), [#1288](https://github.com/tradingview/lightweight-charts/issues/1288); Highcharts [#13516](https://github.com/highcharts/highcharts/issues/13516); uPlot [#1109](https://github.com/leeoniya/uPlot/issues/1109). Late updates are rejected or merged silently: Lightweight Charts [#592](https://github.com/tradingview/lightweight-charts/issues/592). History changes without the chart saying so: TradingView's [Repainting](https://www.tradingview.com/pine-script-docs/concepts/repainting/) docs.
- **Not claimed as research-backed:** the stale flag. No user report for it turned up in the sample; it is a small addition on top of the update path.
- **A revision is:** an update for a candle older than the newest one that leaves its open, high, low or close different. Not a revision: any change to the newest candle, a merge that changes nothing, a candle that fills an empty slot.
- **Rejected:** keeping every revision. A feed that revises constantly would grow the log without bound; older entries are dropped and counted in `revisionsDropped`.
- **Rejected:** carrying revisions across a timeframe switch. A revision is a change to one candle of one timeframe; the log is cleared on a switch.
- **Rejected:** re-arming a timer on every update for the stale check. One timer waits at a time and looks at the time of the last update when it fires, so a burst of 100,000 updates sets one timer.
- **Rejected:** `setTimeout` inside the core as a hard dependency. The core takes a `timers` option (`now`, `set`, `clear`) and only defaults to the global ones, so it still compiles without DOM typings and a Flutter host can pass its own.

## 12. Original feature B: Candle X-ray
- **Chose:** on any timeframe above 1m, a candle can be opened in place to show the 1-minute candles inside it. Its slot widens to 40% of the plot; the 1-minute candles are drawn on the chart's own price scale, so they sit exactly between the parent's high and low (framed with two dashed lines); missing minutes are hatched; H and L mark the first minute that reached each extreme. The readout answers the question the candle hides: "High 101.80 at 14:47, low 100.90 at 14:12: the low came first. 58/60 min." If the opened candle is the live one, new updates appear inside it as they arrive.
- **Why (evidence, [RESEARCH.md](RESEARCH.md) section 3):** TradingView built intrabar inspection only for strategy backtests ([Bar Magnifier](https://www.tradingview.com/support/solutions/43000669285-what-is-bar-magnifier-backtesting-mode/)); Lightweight Charts users push 1-minute data into higher timeframes by hand ([#1624](https://github.com/tradingview/lightweight-charts/issues/1624), [#2069](https://github.com/tradingview/lightweight-charts/issues/2069)); switching timeframe to look costs them their view ([#1875](https://github.com/tradingview/lightweight-charts/issues/1875)). Nobody asks for it by name, so it is pitched as "see inside without switching", not as a requested feature.
- **Gesture:** double click, or double tap on touch; again, or Escape, or `setXray(null)` closes it. On 1m, where there is nothing to open, double click keeps its old meaning (back to the newest candle; so does the End key on every timeframe).
- **Rejected gesture, long press:** it is already the touch crosshair.
- **Rejected gesture, single click or tap:** a click is the start of a pan, and a tap already shows the candle's readout.
- **The chart never fetches:** the host passes `loadDetail(seriesId, from, to) => Promise<Candle[]>` (`from` inclusive, `to` exclusive, UNIX seconds). The demo answers it from `/api/candles?interval=1min&from=&to=`. An empty answer shows `detailUnavailableText` (default "1-minute detail is kept for 2 days", the server's retention, decision 6); a rejected promise shows "1-minute detail could not be loaded". Minutes the chart already built from live updates are kept over loaded ones.
- **Only the drawing changes, not the view:** opening bends x in the scene builder (`lib/core/xray.ts`): the opened slot is stretched and both sides are squeezed by one factor, so the plot's two edges do not move and the opened slot always covers where the candle was (the cursor stays on it). `visibleRange` and `barSpacing` are untouched, which is why `setXray(null)` restores the previous picture exactly, with nothing saved or restored.
- **Rejected:** zooming the real view into the candle and back. Restoring would fight any pan, zoom or new candle that happened meanwhile.
- **Rejected:** a separate price scale for the detail. It would fill the slot better but the path would no longer line up with the parent's high and low, which is the point.
- **Late answers:** every `loadDetail` call gets a number; an answer is used only if its number is still the latest and the chart is not destroyed. A test destroys the chart with a load pending, then resolves and rejects it.
- **Cost:** one X-ray at a time, first series only. The loading bar does not move: the scene is a pure function of state, and a moving bar would need frames while nothing changes (decision 9).

## 13. Built, but not claimed as original: a view that holds still (C), health counters and cleanup proof (E)
- **Chose:** C is decision 7 plus the timeframe switch that keeps the time under the cursor. E is the counters in `getState()`, the harness, the `destroy()` test and the soak test.
- **Why not claimed:** C answers Lightweight Charts [#1875](https://github.com/tradingview/lightweight-charts/issues/1875), [#998](https://github.com/tradingview/lightweight-charts/issues/998), [#1521](https://github.com/tradingview/lightweight-charts/issues/1521), but it is the expected behaviour done properly, not a new idea. E answers the memory reports (Highcharts [#22632](https://github.com/highcharts/highcharts/issues/22632), [#21392](https://github.com/highcharts/highcharts/issues/21392); ECharts [#20151](https://github.com/apache/echarts/issues/20151); amCharts [#2039](https://github.com/amcharts/amcharts5/issues/2039)) with proof rather than a feature.

## 14. Left out
- **Indicator panes:** the most-discussed request found (Lightweight Charts [#50](https://github.com/tradingview/lightweight-charts/issues/50)), but Lightweight Charts v5 and TradingView have them now. Breadth, not depth.
- **Time-zone lens:** real pain ([time-zones docs](https://tradingview.github.io/lightweight-charts/docs/time-zones), [#1910](https://github.com/tradingview/lightweight-charts/issues/1910)), but TradingView's app has it, daylight-saving edges are a risk in one day, and the demo feed trades around the clock so it would barely show.
- **Drawing tools, WebGL:** canvas 2D on the visible slice is enough at these data sizes.
- **Automatic data grouping:** grouping by surprise is itself a reported problem (Highcharts [#23853](https://github.com/highcharts/highcharts/issues/23853)). The timeframe stays explicit.

## 15. The server sends a closed candle's final state
- **Chose:** the WebSocket hub keeps pending candles per symbol, interval and candle time, so a frame that spans a minute boundary carries the closed candle's last state and then the new candle.
- **Why:** it kept only the newest candle per series, so the last tick of a minute could be lost in the browser when the next minute started inside the same 33 ms frame. With revisions drawn, a browser candle that silently differs from the server's is exactly the fault the feature exists to expose.

## 16. Live feed silent for 5 minutes: replay, labelled, until live returns
- **Chose:** the server wraps the live feed (`src/feed/fallback.ts`). No live tick for 5 minutes: it clears its candles, replays a recording and reports mode `replay`, so the pill says REPLAY. The live client is never stopped; its first tick ends the replay, candles are rebuilt from REST and the pill says LIVE.
- **Why:** judges open the demo during a week when nobody can touch the server. A dead chart with a red pill shows nothing; a replay shows everything except real prices, and says so.
- **Rejected:** keeping live candles and appending replayed ticks to them. Yesterday's prices next to today's would be a chart that lies; the store is cleared on every switch instead, and open pages reload their history.
- **Rejected:** deciding by connection state. A socket can be open and answer heartbeats while sending no prices; "no tick" covers rejection, disconnection and silence with one rule.
- **Cost:** a symbol that really does not trade for 5 minutes (a closed market) would also trigger it; the demo's symbol trades all week. During a replay, timeframes above 1m get synthetic history before the replayed minutes.
