# Porting the core to Dart and Flutter

This is a guide, not a finished port. It says what moves over unchanged, what
is rewritten, and what the Flutter host has to supply. The claim it rests on can
be checked today: `lib/core/` compiles with no DOM types (`lib/core/tsconfig.json`
has `"lib": ["ES2022"]`), and every test in `test/` drives it in Node with no
browser.

## What the core uses

Only these, all of which Dart has:

| TypeScript in `lib/core/` | Dart |
|---|---|
| `Float64Array` columns (`columns.ts`) | `Float64List` from `dart:typed_data` |
| `Map<number, T>`, `Map<string, T>`, arrays | `Map<int, T>`, `Map<String, T>`, `List<T>` |
| `Math.floor/round/min/max/log10/pow` | `dart:math` and `num` methods |
| `Promise<Candle[]>` (`loadDetail`) | `Future<List<Candle>>` |
| `Timers` option: `now()`, `set(fn, ms)`, `clear(handle)` | `DateTime.now()`, `Timer(Duration, fn)`, `timer.cancel()` |
| string formatting of prices and UTC clock times (`scene.ts`) | `toStringAsFixed`, `DateTime.fromMillisecondsSinceEpoch(ms, isUtc: true)` |
| private fields `#x`, union string types | `_x`, `enum` |

No `window`, `document`, `requestAnimationFrame`, `setTimeout` (it goes through
`Timers`), `fetch`, `Date.now()` outside `Timers`, or canvas.

## File by file

| File | Lines | Port |
|---|---|---|
| `columns.ts` | 102 | **Mechanical.** Five `Float64List`s and a length; `lowerBound` is a binary search; `upsert` shifts with `setRange` where TypeScript uses `copyWithin`. Growth: allocate a list twice the size and `setAll`. |
| `store.ts` | 150 | **Mechanical.** The update rules of [UPDATE-RULES.md](UPDATE-RULES.md): pure arithmetic on the columns and seven counters. `UpdateResult` becomes an `enum`. |
| `series.ts` | 171 | **Mechanical.** Aggregation of 1-minute updates into the shown timeframe, the revision log (a `List<Revision>` capped at 500) and gap counting. |
| `timescale.ts`, `pricescale.ts` | 123 | **Mechanical.** Pure functions from numbers to numbers. All x and y are logical pixels, which is what Flutter's `Canvas` uses too. |
| `xray.ts` | 75 | **Mechanical.** Pure geometry and one loop for the high/low order. |
| `chart.ts` | 483 | **Mostly mechanical.** State and events. The typed event map becomes one `Stream` per event (or callbacks). `Object.freeze` snapshots become immutable classes. |
| `scene.ts` | 494 | **Unchanged in design.** `buildScene(input) -> Scene` stays a function of state that fills a reused list of commands. Port it line for line; keep the command pool so a frame does not allocate. |
| `lib/canvas/*` | 292 | **Not ported.** Replaced by the Flutter pieces below. |

## The painter becomes a CustomPainter

`lib/canvas/paint.ts` is 52 lines because a scene has only four kinds of
command. The Flutter painter handles the same four:

```dart
class ChartPainter extends CustomPainter {
  ChartPainter(this.core, Listenable repaint) : super(repaint: repaint);
  final ChartCore core;
  final _fill = Paint();
  final _stroke = Paint()..style = PaintingStyle.stroke..strokeJoin = StrokeJoin.round;

  @override
  void paint(Canvas canvas, Size size) {
    final scene = core.buildScene(size.width, size.height);
    for (var i = 0; i < scene.count; i++) {
      final c = scene.commands[i];
      switch (c.kind) {
        case Kind.rect:
          canvas.drawRect(Rect.fromLTWH(c.x, c.y, c.w, c.h), _fill..color = c.color);
        case Kind.line: // horizontal or vertical only; c.dash > 0 means dashed
          if (c.dash == 0) {
            canvas.drawLine(Offset(c.x, c.y), Offset(c.x2, c.y2), _stroke..color = c.color..strokeWidth = c.width);
          } else {
            _dashed(canvas, c);  // short drawRect calls, as paint.ts does
          }
        case Kind.text:
          final tp = TextPainter(
            text: TextSpan(text: c.text, style: TextStyle(color: c.color, fontSize: c.size,
                fontWeight: c.bold ? FontWeight.w600 : FontWeight.normal)),
            textDirection: TextDirection.ltr)..layout();
          final dx = c.align == Align.left ? 0 : c.align == Align.right ? tp.width : tp.width / 2;
          tp.paint(canvas, Offset(c.x - dx, c.y - tp.height / 2)); // y is the middle, as in paint.ts
        case Kind.path: // points = [x0, y0, x1, y1, ...]; a NaN x lifts the pen
          final path = Path();
          var pen = false;
          for (var j = 0; j < c.n; j += 2) {
            final x = c.points[j];
            if (x.isNaN) { pen = false; continue; }
            pen ? path.lineTo(x, c.points[j + 1]) : path.moveTo(x, c.points[j + 1]);
            pen = true;
          }
          canvas.drawPath(path, _stroke..color = c.color..strokeWidth = c.width);
      }
    }
  }

  @override
  bool shouldRepaint(ChartPainter old) => false; // repaints come from `repaint`
}
```

Differences to handle:
- **Colors.** The theme holds CSS strings (`#86b8ae`, `#ffb02099`, `rgba(...)`). Parse them once when the theme is set, into `Color`, and store the `Color` in the command.
- **Pixel snapping.** `paint.ts` rounds to device pixels so 1 px lines stay sharp. In Flutter, round with `MediaQuery.devicePixelRatioOf(context)` the same way, or draw 1 px lines as rects.
- **Text.** Cache `TextPainter`s by string and size; axis labels repeat every frame.

## What the host supplies

The core never reaches out; the host calls in. In the browser the host is
`lib/canvas/`; in Flutter it is a small widget. The core's methods are the ones
`createHeadlessChart` exposes.

| Host duty | Browser today | Flutter |
|---|---|---|
| **Size** | `ResizeObserver` -> `core.resize(w, h)` | `LayoutBuilder` constraints -> `core.resize(w, h)` |
| **Frames** | the core calls an `invalidate` callback; `mount.ts` schedules one `requestAnimationFrame` if none is pending | pass `invalidate: () => repaint.notifyListeners()`; a `ChangeNotifier` given to `CustomPainter(repaint:)` makes Flutter paint once on the next frame. No ticker, no loop. |
| **Pan** | pointer events -> `core.panBy(dx)` | `GestureDetector.onScaleUpdate` with one pointer -> `core.panBy(details.focalPointDelta.dx)` |
| **Zoom** | wheel, pinch -> `core.zoomBy(factor, anchorX)` | `onScaleUpdate` with two pointers -> `core.zoomBy(scale / lastScale, focalPoint.dx)`; `Listener.onPointerSignal` for a mouse wheel |
| **Crosshair** | mouse move, touch long press -> `core.setCrosshair(x, y)` / `clearCrosshair()` | `onLongPressStart/MoveUpdate/End`, `MouseRegion.onHover/onExit` |
| **X-ray gesture** | double click, double tap -> `core.activate(x)`; Escape -> `core.dismiss()` | `onDoubleTapDown` -> `core.activate(dx)`; back button -> `core.dismiss()` |
| **Latest button** | drawn by the scene; click or tap -> `core.press(x, y)` | `onTapUp` -> `core.press(dx, dy)` |
| **Keys** | keydown on the canvas | `Focus` + `onKeyEvent`, same calls |
| **Timers** | default `setTimeout` | `Timers` backed by `Timer`; one timer exists (stale check) |
| **Data** | `setHistory`, `update` from `lib/feed/` or your code | same calls from a `WebSocketChannel` listener and an HTTP client |
| **`loadDetail(seriesId, from, to)`** | the demo fetches `/api/candles?interval=1min&from=&to=` | a `Future<List<Candle>>` from your repository; the core ignores answers that arrive after `dispose()` or for a candle that is no longer open |
| **Cleanup** | `chart.destroy()` disposes one list | `State.dispose()` -> `core.destroy()`; cancel the socket subscription |

## What does not carry over

- **`lib/feed/`** uses the browser `WebSocket`. Rewrite its 92 lines with `web_socket_channel`; the logic (backoff with jitter, refetch with `since`, merge) is the same.
- **Number semantics.** Times are whole seconds and fit in a double; in Dart keep candle times as `double` inside the columns and convert at the API edge, or use `Int64List` for `time`. `>>>` in `lowerBound` becomes `~/ 2`.
- **Tests.** The `node:test` files port to `package:test` nearly one to one, because they only call the public API and compare numbers and command lists. Port them first: they are the specification.

## When a port is correct: the shared cases

[test/vectors/update-rules.json](../test/vectors/update-rules.json) holds the update rules as data: 42 cases covering duplicates, out-of-order and late updates, merges, gaps, the kept window, invalid values and the year-2100 cap, plus three on higher timeframes. Nothing in the file is TypeScript.

Each case is:

| Field | Meaning |
|---|---|
| `timeframe`, `maxCandles` | chart options |
| `history` | candles for `setHistory` |
| `updates` | a list of `{ update, expect }`: call `update()` with `update`, the result must be `expect` |
| `final.candles` | the candles of the shown timeframe afterwards, oldest first |
| `final.counters` | how many updates got each result |
| `final.missingIntervals`, `final.gapRanges` | the gaps afterwards |

The strings `"NaN"`, `"Infinity"` and `"-Infinity"` stand for those numbers, which JSON cannot hold. Times are UNIX seconds.

`test/vectors.test.ts` (47 lines) runs every case through the exported API. **A Flutter port is correct on the data layer when the same JSON passes in `dart test`**: read the file, do the same calls, compare. It needs no rendering, so it is the first thing to make green. [ports/dart](../ports/dart) does exactly that for `columns`, `store` and `series` (without revisions): 43 of 43 with Dart 3.14.3. The rest of this guide has not been compiled. The expected result of each update was written by hand from [UPDATE-RULES.md](UPDATE-RULES.md); the final candles and counters were recorded from this implementation and checked by reading.

## Order of work

1. `columns`, `store`, `series` until `test/vectors/update-rules.json` passes, then their tests (`core-store.test.ts`): the data layer works before anything draws.
2. `timescale`, `pricescale`, `xray` with `core-scales.test.ts`.
3. `chart` and `scene`; compare the Dart scene's commands against a JSON dump of the TypeScript scene for the same input. Same input must give the same commands.
4. `ChartPainter`, then the gesture widget.
