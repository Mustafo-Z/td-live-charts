# Notes

Every time something breaks, append an entry: what broke, the fix, and the general rule.

<!-- Format:
## YYYY-MM-DD HH:MM  short title
- Broke:
- Fix:
- Rule:
-->

## 2026-12-13 13:25  First history load knocked the chart off the live edge
- Broke: `setHistory` clamped the view before the chart had a size; with a plot width of 1 px the clamp pulled the right edge behind the newest candle, so the chart stopped following live data. Three tests caught it.
- Fix: no clamp until the chart has been sized (`lib/core/chart.ts`, `#clamp`).
- Rule: view maths that depends on the size must do nothing while the size is unknown.

## 2026-12-13 13:40  Production served the old demo.js after a deploy
- Broke: the CDN in front of the mini rewrites `cache-control` on .js and .css to `max-age=14400`, so a browser that had loaded M1 kept running M1's script for up to 4 hours. HTML is not cached.
- Fix: the build adds a content hash to every asset URL in the HTML (`scripts/build.mjs`).
- Rule: after a deploy, check that the browser runs the new code, not only that the server serves it.

## 2026-12-13 13:56  The pill said STALE during normal running
- Broke: LIVE -> STALE 5s -> LIVE within 25 s in production. BTC/USD ticks come in bursts; 5 quiet seconds are normal, and "no update for 5 s" cannot tell a quiet market from a dead feed.
- Fix: the server heartbeats every 2 s with the time of its last upstream tick; STALE needs 15 s of upstream silence, RECONNECTING 6 s of server silence (DECISIONS.md 17). Afterwards, 90 s of watching production: the pill stayed LIVE through a 7.1 s gap between chart updates.
- Rule: a threshold on silence needs to know whose silence it is. Measure the feed's normal rhythm before choosing one.

## 2026-12-13 13:56  First load: requests in a row, each paying the network round trip
- Broke: the first candle needed four round trips one after another: HTML, demo.js, /api/symbols, then the WebSocket had to open before /api/candles even started. The server answers in 1-7 ms; each round trip costs 0.4-1.1 s on the network path.
- Fix: `<link rel="preload" as="fetch">` for the default candles URL, so it leaves with the CSS and the script; the script reuses that response (one candles request in the network log, not two); the WebSocket opens at the same time and its updates wait for the history; /api/symbols only fills the menu; the chart frame with "Loading history..." is drawn on the first frame.
- Measured: Chrome over DevTools protocol, 390x844 phone viewport with touch, cache disabled, 5 runs each against production, from my VM (round trip about 0.4 s). Time from navigation start to the first frame with candles.
  - Before (commit 4b394cc): median 2,424 ms (2,391 to 2,628). /api/candles started at about 1,900 ms.
  - After (commit 39c1e70): median 1,054 ms (1,039 to 1,341). /api/candles starts at about 410 ms, with the CSS and the script.
  - The page's own stats strip read 1,010 to 1,279 ms on the same runs ("first candle"), and "timeframe switch" 437 to 445 ms (1m to 1D, one round trip).
  - On the path where each round trip costs 0.5-1.1 s (4.3 s before), expect about three round trips less; I did not measure from there.
- Rule: count the round trips that happen in a row, not the server time. Anything the page will certainly need goes in the HTML.

## 2026-12-13 13:56  Cloudflare and the page
- Checked: `Cache-Control: no-cache, no-transform` on every HTML page. Before the deploy the HTML served for `/` contained one line matching `cloudflare|cdn-cgi` (I counted it and did not save it). After: none in the HTML (curl with a desktop and an iPhone user agent, 4 fetches) and no script or request to cloudflareinsights.com or /cdn-cgi/ in Chrome, desktop and phone size, on `/` and on the harness.
- Not known: whether the header did it or the injection is sampled or set per visitor. The zone settings are not visible from here.

## 2026-12-13 14:35  Timeframe switch: one round trip after every click
- Broke: every switch waited for one /api/candles request after the click. The server answers in a few ms; the network path costs 0.5 s from my VM and about 1 s from the phone.
- Fix: the feed adapter keeps a visited timeframe's history for 2 minutes and shows it at once, then refetches from its last complete candle with `merge: true`; the request for a timeframe starts when the pointer or the focus reaches its button (DECISIONS.md 22). Only that timeframe is requested, never all six.
- Measured: the page's own "timeframe switch" number (click to the first frame on the new timeframe), production, Chrome over DevTools protocol from my VM, 1280x720, sequence 1m -> 1h -> 1m -> 1h -> 1m.

  | Switch | Before (7a3a4f2) | After, pointer on the button 250 ms before the click | After, click with no hover |
  |---|---|---|---|
  | 1m -> 1h, first visit | 550 to 554 ms | 270 to 423 ms | 522 ms |
  | 1h -> 1m, back | 814 to 829 ms | 5 ms | 9 ms |
  | 1m -> 1h, second visit | 727 to 731 ms | 4 to 10 ms | 9 ms |
  | 1h -> 1m, back again | 808 to 833 ms | 6 to 16 ms | 15 ms |

  Three runs after, two before. Revisions logged by the refetches: 0.
- From the owner's phone and desktop, before: 2,018 ms (1m -> 1h, desktop HUD) and 906 to 946 ms (phone). I cannot measure "after" from there. A phone has no hover, so expect the "click with no hover" column: the first visit still costs one round trip, every return within 2 minutes costs none.
- Each return makes two small requests afterwards (the timeframe since its last complete candle, and the 1-minute candles since then). They do not delay the picture.
- Rule: a number the user waits for should not include a request whose answer the page already had.

## 2026-12-13 14:35  Mobile pass at 375x812
Chrome, emulated touch (`Emulation.setTouchEmulationEnabled`, device scale 3), input sent as real touch events over the DevTools protocol, not as synthetic JS events. Run on the local replay build and again on production after the deploy. The owner repeated the list on a real Android phone (Chrome): all passed.
- Header: was 150 px high (5 rows). Fixed: pill and links share a row, the hint goes last in smaller type. Now 109 px. No horizontal scroll (page width 375).
- Stats strip: was 122 px (4 rows). Fixed: tighter gaps, 11 px type. Now 57 px. The chart went from 540 to 646 px high.
- One-finger pan: 120 px drag moved the view 15 candles, bar spacing unchanged, following turned off.
- Pinch: fingers 60 px apart moved to 188 px apart, bar spacing 8 -> 25.
- Long press (700 ms): crosshair and OHLC readout appear and follow the finger.
- Latest button: appears after the pan, a tap returns to the newest candle.
- Double tap on a 1h candle: X-ray opens with 60/60 minutes, the view is unchanged; a second double tap closes it.
- X-ray on the phone, found and fixed: with the scale fitted to the candle, its high was drawn under the legend and the two-line readout. The high now sits at least 84 px below the top of the plot (DECISIONS.md 21).
- Harness: header was 148 px and footer 164 px. Fixed the same way: 107 and 109 px, chart 499 -> 595 px. Late tick and 5 min gap show the ghost and the hatch. No horizontal scroll.
- Not checked in emulation: timeframe buttons are 32 px high, under the 44 px usually recommended for touch. They worked on the owner's phone; I left them.
- Not done: two-finger pan while pinching, landscape.
