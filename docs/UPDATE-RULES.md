# Update rules

What the chart does with every tick or candle passed to `update(id, tickOrCandle)`.
Each call returns one of the results below, the `update` event carries it, and
`getState().series[id].counters` counts them. Code: `lib/core/store.ts`. Tests:
`test/core-store.test.ts`, one test per rule.

The same rules as data, for a port to any language:
[test/vectors/update-rules.json](../test/vectors/update-rules.json), 42 cases, run by
`test/vectors.test.ts` through the public API.

A tick is `{ time, price }`; a candle is `{ time, open, high, low, close }`. `time`
is UNIX seconds. An update belongs to the interval `floor(time / interval) * interval`.

| The update is for...                                   | Result      | What happens |
|--------------------------------------------------------|-------------|--------------|
| the same interval as the last candle                   | `updated`   | The last candle is updated in place. |
| a newer interval than the last candle                  | `appended`  | A new candle is added at the end. |
| an older interval that has a candle                    | `merged`    | That candle is updated by time. No candle moves. |
| an older interval that has no candle (it was a gap)    | `inserted`  | A candle is inserted at its place in time order. |
| the same thing again                                   | `duplicate` | Ignored and counted. |
| an interval older than the kept window                 | `dropped`   | Ignored and counted. |
| a non-finite time or price, or a time after 2100       | `invalid`   | Ignored and counted, in `setHistory` too. A time after 2100 is nearly always milliseconds passed as seconds. |

Details:

- **Tick into a candle.** High and low widen. The close changes only if the tick's
  time is not older than the tick that set the current close, so a late tick can
  widen an old candle but cannot move its close. Ticks with the same timestamp
  are applied in arrival order (the feed's timestamps are sometimes whole minutes).
- **Resent ticks.** Safe when every tick has its own timestamp. When ticks share
  one, a resent tick cannot be told from a new trade at that time: it becomes the
  close again, and if that changes a closed candle the change is logged as a
  revision. A source that resends should send whole candles (our server does) or
  a sequence number.
- **Candle into a candle.** A candle from the source replaces the stored candle for
  its interval.
- **Duplicate.** For ticks: the same time and price as the previous tick (the
  feed repeats its last message). For candles: all four prices equal the stored candle.
- **Kept window.** A series keeps at most `maxCandles` candles (default 5,000).
  When it is full the oldest are removed, and from then on nothing older than the
  first kept candle is accepted.
- **Missing intervals.** An interval with no data keeps its slot on the time axis
  and is drawn as an empty band; candles are never moved together to hide it.
  `getState().series[id].gaps` reports `{ count, ranges: [{ from, to }] }`
  (the first 50 ranges).
- **Higher timeframes.** Live updates are always at the base interval (1 minute).
  When 5m, 15m, 1h, 4h or 1D is shown, the candle for the current interval is
  the history candle for it combined with the 1-minute candles inside it:
  history's open, the widest high and low, the newest close.
- **Reconnect.** The feed adapter refetches history from the last candle on and
  passes it with `{ merge: true }`: each candle goes through the rules above, so
  nothing is duplicated. Data changes never move the view unless it is on the
  live edge, so the user's zoom and pan survive.
- **No layout jump.** An update never changes the width of the plot: the price
  axis keeps the widest width it has had for this view, with two characters to
  spare, so a price that gains a digit (99.6 to 100.4) leaves every candle where
  it was. A new timeframe, series, history or size starts again (DECISIONS.md 23).

## Revisions (honest data)

An update is recorded as a revision when all of these hold:

1. its candle is older than the newest candle shown (the candle has closed);
2. that candle already existed;
3. its open, high, low or close is different afterwards.

The record is `{ time, before, after, at, cause }`. `cause` is `late` for a live update and `refetch` for a `setHistory(..., { merge: true })`. The last 500 per series are kept; older ones are dropped and counted. Changing the timeframe clears the log.

Not a revision: any change to the newest candle; a merge that changes nothing; an older update that fills an empty slot (`inserted`).

## Stale

Stale means the upstream has had no data for `staleAfterMs` (default 15,000). Two things count as data: a call to `update()`, whatever its result, and a `heartbeat(silentMs)` that reports a tick more recent than the last one known (the server's heartbeat says how long its upstream has been silent). While stale, `integrity.stale` is true and `stale` fires once a second with the seconds since the last data. An update, or a heartbeat reporting a recent tick, clears it. Loading history does not start the clock. Ticks arrive in bursts, so a quiet gap of a few seconds is normal and is not stale; a test holds a 7 s gap to that.

## Late ticks and the close

A tick becomes a candle's close only if it is not older than the tick that set the close. A candle loaded with `setHistory` is complete unless it is the newest one, so a late tick can widen its high or low but never replaces its close.

## A hole filled later

The demo server fills minutes it missed (a restart, a dropped connection) from Twelve Data's REST history and sends each one as a finished 1-minute candle. To the chart that is an ordinary update for a time with no candle: the result is `inserted`, the missing-interval count goes down and the hatch closes. It is not a revision, because no closed candle changed. On a higher timeframe the minute merges into the candle that contains it (`merged`), which can be a revision if it widens a closed candle. A minute REST does not have is never sent, so it stays hatched.
