// Port of lib/core/columns.ts. Candles as parallel typed arrays, sorted by time.
import 'dart:typed_data';

class Candle {
  final double time, open, high, low, close;
  const Candle(this.time, this.open, this.high, this.low, this.close);
}

class Columns {
  Float64List time, open, high, low, close;
  int length = 0;

  Columns([int capacity = 1024])
      : time = Float64List(capacity),
        open = Float64List(capacity),
        high = Float64List(capacity),
        low = Float64List(capacity),
        close = Float64List(capacity);

  void clear() => length = 0;

  /// Index of the first candle with time >= t (length if none).
  int lowerBound(double t) {
    var lo = 0, hi = length;
    while (lo < hi) {
      final mid = (lo + hi) ~/ 2;
      if (time[mid] < t) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /// Index of the candle at exactly t, or -1.
  int indexOf(double t) {
    final i = lowerBound(t);
    return i < length && time[i] == t ? i : -1;
  }

  void set(int i, double t, double o, double h, double l, double c) {
    time[i] = t;
    open[i] = o;
    high[i] = h;
    low[i] = l;
    close[i] = c;
  }

  /// Opens a slot at index i (i == length appends). The caller fills it with set().
  void insertAt(int i) {
    if (length == time.length) _grow();
    for (final col in _cols()) {
      col.setRange(i + 1, length + 1, col, i);
    }
    length++;
  }

  void removeFront(int n) {
    if (n <= 0) return;
    for (final col in _cols()) {
      col.setRange(0, length - n, col, n);
    }
    length -= n;
  }

  /// Replaces the candle at t or inserts it in time order.
  void upsert(double t, double o, double h, double l, double c) {
    final i = lowerBound(t);
    if (i == length || time[i] != t) insertAt(i);
    set(i, t, o, h, l, c);
  }

  Candle get(int i) => Candle(time[i], open[i], high[i], low[i], close[i]);

  void copyFrom(Columns src) {
    while (time.length < src.length) {
      _grow();
    }
    time.setRange(0, src.length, src.time);
    open.setRange(0, src.length, src.open);
    high.setRange(0, src.length, src.high);
    low.setRange(0, src.length, src.low);
    close.setRange(0, src.length, src.close);
    length = src.length;
  }

  List<Float64List> _cols() => [time, open, high, low, close];

  void _grow() {
    Float64List bigger(Float64List a) => Float64List(a.length * 2)..setRange(0, a.length, a);
    time = bigger(time);
    open = bigger(open);
    high = bigger(high);
    low = bigger(low);
    close = bigger(close);
  }
}
