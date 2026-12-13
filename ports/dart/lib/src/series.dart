// Port of lib/core/series.ts without the revision log: live data at the base
// interval, history at the shown timeframe, and the candles that result from
// combining the two.
import 'dart:math' as math;

import 'columns.dart';
import 'store.dart';

const Map<String, double> timeframes = {'1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400};

class Series {
  final Map<UpdateResult, int> counters = {for (final r in UpdateResult.values) r: 0};
  final double baseInterval;
  final int max;
  final SeriesStore base; // live candles at the base interval
  SeriesStore _hist; // history at the shown timeframe (unused when it is the base)
  final Columns _derived = Columns(); // history + live, at the shown timeframe
  double _interval;

  Series({String timeframe = '1m', this.baseInterval = 60, this.max = 5000})
      : base = SeriesStore(baseInterval, max),
        _interval = timeframes[timeframe]!,
        _hist = SeriesStore(timeframes[timeframe]!, max);

  /// The candles of the shown timeframe.
  Columns get shown => _interval == baseInterval ? base.candles : _derived;

  Gaps gaps() => gapsOf(shown, _interval);

  void setTimeframe(String timeframe) {
    _interval = timeframes[timeframe]!;
    _hist = SeriesStore(_interval, max);
    _rebuild();
  }

  /// History for the shown timeframe (or, with [timeframe], the base interval).
  /// False when the candles are for neither.
  bool setHistory(List<Candle> candles, {String? timeframe, bool merge = false}) {
    final interval = timeframe == null ? _interval : timeframes[timeframe]!;
    final store = interval == baseInterval ? base : (interval == _interval ? _hist : null);
    if (store == null) return false;
    if (!merge) {
      counters[UpdateResult.invalid] = counters[UpdateResult.invalid]! + store.setHistory(candles);
    } else {
      for (final c in candles) {
        _count(store.applyCandle(c));
      }
    }
    _rebuild();
    return true;
  }

  UpdateResult updateTick(Tick t) => _after(base.applyTick(t), t.time);
  UpdateResult updateCandle(Candle c) => _after(base.applyCandle(c), c.time);

  UpdateResult _after(UpdateResult result, double time) {
    _count(result);
    if (result == UpdateResult.duplicate || result == UpdateResult.dropped || result == UpdateResult.invalid) return result;
    if (_interval != baseInterval) {
      _combine((time / _interval).floorToDouble() * _interval);
      if (_derived.length > max) _derived.removeFront(_derived.length - max);
    }
    return result;
  }

  void _count(UpdateResult r) => counters[r] = counters[r]! + 1;

  void _rebuild() {
    if (_interval == baseInterval) return;
    _derived.copyFrom(_hist.candles);
    final b = base.candles;
    var done = double.negativeInfinity;
    for (var i = 0; i < b.length; i++) {
      final bucket = (b.time[i] / _interval).floorToDouble() * _interval;
      if (bucket != done) _combine(done = bucket);
    }
    if (_derived.length > max) _derived.removeFront(_derived.length - max);
  }

  // The shown candle for one bucket, from its history candle and the base
  // candles inside it. History gives the open. High and low are the widest of
  // both. The close is the last base candle's close when that candle is the
  // latest data there is: the bucket is the newest one, or the candle is the
  // bucket's final interval. Otherwise the history close stands.
  void _combine(double bucket) {
    final b = base.candles;
    final h = _hist.candles;
    final lo = b.lowerBound(bucket);
    final hi = b.lowerBound(bucket + _interval);
    final hIdx = h.indexOf(bucket);
    if (hi == lo) {
      if (hIdx >= 0) _derived.upsert(bucket, h.open[hIdx], h.high[hIdx], h.low[hIdx], h.close[hIdx]);
      return;
    }
    var open = b.open[lo];
    var high = double.negativeInfinity;
    var low = double.infinity;
    var close = b.close[hi - 1];
    for (var i = lo; i < hi; i++) {
      if (b.high[i] > high) high = b.high[i];
      if (b.low[i] < low) low = b.low[i];
    }
    if (hIdx >= 0) {
      open = h.open[hIdx];
      if (h.high[hIdx] > high) high = h.high[hIdx];
      if (h.low[hIdx] < low) low = h.low[hIdx];
      final newest = math.max(h.time[h.length - 1], (b.time[b.length - 1] / _interval).floorToDouble() * _interval);
      final finalInterval = b.time[hi - 1] == bucket + _interval - baseInterval;
      if (bucket != newest && !finalInterval) close = h.close[hIdx];
    }
    _derived.upsert(bucket, open, high, low, close);
  }
}
