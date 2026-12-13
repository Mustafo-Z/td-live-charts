// Twelve Data REST client with a per-minute credit budget. Only the boot backfill
// and the gap heal (src/candles/heal.ts) use it; browser and API requests are
// served from memory.
import type { Bar } from '../candles/store.ts';

const BASE = 'https://api.twelvedata.com';

export class RestClient {
  calls = 0;
  rateLimited = 0;
  private minute = 0;
  private used = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private opts: { apiKey: string; creditsPerMin: number }) {}

  // Candles ascending, time in UNIX seconds (UTC). One credit.
  async timeSeries(symbol: string, interval: string, outputsize = 500): Promise<Bar[]> {
    const body = await this.get('/time_series', { symbol, interval, outputsize: String(outputsize), timezone: 'UTC', order: 'asc' });
    return (body.values ?? []).map((v: Record<string, string>) => ({
      time: Date.parse(v.datetime.length > 10 ? v.datetime.replace(' ', 'T') + 'Z' : v.datetime + 'T00:00:00Z') / 1000,
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
    }));
  }

  // Calls run one at a time so the budget count is exact.
  private get(path: string, params: Record<string, string>): Promise<any> {
    const run = this.chain.then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.waitForCredit();
        this.calls++;
        const res = await fetch(`${BASE}${path}?${new URLSearchParams({ ...params, apikey: this.opts.apiKey })}`);
        const body: any = await res.json().catch(() => ({}));
        if (res.status === 429 || body.code === 429) {
          // This minute's credits are gone: mark the budget spent so the next
          // attempt waits for the next minute instead of retrying straight away.
          this.rateLimited++;
          this.used = this.opts.creditsPerMin;
          continue;
        }
        if (body.status === 'error') throw new Error(`${path} ${params.symbol ?? ''}: ${body.message}`);
        return body;
      }
      throw new Error(`${path}: rate limited 3 times`);
    });
    this.chain = run.catch(() => {});
    return run;
  }

  private async waitForCredit(): Promise<void> {
    for (;;) {
      const minute = Math.floor(Date.now() / 60_000);
      if (minute !== this.minute) {
        this.minute = minute;
        this.used = 0;
      }
      if (this.used < this.opts.creditsPerMin) break;
      await new Promise((r) => setTimeout(r, (minute + 1) * 60_000 - Date.now() + 250));
    }
    this.used++;
  }
}
