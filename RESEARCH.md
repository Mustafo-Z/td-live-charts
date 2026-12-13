# Research: what users value, where they hit friction, what we build

Time-boxed to 30 minutes on 13 Dec 2026. Every link in section 2 was opened; issue numbers, states and comment counts were read from the GitHub API that day. LWC = TradingView Lightweight Charts v5.4.

## 1. Benchmark

| What users value | TradingView / LWC | Highcharts Stock | amCharts 5 | ECharts | uPlot | D3 |
|---|---|---|---|---|---|---|
| Real-time updates | `update()` edits last bar or appends; older bars need `historicalUpdate`, documented as slower | `addPoint`; listener leak on redraw ([#21392](https://github.com/highcharts/highcharts/issues/21392)) | `updateData` is new; full indicator recalc per tick ([#2010](https://github.com/amcharts/amcharts5/issues/2010)) | re-`setOption`; memory grows ([#20151](https://github.com/apache/echarts/issues/20151)) | `setData()` whole arrays; fast, no partial update | you write the loop |
| Pan/zoom feel | smooth, kinetic; view jumps on `setData` ([#1875](https://github.com/tradingview/lightweight-charts/issues/1875)) | navigator + range buttons; ordinal panning bugs ([#16068](https://github.com/highcharts/highcharts/issues/16068)) | scrollbar + pan, smooth | `dataZoom`, solid | drag-to-zoom only; pan still an open request ([#318](https://github.com/leeoniya/uPlot/issues/318)) | `d3-zoom` gives a transform; rest DIY |
| Crosshair / inspection | crosshair + axis labels; OHLC legend and cross-chart sync are DIY ([#1608](https://github.com/tradingview/lightweight-charts/issues/1608)) | rich shared tooltip | XYCursor + tooltips | `axisPointer` + tooltip, strong | cursor + legend values | DIY (bisector) |
| Timeframe switching | none: aggregate yourself, then `setData` ([#2069](https://github.com/tradingview/lightweight-charts/issues/2069)) | automatic `dataGrouping`, on by default; surprises ([#23853](https://github.com/highcharts/highcharts/issues/23853)) | automatic `groupData` | none | none, by design ("no aggregation", README) | `d3.rollup`, DIY |
| Gaps / missing data | index axis squeezes gaps out ([#1426](https://github.com/tradingview/lightweight-charts/issues/1426)) | `ordinal: true` by default hides gaps ([docs](https://api.highcharts.com/highstock/xAxis.ordinal)) | true time axis; gaps via `connect: false` | category axis squeezes, time axis keeps | nulls make gaps; edge cases ([#1109](https://github.com/leeoniya/uPlot/issues/1109)) | `line.defined()` |
| Mobile / touch | built-in pan + pinch | `pinchType` | built-in | built-in via `dataZoom` | not in core; demo plugin with bugs ([#478](https://github.com/leeoniya/uPlot/issues/478)) | `d3-zoom` handles touch |
| API and cleanup | small typed API, `remove()` | huge option tree; leaks on redraw ([#22632](https://github.com/highcharts/highcharts/issues/22632)) | `root.dispose()`; leak in live use ([#2039](https://github.com/amcharts/amcharts5/issues/2039)) | declarative option object, `dispose()` | lean API + hooks, `destroy()` | no chart API: you design it |
| Bundle size (min) | 195 KB (61 KB gz)¹ | 413 KB² | 625 KB² | 1000 KB² | 47.9 KB² | 274 KB full (90 KB gz)¹ |
| Many bars | canvas, draws visible range | SVG; needs Boost module; 416 ms / 97 MB² | 1601 ms / 147 MB² | canvas; 148 ms / 17 MB² | fastest: 51 ms / 21 MB² | SVG node per bar; canvas is DIY |

¹ Measured from unpkg today (LWC 5.4.0, d3 7.9.2). ² From [uPlot's own benchmark](https://github.com/leeoniya/uPlot#performance): size, then JS time / peak heap for the same dataset (Highcharts v10 core, amCharts 5.3, ECharts 5.4; older versions, run by a competitor: indicative only).

**Takeaway.** Nobody gets all of: true time axis with visible gaps, aggregation in the library, a view that holds still under live data, and clean disposal. LWC comes closest on feel and size but gives up gaps and aggregation by design.

## 2. Top 8 friction points

Ranked by number of separate verified reports across tools, then comment volume. This is a 30-minute sample, not a survey.

1. **Missing data is hidden or drawn wrong.** Gaps squeezed out by index/ordinal axes, or bridged by lines. LWC [#1426](https://github.com/tradingview/lightweight-charts/issues/1426) (TimeScale not regular with gaps), [#699](https://github.com/tradingview/lightweight-charts/issues/699) (lines connect across gaps, open since 2021, 13 comments), [#1288](https://github.com/tradingview/lightweight-charts/issues/1288) (missing candles); Highcharts [#13516](https://github.com/highcharts/highcharts/issues/13516) (`gapSize` vs `ordinal` confusing), [ordinal docs](https://api.highcharts.com/highstock/xAxis.ordinal); uPlot [#1109](https://github.com/leeoniya/uPlot/issues/1109) (17 comments).
2. **Memory grows during long live sessions.** Highcharts [#22632](https://github.com/highcharts/highcharts/issues/22632) (14 comments), [#21392](https://github.com/highcharts/highcharts/issues/21392) (open), [#19345](https://github.com/highcharts/highcharts/issues/19345) (browser freezes after 10 min of 500 ms updates); ECharts [#20151](https://github.com/apache/echarts/issues/20151) (reproduced on ECharts' own dynamic-data example, 16 comments), [#19280](https://github.com/apache/echarts/issues/19280); amCharts [#2039](https://github.com/amcharts/amcharts5/issues/2039).
3. **Timeframes are left to the user, or grouped by surprise.** LWC [#1624](https://github.com/tradingview/lightweight-charts/issues/1624) (live ticks on a daily chart), [#2069](https://github.com/tradingview/lightweight-charts/issues/2069) (a 1min time on a 5min chart returns null); Highcharts [#23853](https://github.com/highcharts/highcharts/issues/23853) (indicators computed on ungrouped data), [#16068](https://github.com/highcharts/highcharts/issues/16068) (panning fires data grouping); uPlot README lists aggregation as a non-feature.
4. **New data moves the user's view.** LWC [#1875](https://github.com/tradingview/lightweight-charts/issues/1875) (`setData` makes the visible range jump, open), [#998](https://github.com/tradingview/lightweight-charts/issues/998) (zooming while data loads changes the range), [#1521](https://github.com/tradingview/lightweight-charts/issues/1521) (adding bars while scrolling makes the time scale jump).
5. **No separate indicator panes.** LWC [#50](https://github.com/tradingview/lightweight-charts/issues/50): 160 comments, the most-discussed thread we found. Since shipped in LWC v5.
6. **Out-of-order or late updates are rejected.** LWC [#592](https://github.com/tradingview/lightweight-charts/issues/592): "the data comes through the websocket and I cannot change it", and the error crashed the page. v5 added `historicalUpdate`, documented as slower ([ISeriesApi docs](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi)).
7. **Time zones.** LWC docs: "does not natively support time zones" ([Time zones](https://tradingview.github.io/lightweight-charts/docs/time-zones)); [#1910](https://github.com/tradingview/lightweight-charts/issues/1910).
8. **History changes silently ("repainting").** TradingView's [Repainting](https://www.tradingview.com/pine-script-docs/concepts/repainting/) docs estimate that over 95% of indicators repaint, and name data-feed revisions from the provider as an unavoidable cause. The chart never shows which bars changed.

Also seen, not ranked: uPlot touch and pan ([#478](https://github.com/leeoniya/uPlot/issues/478), [#318](https://github.com/leeoniya/uPlot/issues/318)).

## 3. Five candidate features

All of them run on our core: pure-TS store, slot-based time axis, 1min aggregation in core, a scene builder, a canvas renderer.

**A. Honest data.** *Pain:* gaps hidden (#1 above), late data rejected or silently merged (#6), history changes unseen (#8). *Evidence:* LWC #1426, #699, #1288; Highcharts #13516; uPlot #1109; LWC #592; TradingView Repainting docs. *On our core:* empty slots already exist, so the scene builder shades them and labels "3 min missing". The store already merges late ticks by time; on a candle that is already closed, it records a revision (previous OHLC, time) and counts it. The scene builder draws a ghost outline of the old candle plus a marker; the readout shows "close 101.2 → 101.5, revised 14:03:12". The feed adapter tracks the last tick time, and the core shows a STALE pill when it is older than 3 intervals. *Cost:* 4 h. *Demo:* click "late tick" in the harness: a closed candle gets a ghost outline and the readout shows before → after. Unplug the feed: "STALE 9s".

**B. Candle X-ray.** *Pain:* OHLC hides the path (did the high come before the low?). Finding out means switching timeframe, which resets the view (#3, #4). *Evidence:* TradingView built intrabar inspection ([Bar Magnifier](https://www.tradingview.com/support/solutions/43000669285-what-is-bar-magnifier-backtesting-mode/)), but only for strategy backtests; LWC #1624 and #2069 show users pushing 1min data into higher timeframes by hand; #1875 shows the cost of switching. *On our core:* aggregation already keeps the 1min base series. Each aggregated slot maps to an index range in it, so press-and-hold sets `xray: slotTime` in view state. The scene builder widens that slot and draws its 1min candles inside, neighbours compressed, scales unchanged. It shows "52/60 min" when minutes are missing, which ties it to A. *Cost:* 5 h. *Demo:* on 1h, hold a long-wick candle: it opens into 60 one-minute candles showing the spike was minute 47 and came straight back. Release: same view.

**C. A view that holds still.** *Pain:* #4. *Evidence:* LWC #1875, #998, #1521. *On our core:* view state anchors on time, not bar index, plus a follow flag. Appends only scroll the view in follow mode, and a timeframe switch maps the anchor time to the new slot. *Cost:* 2 h. *Demo:* zoom into an hour ago while ticks stream: nothing moves. Switch 1m → 1h: the same moment stays under the cursor.

**D. Time-zone lens.** *Pain:* #7. *Evidence:* LWC time-zones docs, #1910. *On our core:* axis labels and the boundaries of 4h and 1D slots come from an offset function, so a daily candle in New York time has different OHLC than one in UTC. *Cost:* 3 h, mostly DST edge cases. *Demo:* toggle UTC → New York: labels shift and daily candles re-bucket.

**E. Health HUD and soak proof.** *Pain:* #2. *Evidence:* Highcharts #22632, #21392, #19345; ECharts #20151; amCharts #2039. *On our core:* `getState().stats` (applied, duplicates, merged out of order, dropped, gaps, revisions, render ms), a headless soak test (1M updates, store size bounded), and the destroy() test. *Cost:* 2 h. *Demo:* HUD reads "21,600 updates, heap flat"; after destroy(): 0 listeners, 0 timers.

## 4. Pick: A (Honest data) + B (Candle X-ray)

**Checking your two against the evidence.**
- *Honest data* survives, with one cut. Gaps have the strongest evidence of anything we found (6 reports across 3 tools), and revisions are backed by TradingView's own docs. The stale feed has **no user report** in our sample, so it stays as a 30-minute byproduct of the reconnect logic and is not claimed as research-backed.
- *Candle X-ray* survives, with weaker evidence. Nobody asks for it by name. The case: TradingView built the same idea for backtests only, users force 1min data into higher timeframes by hand, and switching timeframe costs them their view. Pitch it as "see inside without switching", not as "users asked for this".

**Why these two.** Both come straight from decisions we already made: the slot axis gives A its gaps for free, and 1min aggregation in core gives B its data for free. The same features are hard on LWC, whose index axis squeezes gaps out and which has no base series. They also fit together: X-ray shows the missing minutes inside a candle, and Honest data marks which minutes changed. Total about 9 h.

**Building but not claiming as original.** C is the M2 mechanic ("timeframe switch keeps the time under the cursor"). E folds into the M3 harness and the destroy() test.

**Leaving out.**
- **Indicator panes:** the most-discussed request (#50), but LWC v5 and TradingView now have them. Breadth, not depth.
- **Time-zone lens (D):** real pain, but TradingView's app already has it, DST is a risk, and our demo feed trades 24/7, so it barely shows.
- **Drawing tools, WebGL:** clutter for this brief; canvas 2D on the visible slice is enough for our data sizes (see uPlot's numbers).
- **Automatic data grouping, Highcharts style:** grouping by surprise is a friction point (#23853). Our timeframe stays explicit.
