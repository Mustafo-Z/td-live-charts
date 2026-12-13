# td-live-charts core in Dart

The data layer only: the candle store, the update rules and the aggregation of
1-minute data into the shown timeframe. No rendering, no scales, no revision log.

It exists to show that the rules port and how a port is checked. `dart test`
runs [test/vectors/update-rules.json](../../test/vectors/update-rules.json), the
same 42 cases the TypeScript library is tested with, and compares every update
result, the final candles, the counters and the gaps.

```sh
cd ports/dart
dart pub get
dart test        # 43 tests: the 42 cases and one on the file itself
```

Checked with Dart 3.14.3 on Linux: 43 of 43 pass, `dart analyze` reports nothing.

| TypeScript | Dart |
|---|---|
| `lib/core/columns.ts` | `lib/src/columns.dart` (`Float64Array` -> `Float64List`) |
| `lib/core/store.ts` | `lib/src/store.dart` |
| `lib/core/series.ts` | `lib/src/series.dart`, without revisions |

Not ported: the view, the scales, the scene, the painter, X-ray, revisions,
stale. [docs/PORTING.md](../../docs/PORTING.md) says how each would go.
