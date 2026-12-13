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
