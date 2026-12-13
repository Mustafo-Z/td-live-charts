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
