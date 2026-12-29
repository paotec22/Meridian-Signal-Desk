import { getDb, upsertAssetFreshness, upsertBarsTf, upsertPrices } from './db.ts';
import type { AssetRow, CryptoFuturesContractMeta, FreshnessSummary, PriceBar, Timeframe } from './types.ts';

export interface ValidationResult {
  validBars: PriceBar[];
  rejectedCount: number;
  warnings: string[];
}

export interface FetchResult {
  bars: PriceBar[];
  marketTime: string | null;
  sourceLabel?: string;
  unclosedDropped?: number;
}

export interface DataSource {
  name: string;
  label: string;
  fetchBars(asset: AssetRow, timeframe: Timeframe, rangeYears?: number): Promise<FetchResult>;
}

const lastUnclosedDroppedByTf = new Map<Timeframe, number>();
let schedulerStatusProvider: (() => { enabled: boolean; nextRunAt: string | null }) | null = null;

export function registerSchedulerStatusProvider(
  fn: () => { enabled: boolean; nextRunAt: string | null }
): void {
  schedulerStatusProvider = fn;
}

export function hasAlpacaCredentials(): boolean {
  return Boolean(process.env.ALPACA_API_KEY?.trim() && process.env.ALPACA_SECRET_KEY?.trim());
}

export function getActiveSourceLabels(): Record<string, string> {
  return {
    stock: hasAlpacaCredentials() ? 'Alpaca Market Data (Licensed)' : 'Yahoo Finance (Unofficial)',
    commodity: 'Yahoo Finance (Unofficial)',
    crypto: 'Binance Public REST (Yahoo fallback)',
  };
}

/**
 * Computes the expected latest closed bar string in UTC for honest freshness checks.
 * Weekend-aware for equities and commodities.
 */
export function getExpectedClosedBar(
  timeframe: Timeframe,
  assetClass: 'stock' | 'commodity' | 'crypto' | 'any' = 'any',
  nowMs = Date.now()
): string {
  const now = new Date(nowMs);
  const utcDay = now.getUTCDay(); // 0=Sun, 6=Sat
  const utcHour = now.getUTCHours();

  if (timeframe === '1h') {
    const closed = new Date(nowMs - 60 * 60 * 1000);
    closed.setUTCMinutes(0, 0, 0);
    return closed.toISOString().slice(0, 16).replace('T', ' ');
  }
  if (timeframe === '4h') {
    const closed = new Date(nowMs - 4 * 60 * 60 * 1000);
    const bucketHour = Math.floor(closed.getUTCHours() / 4) * 4;
    closed.setUTCHours(bucketHour, 0, 0, 0);
    return closed.toISOString().slice(0, 16).replace('T', ' ');
  }
  if (timeframe === '1wk') {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    // Most recent completed week starts Monday of last week
    const diffToMonday = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - diffToMonday - 7);
    return d.toISOString().slice(0, 10);
  }

  // Daily (1d): Crypto closes at 00:00 UTC daily; US stocks close around 21:00 UTC Mon-Fri
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (assetClass === 'crypto') {
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  // Equities/commodities: if weekday before 21:30 UTC, expect prior trading day
  const beforeUsClose = utcHour < 21 || (utcHour === 21 && now.getUTCMinutes() < 30);
  if (beforeUsClose || utcDay === 0 || utcDay === 6) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Drops still-forming (unclosed) bars so signals are computed exclusively on completed candles.
 */
export function dropUnclosedBars(
  bars: PriceBar[],
  timeframe: Timeframe,
  assetClass: string,
  nowMs = Date.now()
): { closedBars: PriceBar[]; dropped: number } {
  if (bars.length <= 1) return { closedBars: bars, dropped: 0 };

  const intervalMs =
    timeframe === '1h'
      ? 60 * 60 * 1000
      : timeframe === '4h'
      ? 4 * 60 * 60 * 1000
      : timeframe === '1wk'
      ? 7 * 24 * 60 * 60 * 1000
      : 24 * 60 * 60 * 1000;

  const now = new Date(nowMs);
  const todayUtc = now.toISOString().slice(0, 10);
  const utcHour = now.getUTCHours();
  const isUsMarketPotentiallyOpen =
    now.getUTCDay() >= 1 && now.getUTCDay() <= 5 && utcHour >= 13 && (utcHour < 21 || (utcHour === 21 && now.getUTCMinutes() < 15));

  const closedBars = bars.filter((bar) => {
    if (timeframe === '1h' || timeframe === '4h') {
      const startMs = Date.parse(`${bar.date.replace(' ', 'T')}:00Z`);
      if (Number.isNaN(startMs)) return true;
      return startMs + intervalMs <= nowMs;
    }
    if (timeframe === '1wk') {
      const startMs = Date.parse(`${bar.date.slice(0, 10)}T00:00:00Z`);
      if (Number.isNaN(startMs)) return true;
      return startMs + intervalMs <= nowMs;
    }
    // Daily bar
    const dayStr = bar.date.slice(0, 10);
    if (assetClass === 'crypto') {
      return dayStr < todayUtc;
    }
    if (dayStr > todayUtc) return false;
    if (dayStr === todayUtc && isUsMarketPotentiallyOpen) return false;
    return true;
  });

  if (closedBars.length === 0) {
    return { closedBars: bars, dropped: 0 };
  }
  return { closedBars, dropped: bars.length - closedBars.length };
}

async function fetchWithRetry(url: string, retries = 3, delayMs = 600, extraHeaders?: Record<string, string>): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; MeridianSignalDesk/1.0)',
          Accept: 'application/json',
          ...(extraHeaders ?? {}),
        },
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) return res;
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
      } else {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, delayMs * Math.pow(2, attempt)));
  }
  throw lastError instanceof Error ? lastError : new Error('Network request failed');
}

function formatBarTimestamp(unixSeconds: number, timeframe: Timeframe): string {
  const iso = new Date(unixSeconds * 1000).toISOString();
  return timeframe === '1d' || timeframe === '1wk' ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

export class YahooFinanceSource implements DataSource {
  name = 'yahoo';
  label = 'Yahoo Finance (Unofficial)';

  async fetchBars(asset: AssetRow, timeframe: Timeframe, rangeYears = 2): Promise<FetchResult> {
    const interval = timeframe === '1h' || timeframe === '4h' ? '1h' : timeframe === '1wk' ? '1wk' : '1d';
    const range =
      interval === '1h'
        ? '60d'
        : interval === '1wk'
        ? '5y'
        : rangeYears >= 5
        ? '5y'
        : rangeYears >= 2
        ? '2y'
        : '1y';

    const encoded = encodeURIComponent(asset.symbol);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=${range}&interval=${interval}&includeAdjustedClose=true`;
    const res = await fetchWithRetry(url, 3, 500);
    const payload = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketTime?: number };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
            adjclose?: Array<{ adjclose?: Array<number | null> }>;
          };
        }>;
        error?: { description?: string };
      };
    };

    const result = payload.chart?.result?.[0];
    if (!result || !result.timestamp || !result.indicators?.quote?.[0]) {
      const msg = payload.chart?.error?.description ?? 'Empty chart payload';
      throw new Error(`Yahoo returned no data for ${asset.symbol}: ${msg}`);
    }

    const marketTime = result.meta?.regularMarketTime
      ? new Date(result.meta.regularMarketTime * 1000).toISOString()
      : null;

    const ts = result.timestamp;
    const q = result.indicators.quote[0];
    const adj = result.indicators.adjclose?.[0]?.adjclose ?? q.close ?? [];

    const bars: PriceBar[] = [];
    const effectiveTf: Timeframe = interval === '1h' ? '1h' : timeframe;
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      const ac = adj[i] ?? c;
      const v = q.volume?.[i] ?? 0;
      if (o == null || h == null || l == null || c == null || ac == null) continue;
      bars.push({
        asset_id: asset.id,
        date: formatBarTimestamp(ts[i], effectiveTf),
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        adj_close: Number(ac),
        volume: Number(v),
      });
    }

    const { closedBars, dropped } = dropUnclosedBars(bars, effectiveTf, asset.asset_class);
    const outBars = timeframe === '4h' ? aggregate1hTo4h(closedBars) : closedBars;
    return { bars: outBars, marketTime, sourceLabel: this.label, unclosedDropped: dropped };
  }
}

/**
 * Optional licensed US equity feed via Alpaca Market Data API v2.
 * Activated automatically when ALPACA_API_KEY and ALPACA_SECRET_KEY exist in server env.
 * Cleanly falls back to YahooFinanceSource on unsupported symbols or errors.
 */
export class AlpacaEquitySource implements DataSource {
  name = 'alpaca';
  label = 'Alpaca Market Data (Licensed)';
  private fallback = new YahooFinanceSource();

  async fetchBars(asset: AssetRow, timeframe: Timeframe, rangeYears = 2): Promise<FetchResult> {
    const apiKey = process.env.ALPACA_API_KEY?.trim();
    const apiSecret = process.env.ALPACA_SECRET_KEY?.trim();
    if (!apiKey || !apiSecret || asset.symbol.startsWith('^') || asset.symbol.includes('=')) {
      return this.fallback.fetchBars(asset, timeframe, rangeYears);
    }

    const alpacaTf = timeframe === '1h' ? '1Hour' : timeframe === '4h' ? '4Hour' : timeframe === '1wk' ? '1Week' : '1Day';
    const lookbackDays = timeframe === '1h' ? 60 : timeframe === '4h' ? 180 : Math.max(365, rangeYears * 365);
    const startIso = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000).toISOString();
    const feed = process.env.ALPACA_DATA_FEED?.trim() || 'iex';

    try {
      const url = `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(asset.symbol)}/bars?timeframe=${alpacaTf}&start=${encodeURIComponent(startIso)}&limit=1000&adjustment=all&feed=${encodeURIComponent(feed)}`;
      const res = await fetchWithRetry(url, 2, 400, {
        'APCA-API-KEY-ID': apiKey,
        'APCA-API-SECRET-KEY': apiSecret,
      });
      const payload = (await res.json()) as {
        bars?: Array<{ t: string; o: number; h: number; l: number; c: number; v: number }>;
      };
      const rawBars = payload.bars ?? [];
      if (rawBars.length === 0) throw new Error('Empty Alpaca bars');

      const bars: PriceBar[] = rawBars.map((b) => ({
        asset_id: asset.id,
        date:
          timeframe === '1d' || timeframe === '1wk'
            ? b.t.slice(0, 10)
            : b.t.slice(0, 16).replace('T', ' '),
        open: Number(b.o),
        high: Number(b.h),
        low: Number(b.l),
        close: Number(b.c),
        adj_close: Number(b.c),
        volume: Number(b.v),
      }));

      const { closedBars, dropped } = dropUnclosedBars(bars, timeframe, asset.asset_class);
      return {
        bars: closedBars,
        marketTime: rawBars[rawBars.length - 1].t,
        sourceLabel: `${this.label} · ${feed.toUpperCase()}`,
        unclosedDropped: dropped,
      };
    } catch {
      return this.fallback.fetchBars(asset, timeframe, rangeYears);
    }
  }
}

export class BinanceCryptoSource implements DataSource {
  name = 'binance';
  label = 'Binance Public REST';
  private fallback = new YahooFinanceSource();

  async fetchBars(asset: AssetRow, timeframe: Timeframe, rangeYears = 2): Promise<FetchResult> {
    const base = asset.symbol.replace('-USD', '').toUpperCase();
    const pair = `${base}USDT`;
    const binanceInterval = timeframe === '1wk' ? '1w' : timeframe === '4h' ? '4h' : timeframe === '1h' ? '1h' : '1d';
    const limit = timeframe === '1h' ? 1000 : timeframe === '4h' ? 500 : Math.min(1000, rangeYears * 365);

    try {
      const url = `https://api.binance.com/api/v3/klines?symbol=${pair}&interval=${binanceInterval}&limit=${limit}`;
      const res = await fetchWithRetry(url, 2, 400);
      const raw = (await res.json()) as Array<[number, string, string, string, string, string, number]>;
      if (!Array.isArray(raw) || raw.length === 0) {
        throw new Error('Empty Binance klines');
      }
      const nowMs = Date.now();
      const closedRaw = raw.filter((k) => {
        const closeTime = Number(k[6]);
        return Number.isFinite(closeTime) ? closeTime <= nowMs : true;
      });
      const dropped = raw.length - closedRaw.length;
      const effectiveRaw = closedRaw.length > 0 ? closedRaw : raw;

      const bars = effectiveRaw.map((k) => ({
        asset_id: asset.id,
        date: formatBarTimestamp(Math.floor(k[0] / 1000), timeframe),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        adj_close: Number(k[4]),
        volume: Number(k[5]),
      }));
      return {
        bars,
        marketTime: new Date(effectiveRaw[effectiveRaw.length - 1][0]).toISOString(),
        sourceLabel: this.label,
        unclosedDropped: dropped,
      };
    } catch {
      return this.fallback.fetchBars(asset, timeframe, rangeYears);
    }
  }
}

export function aggregate1hTo4h(bars1h: PriceBar[]): PriceBar[] {
  const buckets = new Map<string, PriceBar[]>();
  for (const b of bars1h) {
    // date format: "YYYY-MM-DD HH:MM"
    const [day, time] = b.date.split(' ');
    const hour = Number((time ?? '00:00').split(':')[0]);
    const bucketHour = Math.floor(hour / 4) * 4;
    const key = `${day} ${String(bucketHour).padStart(2, '0')}:00`;
    const list = buckets.get(key) ?? [];
    list.push(b);
    buckets.set(key, list);
  }
  const out: PriceBar[] = [];
  for (const [bucketKey, grp] of [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const first = grp[0];
    const last = grp[grp.length - 1];
    out.push({
      asset_id: first.asset_id,
      date: bucketKey,
      open: first.open,
      high: Math.max(...grp.map((x) => x.high)),
      low: Math.min(...grp.map((x) => x.low)),
      close: last.close,
      adj_close: last.adj_close,
      volume: grp.reduce((s, x) => s + x.volume, 0),
    });
  }
  return out;
}

export function validateBars(asset: AssetRow, rawBars: PriceBar[], timeframe: Timeframe = '1d'): ValidationResult {
  const seenDates = new Set<string>();
  const validBars: PriceBar[] = [];
  const warnings: string[] = [];
  let rejectedCount = 0;

  const sorted = [...rawBars].sort((a, b) => a.date.localeCompare(b.date));

  for (const bar of sorted) {
    if (seenDates.has(bar.date)) {
      rejectedCount++;
      continue;
    }
    if (
      !Number.isFinite(bar.open) ||
      !Number.isFinite(bar.high) ||
      !Number.isFinite(bar.low) ||
      !Number.isFinite(bar.close) ||
      bar.open <= 0 ||
      bar.high <= 0 ||
      bar.low <= 0 ||
      bar.close <= 0 ||
      bar.high < bar.low
    ) {
      rejectedCount++;
      continue;
    }
    seenDates.add(bar.date);
    validBars.push(bar);
  }

  for (let i = 1; i < validBars.length; i++) {
    const prev = validBars[i - 1];
    const curr = validBars[i];

    if (timeframe === '1d' && asset.asset_class !== 'crypto') {
      const dayDiff =
        (new Date(curr.date).getTime() - new Date(prev.date).getTime()) / (1000 * 60 * 60 * 24);
      if (dayDiff > 6) {
        warnings.push(`${asset.symbol}: ${Math.round(dayDiff)}d gap before ${curr.date}`);
      }
    }

    const pctMove = Math.abs(curr.adj_close - prev.adj_close) / prev.adj_close;
    if (pctMove > 0.4) {
      warnings.push(
        `${asset.symbol}: ${(pctMove * 100).toFixed(1)}% single-bar move on ${curr.date} (review split/data)`
      );
    }
  }

  return { validBars, rejectedCount, warnings };
}

export async function ingestAssets(
  assets: AssetRow[],
  rangeYears = 2,
  timeframe: Timeframe = '1d'
): Promise<{
  processed: number;
  barsInserted: number;
  unclosedDropped: number;
  errors: string[];
  warnings: string[];
}> {
  const yahoo = new YahooFinanceSource();
  const alpaca = new AlpacaEquitySource();
  const crypto = new BinanceCryptoSource();
  const useAlpaca = hasAlpacaCredentials();
  const errors: string[] = [];
  const warnings: string[] = [];
  let processed = 0;
  let barsInserted = 0;
  let unclosedDropped = 0;
  const fetchedAt = new Date().toISOString();

  const batchSize = 6;
  for (let i = 0; i < assets.length; i += batchSize) {
    const chunk = assets.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      chunk.map(async (asset) => {
        const source =
          asset.source === 'crypto'
            ? crypto
            : useAlpaca && asset.asset_class === 'stock'
            ? alpaca
            : yahoo;
        // For 4h on Yahoo, fetch 1h bars and resample cleanly
        const fetchTf: Timeframe = timeframe === '4h' && source === yahoo ? '1h' : timeframe;
        const { bars: raw, marketTime, unclosedDropped: dropped = 0 } = await source.fetchBars(
          asset,
          fetchTf,
          rangeYears
        );
        const validation = validateBars(asset, raw, fetchTf);
        if (validation.validBars.length === 0) {
          throw new Error(`No valid bars after validation for ${asset.symbol}`);
        }

        let targetBars = validation.validBars;
        let count = 0;

        if (timeframe === '1d') {
          count = upsertPrices(targetBars);
        } else if (timeframe === '1h' || timeframe === '4h') {
          if (fetchTf === '1h') {
            upsertBarsTf('1h', targetBars);
            const bars4h = aggregate1hTo4h(targetBars);
            upsertBarsTf('4h', bars4h);
            const last1h = targetBars[targetBars.length - 1];
            const last4h = bars4h[bars4h.length - 1];
            if (last1h) upsertAssetFreshness(asset.id, '1h', last1h.date, marketTime, fetchedAt, targetBars.length);
            if (last4h) upsertAssetFreshness(asset.id, '4h', last4h.date, marketTime, fetchedAt, bars4h.length);
            count = timeframe === '4h' ? bars4h.length : targetBars.length;
            targetBars = timeframe === '4h' ? bars4h : targetBars;
          } else {
            count = upsertBarsTf(timeframe, targetBars);
          }
        } else {
          count = upsertBarsTf(timeframe, targetBars);
        }

        const latest = targetBars[targetBars.length - 1];
        if (latest) {
          upsertAssetFreshness(asset.id, timeframe, latest.date, marketTime, fetchedAt, targetBars.length);
        }

        return { symbol: asset.symbol, count, dropped, warnings: validation.warnings };
      })
    );

    for (let j = 0; j < results.length; j++) {
      const r = results[j];
      const asset = chunk[j];
      if (r.status === 'fulfilled') {
        processed++;
        barsInserted += r.value.count;
        unclosedDropped += r.value.dropped;
        if (r.value.warnings.length > 0) {
          warnings.push(...r.value.warnings.slice(-2));
        }
      } else {
        errors.push(`${asset.symbol}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
      }
    }
  }

  lastUnclosedDroppedByTf.set(timeframe, unclosedDropped);
  return { processed, barsInserted, unclosedDropped, errors, warnings };
}

export function getFreshnessSummary(timeframe: Timeframe): FreshnessSummary {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT af.asset_id, a.symbol, a.asset_class, af.timeframe, af.last_bar_time, af.market_time, af.fetched_at, af.bar_count
       FROM asset_freshness af
       JOIN assets a ON a.id = af.asset_id
       WHERE af.timeframe = ? AND a.active = 1 AND a.asset_class != 'benchmark'`
    )
    .all(timeframe) as Array<{
    asset_id: number;
    symbol: string;
    asset_class: string;
    timeframe: Timeframe;
    last_bar_time: string;
    market_time: string | null;
    fetched_at: string;
    bar_count: number;
  }>;

  // Fallback for 1d if prices_daily existed before asset_freshness table was added
  if (rows.length === 0 && timeframe === '1d') {
    const fallback = db
      .prepare(
        `SELECT a.id as asset_id, a.symbol, a.asset_class, MAX(p.date) as last_bar_time, COUNT(*) as bar_count
         FROM assets a
         JOIN prices_daily p ON p.asset_id = a.id
         WHERE a.active = 1 AND a.asset_class != 'benchmark'
         GROUP BY a.id`
      )
      .all() as Array<{ asset_id: number; symbol: string; asset_class: string; last_bar_time: string; bar_count: number }>;

    const lastRun = db
      .prepare("SELECT finished_at FROM pipeline_runs WHERE status IN ('completed','partial') ORDER BY finished_at DESC LIMIT 1")
      .get() as { finished_at: string | null } | undefined;

    for (const f of fallback) {
      rows.push({
        asset_id: f.asset_id,
        symbol: f.symbol,
        asset_class: f.asset_class,
        timeframe: '1d',
        last_bar_time: f.last_bar_time,
        market_time: null,
        fetched_at: lastRun?.finished_at ?? new Date().toISOString(),
        bar_count: f.bar_count,
      });
    }
  }

  const dataSources = getActiveSourceLabels();
  const byClass: FreshnessSummary['byClass'] = {};
  let latestBarOverall: string | null = null;
  let lastFetchedAt: string | null = null;

  for (const r of rows) {
    if (!latestBarOverall || r.last_bar_time > latestBarOverall) latestBarOverall = r.last_bar_time;
    if (!lastFetchedAt || r.fetched_at > lastFetchedAt) lastFetchedAt = r.fetched_at;

    const bucket = byClass[r.asset_class] ?? {
      assetsCount: 0,
      latestBarTime: null,
      latestMarketTime: null,
      lastFetchedAt: null,
      sourceLabel: dataSources[r.asset_class] ?? 'Yahoo Finance (Unofficial)',
    };
    bucket.assetsCount++;
    if (!bucket.latestBarTime || r.last_bar_time > bucket.latestBarTime) bucket.latestBarTime = r.last_bar_time;
    if (r.market_time && (!bucket.latestMarketTime || r.market_time > bucket.latestMarketTime)) {
      bucket.latestMarketTime = r.market_time;
    }
    if (!bucket.lastFetchedAt || r.fetched_at > bucket.lastFetchedAt) bucket.lastFetchedAt = r.fetched_at;
    byClass[r.asset_class] = bucket;
  }

  const expectedClosedBar = getExpectedClosedBar(timeframe, 'any');
  const stockExpected = getExpectedClosedBar(timeframe, 'stock');
  const stockLatest = byClass.stock?.latestBarTime ?? null;

  let status: FreshnessSummary['status'] = 'Stale';
  let statusReason = `No ingested ${timeframe} bars found yet.`;

  if (lastFetchedAt && latestBarOverall) {
    const ageMs = Date.now() - new Date(lastFetchedAt).getTime();
    const ageMin = Math.round(ageMs / 60000);
    const maxCurrentMin = timeframe === '1h' || timeframe === '4h' ? 45 : 18 * 60;
    const maxAgingMin = timeframe === '1h' || timeframe === '4h' ? 180 : 48 * 60;

    // Also verify whether the latest closed bar actually caught up to the expected exchange close
    const barIsLagging =
      stockLatest != null &&
      stockLatest.slice(0, timeframe === '1d' || timeframe === '1wk' ? 10 : 16) <
        stockExpected.slice(0, timeframe === '1d' || timeframe === '1wk' ? 10 : 16);

    const lagNote = barIsLagging ? ` · equities behind expected closed bar (${stockExpected})` : '';

    if (ageMin <= maxCurrentMin && !barIsLagging) {
      status = 'Current';
      statusReason =
        ageMin < 1
          ? `Closed bars current through ${latestBarOverall} (synced just now).`
          : `Closed bars current through ${latestBarOverall} · synced ${ageMin}m ago.`;
    } else if (ageMin <= maxAgingMin) {
      status = 'Aging';
      const hrs = Math.round(ageMin / 60);
      statusReason = `Synced ${ageMin < 60 ? `${ageMin}m` : `${hrs}h`} ago · latest bar ${latestBarOverall}${lagNote}.`;
    } else {
      status = 'Stale';
      const hrs = Math.round(ageMin / 60);
      statusReason = `Last synced ${hrs}h ago · latest bar ${latestBarOverall}${lagNote}.`;
    }
  }

  const sched = schedulerStatusProvider?.() ?? { enabled: false, nextRunAt: null };

  return {
    timeframe,
    status,
    statusReason,
    lastFetchedAt,
    latestBarOverall,
    expectedClosedBar,
    unclosedBarsDropped: lastUnclosedDroppedByTf.get(timeframe) ?? 0,
    dataSources,
    schedulerEnabled: sched.enabled,
    nextScheduledCheckAt: sched.nextRunAt,
    byClass,
  };
}

let cachedPerpMap: { fetchedAtMs: number; map: Map<string, CryptoFuturesContractMeta> } | null = null;
const cachedOiMap = new Map<string, { fetchedAtMs: number; units: number }>();

export function toPerpSymbol(symbol: string): string {
  const base = symbol.replace(/-USD$/i, '').replace(/USDT$/i, '').toUpperCase();
  return `${base}USDT`;
}

export async function fetchBinancePerpTelemetryMap(): Promise<Map<string, CryptoFuturesContractMeta>> {
  const now = Date.now();
  if (cachedPerpMap && now - cachedPerpMap.fetchedAtMs < 30_000) {
    return cachedPerpMap.map;
  }

  const map = new Map<string, CryptoFuturesContractMeta>();
  try {
    const res = await fetchWithRetry('https://fapi.binance.com/fapi/v1/premiumIndex', 2, 400);
    const list = (await res.json()) as Array<{
      symbol: string;
      markPrice: string;
      indexPrice: string;
      lastFundingRate: string;
      nextFundingTime: number;
    }>;
    const fetchedAt = new Date().toISOString();
    for (const row of list) {
      if (!row.symbol.endsWith('USDT')) continue;
      const mark = Number(row.markPrice);
      const idx = Number(row.indexPrice);
      const fr = Number(row.lastFundingRate);
      if (!Number.isFinite(mark) || mark <= 0) continue;
      const basisPct = idx > 0 ? ((mark - idx) / idx) * 100 : 0;
      const frPct = fr * 100;
      map.set(row.symbol, {
        perpSymbol: row.symbol,
        markPrice: mark,
        indexPrice: idx > 0 ? idx : mark,
        basisPct: Number(basisPct.toFixed(4)),
        fundingRate: fr,
        fundingRatePct: Number(frPct.toFixed(4)),
        annualizedFundingPct: Number((frPct * 3 * 365).toFixed(2)),
        nextFundingTime: row.nextFundingTime ? new Date(row.nextFundingTime).toISOString() : null,
        openInterestUnits: null,
        openInterestUsd: null,
        fetchedAt,
      });
    }
    cachedPerpMap = { fetchedAtMs: now, map };
  } catch {
    if (cachedPerpMap) return cachedPerpMap.map;
  }
  return map;
}

export async function fetchCryptoFuturesContract(symbol: string): Promise<CryptoFuturesContractMeta | null> {
  const perpSymbol = toPerpSymbol(symbol);
  const map = await fetchBinancePerpTelemetryMap();
  const base = map.get(perpSymbol);
  if (!base) return null;

  const now = Date.now();
  const cachedOi = cachedOiMap.get(perpSymbol);
  let oiUnits = cachedOi && now - cachedOi.fetchedAtMs < 30_000 ? cachedOi.units : null;

  if (oiUnits == null) {
    try {
      const res = await fetchWithRetry(
        `https://fapi.binance.com/fapi/v1/openInterest?symbol=${encodeURIComponent(perpSymbol)}`,
        2,
        300
      );
      const payload = (await res.json()) as { openInterest?: string };
      const parsed = Number(payload.openInterest);
      if (Number.isFinite(parsed) && parsed > 0) {
        oiUnits = parsed;
        cachedOiMap.set(perpSymbol, { fetchedAtMs: now, units: parsed });
      }
    } catch {
      oiUnits = cachedOi?.units ?? null;
    }
  }

  return {
    ...base,
    openInterestUnits: oiUnits != null ? Number(oiUnits.toFixed(2)) : null,
    openInterestUsd: oiUnits != null ? Number((oiUnits * base.markPrice).toFixed(0)) : null,
  };
}
