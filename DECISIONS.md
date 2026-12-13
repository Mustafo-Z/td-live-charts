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
- **Gesture:** double click, or double tap on touch; again, or Escape, or `setXray(null)` closes it. On 1m there is nothing to open and the gesture does nothing (decision 19).
- **Rejected gesture, long press:** it is already the touch crosshair.
- **Rejected gesture, single click or tap:** a click is the start of a pan, and a tap already shows the candle's readout.
- **The chart never fetches:** the host passes `loadDetail(seriesId, from, to) => Promise<Candle[]>` (`from` inclusive, `to` exclusive, UNIX seconds). The demo answers it from `/api/candles?interval=1min&from=&to=`. A candle that begins before `detailFrom()` (default: 2 days ago, the server's retention, decision 6) is not opened at all (decision 18). An empty answer closes the candle again and the readout shows `detailUnavailableText` ("1-minute detail is kept for 2 days"); a rejected promise does the same with "1-minute detail could not be loaded". Minutes the chart already built from live updates are kept over loaded ones.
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

## 17. STALE means the upstream is silent; RECONNECTING means the server is
- **What happened:** in production the pill went LIVE, STALE 5s, LIVE within 25 seconds of normal running. BTC/USD ticks arrive in bursts, and 5 quiet seconds are ordinary. The first rule (decision 11: no `update()` for 5 s) could not tell a quiet market from a dead feed, because both look like "no message".
- **Chose:** the server sends every browser a heartbeat every 2 s (its status message) carrying `last_tick` and `silent_ms`: when its upstream last delivered a tick, and how long ago that was on the server's clock. The feed adapter passes `silent_ms` to `chart.heartbeat()`. The chart is stale when the upstream has had no data for `staleAfterMs`, default 15 s, counted from the newer of the last `update()` and the last tick a heartbeat reported. Separately, the adapter treats 6 s without any message (three missed heartbeats) as a dead connection: it closes the socket, reports `reconnecting` and reconnects with backoff.
- **So the pill reads:** LIVE while heartbeats arrive and the last tick is under 15 s old; STALE Ns when heartbeats arrive but the tick is older; RECONNECTING when nothing arrives. After 5 minutes of upstream silence the server falls back to REPLAY (decision 16).
- **Why 15 s:** the number came with the bug report: three times the 5 quiet seconds that tripped the old rule. I have not measured the longest quiet gap BTC/USD produces, so it is an option, and another symbol or feed can set its own (the harness, which ticks four times a second, sets 5 s).
- **Why `silent_ms` and not a timestamp:** the browser's clock and the server's can differ by seconds. A duration measured on one clock is right on any other.
- **Rejected:** only raising the 5 s to 15 s. It hides the false alarm on BTC but still cannot tell quiet from dead, and a page whose server died would say STALE (a data problem) when the truth is a connection problem.
- **Rejected:** deciding staleness on the server and sending a flag. The threshold is a display choice; the chart option stays the one place it is set, and a host without heartbeats still gets the `update()`-only rule.
- **Rejected:** WebSocket ping/pong for the 6 s check. Browsers do not expose pong, and a proxy can answer pings for a dead origin; an application message that carries data cannot be faked that way.
- **Tests:** `test/honest.test.ts` (a 7 s quiet gap is not stale; heartbeats with a growing `silent_ms` are), `test/feed.test.ts` (7 s of upstream silence with heartbeats: neither STALE nor RECONNECTING; 6 s without heartbeats: RECONNECTING, not STALE).
- **Cost:** one more public method (`heartbeat`), and a status message every 2 s per browser (about 150 bytes).

## 18. A candle older than the 1-minute detail kept is not opened
- **Chose:** `setXray` returns false for a candle that begins before `detailFrom()` (default: 2 days before now, the demo server's 3,000 minutes), nothing widens, `loadDetail` is not called, and the readout shows "1-minute detail is kept for 2 days" until the view moves. If the host does answer with nothing, or fails, the opened candle closes again with the same kind of line.
- **Why:** the first version opened the candle and hatched the whole slot. In this chart hatch means data that should exist and does not (decision 11). Detail that was never kept is not missing data, and a large hatched block on a perfectly good daily candle says the opposite of the truth. One mark, one meaning.
- **How the chart knows:** a new option, `detailFrom`, rather than waiting for `loadDetail` to come back empty. The answer is known before asking, so the candle never opens, there is no flash of a widened slot, and no request is made. I also kept the empty-answer path, because a host's real retention can be shorter than what it declared.
- **Also changed:** while detail is loading, no minute is hatched. Until the answer arrives nothing is known to be missing.
- **Rejected:** opening it with a message inside the slot. It still moves every other candle to show nothing.
- **Cost:** `XrayState.status` lost `unavailable` and `failed`; it is now `loading` or `ready`. A candle that straddles the boundary (begins before it, ends after) is refused even though some of its minutes exist.

## 19. Double click means X-ray everywhere; "Latest" is a button
- **Chose:** double click or double tap opens or closes a candle and does nothing else, on every timeframe. Going back to the newest candle is a "Latest →" button at the bottom right of the plot, drawn only while the view is not following, plus the `End` key.
- **Why:** M2 used double click for "back to the newest candle"; B took the gesture above 1m and left the old meaning on 1m. One gesture then did two unrelated things depending on the timeframe, and a user who learned it on 1h would lose their place by trying it on 1m. The button is the pattern TradingView users already know, and it is visible exactly when it is useful, where a gesture has to be discovered.
- **Where it lives:** in the scene, as two draw commands, with the hit test in the core (`press(x, y)`). So it works in every host of the library, headless tests can press it, and a Flutter port gets it without new code. `destroy()` has nothing extra to remove.
- **Rejected:** an HTML button in the demo page. Every other page that embeds the chart would have to build its own.
- **Rejected:** a DOM button created by `lib/canvas`. It would be reachable by Tab, which is better for accessibility, but it is a second element to position, style, theme and clean up, and the headless chart would not have it. The `End` key covers the keyboard, and the canvas label names it.
- **Cost:** on 1m a double click now does nothing visible. The button is not announced by a screen reader.

## 20. A tick is a duplicate only if it repeats the tick before it
- **Chose:** an update is counted as `duplicate` and ignored when its time and price both equal those of the previous update for that series. Nothing further back is compared.
- **Why:** Twelve Data's tick timestamps are whole minutes on the feed we recorded. Inside one minute, every tick carries the same time, and a price that trades, moves away and trades again produces the same (time, price) pair twice. Those are two real trades. A check against every tick of the minute would drop the second one, and when it is the last tick of the minute the candle would close at the wrong price.
- **What it still catches:** a feed that repeats its last message, which is the repeat we saw in practice.
- **Resending a batch is safe only when every tick has its own timestamp.** Then every resent tick is at or behind the newest one and can only touch a high or low that already contains it, so every candle is left as it was (`test/public-api.test.ts`, distinct timestamps only).
- **With shared timestamps it is not safe**, and Twelve Data's are whole minutes. A resent tick cannot be told from a new trade at that time, so it becomes the close again. A full resend walks each candle's close back through the minute's prices: a closed candle's close changes for a moment and revisions are logged for changes that net to nothing. A partial resend can leave the close wrong until the next tick.
- **What would fix it:** a sequence number or trade id on each tick. The feed sends neither, and nothing in (time, price) separates a resend from new trades.
- **Why the demo is not affected:** the server never forwards ticks to a browser. It sends finished candles, and a candle sent twice is the same candle.
- **Rejected:** a set of seen (time, price) pairs per candle. It is more memory per candle and it is wrong for the reason above: it would stop the resend and drop real trades with it.
- **Cost:** a host that feeds raw ticks sharing timestamps and resends them after a reconnect gets wrong closes for a while and revisions it did not earn. `docs/UPDATE-RULES.md` says so and says what to send instead.

## 21. An opened candle owns the price scale
- **Chose:** while a candle is open (X-ray), the price scale fits that candle: its low and high plus 10% of its span on each side. Closing it brings back the normal range of everything visible. Nothing is stored, the range is worked out for each frame from whether a candle is open.
- **Why:** on 1h, one hour of BTC/USD spanned about 230 while the screen spanned about 3,500. On the screen's scale the sixty minutes were a row of dots 7% of the plot high, and the feature exists to read them.
- **One scale, not two:** the neighbours are drawn on the same fitted scale, so the minutes line up with the parent's high and low lines and the axis labels are true for everything on screen. Neighbours far from the opened candle's prices run off the top or bottom; they were already squeezed aside.
- **More room at the top:** the high sits at least 84 px below the top of the plot, so it is not drawn under the legend and the readout that describe it. On a tall plot that is the 10%; on a short one it is more.
- **Rejected:** a second price scale inside the slot. Two scales side by side make the same height mean two prices.
- **Cost:** the axis labels can get wider or narrower when the scale changes, so the plot's left edge moves by a few pixels while a candle is open. The right edge, the bar spacing and the stored view do not change, and closing restores the picture exactly (tested).

## 22. Timeframe switch: keep what was visited for 2 minutes, start on hover; do not fetch everything
- **Chose:** the feed adapter keeps each timeframe's history for 2 minutes after fetching it (`historyTtlMs`). Switching back shows it at once, then asks only for candles from its last complete one on and merges them. `feed.prefetch(timeframe)` starts the request early; the demo calls it when the pointer or the keyboard focus reaches a timeframe button.
- **Why:** the server answers in a few ms and the network path costs up to about 1 s per request, so the only way to make a switch faster is to not wait for a request after the click.
- **The last kept candle is left out** when the kept history is shown. It was still forming when it was fetched; shown as it was and then corrected by the refresh, it would be logged as a revision of a closed candle. It comes back with the refresh.
- **Rejected:** fetching all six timeframes at load. Measured on production for BTC/USD: 10.1 to 11.6 kB gzipped per timeframe above 1m (500 candles each; 1m is 18.8 kB), so 54.6 kB more on every page load, as five more requests, for switches most visitors never make, and the README promises one timeframe at a time. It would also only help the first switch; the second is already covered by the kept copy.
- **Cost:** on touch there is no hover, so the first visit to a timeframe still waits one round trip. Up to six histories (about 6 x 500 candles as objects) are held for up to 2 minutes; they are dropped on the next fetch after that and when the feed closes.
