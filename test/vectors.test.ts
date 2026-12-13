// The update rules as data: test/vectors/update-rules.json. This file runs every
// case through the exported API only. A port (docs/PORTING.md) is correct when
// it passes the same JSON.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHeadlessChart, type Candle, type Counters, type Update, type UpdateResult } from '../lib/index.ts';

interface Case {
  name: string;
  rule: string;
  timeframe: string;
  maxCandles: number;
  history: Candle[];
  updates: Array<{ update: Update; expect: UpdateResult }>;
  final: { candles: Candle[]; counters: Counters; missingIntervals: number; gapRanges: Array<{ from: number; to: number }> };
}
const file = JSON.parse(readFileSync(new URL('./vectors/update-rules.json', import.meta.url), 'utf8')) as { cases: Case[] };

// JSON has no NaN or Infinity; the file spells them as strings.
const number = (v: unknown) => (v === 'NaN' ? NaN : v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity : v);
const real = <T>(o: T): T => Object.fromEntries(Object.entries(o as object).map(([k, v]) => [k, number(v)])) as T;
const quiet = { now: () => 1_797_206_400_000, set: () => 0, clear: () => {} };

test('the file covers every result and has about 40 cases', () => {
  assert.ok(file.cases.length >= 40, `${file.cases.length} cases`);
  const seen = new Set(file.cases.flatMap((k) => k.updates.map((u) => u.expect)));
  for (const r of ['appended', 'updated', 'merged', 'inserted', 'duplicate', 'dropped', 'invalid']) assert.ok(seen.has(r as UpdateResult), `no case expects "${r}"`);
  assert.equal(new Set(file.cases.map((k) => k.name)).size, file.cases.length, 'case names are unique');
});

for (const k of file.cases) {
  test(`update rules [${k.rule}]: ${k.name}`, () => {
    const chart = createHeadlessChart({ timeframe: k.timeframe, maxCandles: k.maxCandles, timers: quiet });
    chart.setSeries('s');
    chart.setHistory('s', k.history.map(real));
    k.updates.forEach(({ update, expect }, i) => {
      assert.equal(chart.update('s', real(update)), expect, `update ${i + 1}: ${JSON.stringify(update)}`);
    });
    const s = chart.getState().series.s;
    assert.deepEqual(chart.getCandles('s'), k.final.candles, 'final candles');
    assert.deepEqual({ ...s.counters }, k.final.counters, 'counters');
    assert.equal(s.gaps.count, k.final.missingIntervals, 'missing intervals');
    assert.deepEqual(s.gaps.ranges, k.final.gapRanges, 'gap ranges');
    chart.destroy();
  });
}
