// Port of lib/core/store.ts. One series at one interval: candles sorted by
// time, and the update rules of docs/UPDATE-RULES.md.
import 'dart:typed_data';

import 'columns.dart';

enum UpdateResult { appended, updated, merged, inserted, duplicate, dropped, invalid }

/// One trade price.
class Tick {
  final double time, price;
  const Tick(this.time, this.price);
}

/// 2100-01-01 in UNIX seconds. A later time is almost always milliseconds passed as seconds.
const double maxTime = 4102444800;

class GapRange {
  final double from, to;
  const GapRange(this.from, this.to);
}

class Gaps {
  double count = 0;
  final List<GapRange> ranges = [];
}

bool _valid(Candle c) =>
    c.time.isFinite && c.time < maxTime && c.open.isFinite && c.high.isFinite && c.low.isFinite && c.close.isFinite;

class SeriesStore {
  final Columns candles = Columns();
  final double interval;
  final int max;
  // _lastTs[i]: time of the tick that set candle i's close. A tick only becomes
  // the close if it is not older than that.
  Float64List _lastTs = Float64List(1024);
  bool _evicted = false; // true once the window has dropped old candles
  double _prevTickTime = double.nan;
  double _prevTickPrice = double.nan;

  SeriesStore(this.interval, this.max);

  double bucket(double time) => (time / interval).floorToDouble() * interval;

  /// Replaces the series. Input may be unsorted or repeat a time; the last one
  /// wins. Returns how many candles were invalid and left out.
  int setHistory(List<Candle> history) {
    candles.clear();
    _evicted = false;
    _prevTickTime = _prevTickPrice = double.nan;
    final kept = history.where(_valid).toList();
    final order = List<int>.generate(kept.length, (i) => i)
      ..sort((a, b) {
        final byTime = kept[a].time.compareTo(kept[b].time);
        return byTime != 0 ? byTime : a - b;
      });
    for (final i in order) {
      final c = kept[i];
      _write(bucket(c.time), c.open, c.high, c.low, c.close, c.time);
    }
    // Every candle but the newest is complete: a later tick can widen its high
    // or low but not replace its close.
    for (var i = 0; i < candles.length - 1; i++) {
      _lastTs[i] = candles.time[i] + interval;
    }
    _trim();
    return history.length - kept.length;
  }

  /// A whole candle from the source: it replaces what is stored for its time.
  UpdateResult applyCandle(Candle c) {
    if (!_valid(c)) return UpdateResult.invalid;
    final k = candles;
    final time = bucket(c.time);
    final last = k.length > 0 ? k.time[k.length - 1] : double.negativeInfinity;
    if (time > last) {
      _write(time, c.open, c.high, c.low, c.close, time);
      _trim();
      return UpdateResult.appended;
    }
    final i = k.indexOf(time);
    if (i < 0) return _insertOld(time, c.open, c.high, c.low, c.close, time);
    if (k.open[i] == c.open && k.high[i] == c.high && k.low[i] == c.low && k.close[i] == c.close) {
      return UpdateResult.duplicate;
    }
    k.set(i, time, c.open, c.high, c.low, c.close);
    return time == last ? UpdateResult.updated : UpdateResult.merged;
  }

  /// One trade price: it opens a candle or widens the one for its time.
  UpdateResult applyTick(Tick t) {
    if (!t.time.isFinite || !t.price.isFinite || t.time >= maxTime) return UpdateResult.invalid;
    if (t.time == _prevTickTime && t.price == _prevTickPrice) return UpdateResult.duplicate;
    final k = candles;
    final time = bucket(t.time);
    final last = k.length > 0 ? k.time[k.length - 1] : double.negativeInfinity;
    if (time >= last) {
      _prevTickTime = t.time;
      _prevTickPrice = t.price;
    }
    if (time > last) {
      _write(time, t.price, t.price, t.price, t.price, t.time);
      _trim();
      return UpdateResult.appended;
    }
    final i = k.indexOf(time);
    if (i < 0) return _insertOld(time, t.price, t.price, t.price, t.price, t.time);
    if (t.price > k.high[i]) k.high[i] = t.price;
    if (t.price < k.low[i]) k.low[i] = t.price;
    if (t.time >= _lastTs[i]) {
      k.close[i] = t.price;
      _lastTs[i] = t.time;
    }
    return time == last ? UpdateResult.updated : UpdateResult.merged;
  }

  Gaps gaps() => gapsOf(candles, interval);

  UpdateResult _insertOld(double time, double o, double h, double l, double c, double ts) {
    final k = candles;
    // Before the window: once old candles have been dropped (or the window is
    // full) nothing older than the first kept candle comes back.
    if (k.length > 0 && time < k.time[0] && (_evicted || k.length >= max)) return UpdateResult.dropped;
    _write(time, o, h, l, c, ts);
    _trim();
    return UpdateResult.inserted;
  }

  // Inserts or replaces in time order; never moves an existing candle.
  void _write(double time, double o, double h, double l, double c, double ts) {
    final k = candles;
    final i = k.lowerBound(time);
    if (i == k.length || k.time[i] != time) {
      if (_lastTs.length <= k.length) {
        _lastTs = Float64List(_lastTs.length * 2)..setRange(0, _lastTs.length, _lastTs);
      }
      _lastTs.setRange(i + 1, k.length + 1, _lastTs, i);
      k.insertAt(i);
    }
    k.set(i, time, o, h, l, c);
    _lastTs[i] = ts;
  }

  void _trim() {
    final k = candles;
    final extra = k.length - max;
    if (extra <= 0) return;
    _lastTs.setRange(0, k.length - extra, _lastTs, extra);
    k.removeFront(extra);
    _evicted = true;
  }
}

/// Missing intervals between the first and last candle of any sorted columns.
Gaps gapsOf(Columns k, double interval) {
  final out = Gaps();
  for (var i = 1; i < k.length; i++) {
    final missing = (k.time[i] - k.time[i - 1]) / interval - 1;
    if (missing <= 0) continue;
    out.count += missing;
    if (out.ranges.length < 50) out.ranges.add(GapRange(k.time[i - 1] + interval, k.time[i] - interval));
  }
  return out;
}
