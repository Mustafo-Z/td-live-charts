// Runs test/vectors/update-rules.json, the same file the TypeScript library is
// tested with (test/vectors.test.ts). Run from ports/dart: dart test
import 'dart:convert';
import 'dart:io';

import 'package:td_live_charts_core/td_live_charts_core.dart';
import 'package:test/test.dart';

// JSON has no NaN or Infinity; the file spells them as strings. A missing field is NaN.
double number(Object? v) => switch (v) {
      num n => n.toDouble(),
      'Infinity' => double.infinity,
      '-Infinity' => double.negativeInfinity,
      _ => double.nan,
    };

Candle candle(Map<String, dynamic> m) =>
    Candle(number(m['time']), number(m['open']), number(m['high']), number(m['low']), number(m['close']));

void main() {
  final file = File('../../test/vectors/update-rules.json');
  final cases = (jsonDecode(file.readAsStringSync())['cases'] as List).cast<Map<String, dynamic>>();

  test('the file has the cases', () => expect(cases.length, greaterThanOrEqualTo(40)));

  for (final k in cases) {
    test('update rules [${k['rule']}]: ${k['name']}', () {
      final series = Series(timeframe: k['timeframe'] as String, max: k['maxCandles'] as int);
      series.setHistory([for (final c in k['history'] as List) candle(c as Map<String, dynamic>)]);

      var n = 0;
      for (final step in k['updates'] as List) {
        n++;
        final u = step['update'] as Map<String, dynamic>;
        final result = u.containsKey('price')
            ? series.updateTick(Tick(number(u['time']), number(u['price'])))
            : series.updateCandle(candle(u));
        expect(result.name, step['expect'], reason: 'update $n: ${jsonEncode(u)}');
      }

      final want = k['final'] as Map<String, dynamic>;
      final shown = series.shown;
      final wantCandles = want['candles'] as List;
      expect(shown.length, wantCandles.length, reason: 'number of candles');
      for (var i = 0; i < shown.length; i++) {
        final got = shown.get(i);
        final w = candle(wantCandles[i] as Map<String, dynamic>);
        expect([got.time, got.open, got.high, got.low, got.close], [w.time, w.open, w.high, w.low, w.close], reason: 'candle $i');
      }
      expect({for (final e in series.counters.entries) e.key.name: e.value}, want['counters'], reason: 'counters');
      final gaps = series.gaps();
      expect(gaps.count, want['missingIntervals'], reason: 'missing intervals');
      expect([for (final r in gaps.ranges) [r.from, r.to]],
          [for (final r in want['gapRanges'] as List) [number(r['from']), number(r['to'])]], reason: 'gap ranges');
    });
  }
}
