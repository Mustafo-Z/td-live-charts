# td-live-charts

Live candle charts on the Twelve Data feed. One TypeScript service: it reads the
Twelve Data WebSocket, builds candles from ticks, and serves them to a browser
chart and a REST API.

Production: https://tdcharts.mziyo.com

## Starting point

The first code commit, "Port practice spike (built 12 Dec) to TypeScript", is a
port of a JavaScript practice spike written on 12 December 2026, the evening
before the hackathon task was published. The spike proved one path against the
Twelve Data feed: WebSocket ticks -> candle store -> browser chart. The port
carries over the feed client, candle store, browser hub and chart page, plus
`data/ticks-2026-12-12.jsonl`, a stream recorded from the live feed that evening
and used for `FEED=replay`. Everything committed after that commit was built on
the day, after the task brief.

## Run

```bash
npm ci
npm run build                 # bundles web/ into dist/
FEED=replay npm start         # recorded ticks, labelled REPLAY
FEED=sim npm start            # random walk, labelled SIM
npm test
```

`FEED=live` needs `TWELVE_DATA_API_KEY` and runs only in production: Twelve Data
allows 3 WebSocket connections per key and a 4th closes the oldest.

Open http://localhost:5197. The API index is at `/api`.

## Layout

```
src/server.ts   wiring: feed -> candle store -> hub, HTTP server
src/feed/       Twelve Data WebSocket client, REST backfill client, replay and sim sources
src/candles/    candle store: every interval built from ticks, out-of-order safe, history merge
src/stream/     browser WebSocket hub: per-client subscriptions, conflated display stream
src/api/        REST API, /openapi.json, /llms.txt
web/            the chart (Vite + lightweight-charts)
test/           node:test, one file per domain
```
