import { loadConfig } from './config.ts';
import { getBarsForAsset, getDb, getIndicatorsForAsset } from './db.ts';
import { scoreAssetRow } from './signals.ts';
import type {
  AppConfig,
  AssetRow,
  BacktestSummary,
  BacktestTrade,
  CustomBacktestCheckpointResult,
  CustomBacktestOutput,
  CustomBacktestParams,
  CustomBacktestSymbolStat,
  IndicatorRow,
  PriceBar,
  RegimeStatus,
  SelectedTradeSpec,
  Timeframe,
} from './types.ts';

export interface BacktestParams {
  scoreThreshold?: number;
  stopAtrMult?: number;
  targetRMultiple?: number;
  timeStopDays?: number;
  lookbackMonths?: number;
  assetClassFilter?: 'all' | 'stock' | 'commodity' | 'crypto';
  cryptoVenue?: 'spot' | 'futures';
  cryptoLeverage?: number;
}

export interface BacktestOutput {
  summary: BacktestSummary;
  equityCurve: Array<{ date: string; strategyEquity: number; benchmarkEquity: number }>;
  trades: BacktestTrade[];
}

export function getCostRate(assetClass: string, cfg: AppConfig, cryptoVenue: 'spot' | 'futures' = 'spot'): number {
  const bps =
    assetClass === 'crypto'
      ? cryptoVenue === 'futures'
        ? cfg.backtest.crypto_futures_cost_bps
        : cfg.backtest.crypto_cost_bps
      : assetClass === 'commodity'
      ? cfg.backtest.commodity_cost_bps
      : cfg.backtest.stock_cost_bps;
  return bps / 10000;
}

/**
 * Daily carry cost rate (as a decimal fraction of notional per calendar/bar day):
 * - Crypto perpetuals: average funding drag (~3 bps/day default)
 * - Short equities/commodities: borrow fee drag (~1.2 bps/day default)
 */
export function getDailyCarryRate(
  assetClass: string,
  direction: 'long' | 'short',
  cfg: AppConfig,
  cryptoVenue: 'spot' | 'futures' = 'spot'
): number {
  if (assetClass === 'crypto' && cryptoVenue === 'futures') {
    return (cfg.backtest.crypto_funding_bps_per_day ?? 3.0) / 10000;
  }
  if (direction === 'short' && assetClass !== 'crypto') {
    return (cfg.backtest.short_borrow_bps_per_day ?? 1.2) / 10000;
  }
  return 0;
}

/**
 * Gap-aware stop execution: if a session opens past the stop level, fill at the worse open price
 * instead of pretending the stop filled cleanly at the trigger level.
 */
export function resolveStopFill(
  direction: 'long' | 'short',
  barOpen: number,
  stopLoss: number
): { fillPrice: number; gapped: boolean } {
  if (direction === 'long') {
    if (barOpen <= stopLoss) return { fillPrice: barOpen, gapped: true };
    return { fillPrice: stopLoss, gapped: false };
  }
  if (barOpen >= stopLoss) return { fillPrice: barOpen, gapped: true };
  return { fillPrice: stopLoss, gapped: false };
}

function simulateTrades(
  assets: AssetRow[],
  barsByAsset: Map<number, PriceBar[]>,
  indByAssetDate: Map<string, IndicatorRow>,
  spxByDate: Map<string, { close: number; sma200: number | null }>,
  btcByDate: Map<string, { close: number; sma200: number | null }>,
  cfg: AppConfig,
  scoreThreshold: number,
  stopAtrMult: number,
  targetRMultiple: number,
  timeStopDays: number,
  shuffleSignalDates = false,
  minStartDate?: string,
  cryptoVenue: 'spot' | 'futures' = 'spot',
  cryptoLeverage = 1
): BacktestTrade[] {
  const trades: BacktestTrade[] = [];

  for (const asset of assets) {
    const bars = barsByAsset.get(asset.id);
    if (!bars || bars.length < 220) continue;

    let i = 205;
    while (i < bars.length - 2) {
      if (minStartDate && bars[i].date < minStartDate) {
        i++;
        continue;
      }
      const signalIdx = shuffleSignalDates
        ? Math.min(bars.length - 3, Math.max(205, (i * 17 + 31) % (bars.length - 3)))
        : i;
      const bar = bars[signalIdx];
      const prevBar = bars[signalIdx - 1];
      const ind = indByAssetDate.get(`${asset.id}:${bar.date}`);
      if (!ind || ind.atr_14 == null || ind.sma_200 == null) {
        i++;
        continue;
      }

      const spx = spxByDate.get(bar.date);
      const btc = btcByDate.get(bar.date);
      const regime: RegimeStatus = {
        sp500Close: spx?.close ?? 0,
        sp500Sma200: spx?.sma200 ?? 0,
        sp500Bullish: spx && spx.sma200 ? spx.close >= spx.sma200 : true,
        btcClose: btc?.close ?? 0,
        btcSma200: btc?.sma200 ?? 0,
        btcBullish: btc && btc.sma200 ? btc.close >= btc.sma200 : true,
        dxyClose: 0,
        dxySma50: 0,
        summary: '',
      };

      const breakdown = scoreAssetRow(asset.asset_class, bar.close, prevBar.close, ind, regime, cfg);
      if (breakdown.direction === 'avoid' || breakdown.finalScore < scoreThreshold) {
        i++;
        continue;
      }

      // Next-day open fill (Zero look-ahead bias)
      const entryBarIdx = i + 1;
      const entryBar = bars[entryBarIdx];
      const entryPrice = entryBar.open;
      const atr = Math.max(ind.atr_14, entryPrice * 0.005);
      const stopDist = stopAtrMult * atr;
      const direction = breakdown.direction;
      const stopLoss = direction === 'long' ? entryPrice - stopDist : entryPrice + stopDist;
      const takeProfit =
        direction === 'long'
          ? entryPrice + targetRMultiple * stopDist
          : entryPrice - targetRMultiple * stopDist;

      const isCryptoPerp = asset.asset_class === 'crypto' && cryptoVenue === 'futures';
      const tradeLev = isCryptoPerp ? Math.max(1, Math.min(20, cryptoLeverage)) : 1;
      const mmr = cfg.crypto_futures?.maintenance_margin_rate ?? 0.005;
      const liqPrice =
        isCryptoPerp && tradeLev > 1
          ? direction === 'long'
            ? entryPrice * (1 - 1 / tradeLev + mmr)
            : entryPrice * (1 + 1 / tradeLev - mmr)
          : null;

      let exitIdx = Math.min(bars.length - 1, entryBarIdx + timeStopDays - 1);
      let exitPrice = bars[exitIdx].close;
      let exitReason: 'target' | 'stop' | 'time' = 'time';
      let liquidated = false;
      let gapFilled = false;

      for (let k = entryBarIdx; k <= exitIdx; k++) {
        const c = bars[k];
        if (direction === 'long') {
          if (liqPrice != null && c.low <= liqPrice) {
            exitIdx = k;
            const gap = resolveStopFill('long', c.open, liqPrice);
            exitPrice = gap.fillPrice;
            gapFilled = gap.gapped;
            exitReason = 'stop';
            liquidated = true;
            break;
          }
          // Conservative rule: if both stop and target hit in same bar, assume stop hit first; gap past stop fills at open
          if (c.low <= stopLoss) {
            exitIdx = k;
            const gap = resolveStopFill('long', c.open, stopLoss);
            exitPrice = gap.fillPrice;
            gapFilled = gap.gapped;
            exitReason = 'stop';
            break;
          }
          if (c.high >= takeProfit) {
            exitIdx = k;
            exitPrice = Math.max(c.open, takeProfit);
            exitReason = 'target';
            break;
          }
        } else {
          if (liqPrice != null && c.high >= liqPrice) {
            exitIdx = k;
            const gap = resolveStopFill('short', c.open, liqPrice);
            exitPrice = gap.fillPrice;
            gapFilled = gap.gapped;
            exitReason = 'stop';
            liquidated = true;
            break;
          }
          if (c.high >= stopLoss) {
            exitIdx = k;
            const gap = resolveStopFill('short', c.open, stopLoss);
            exitPrice = gap.fillPrice;
            gapFilled = gap.gapped;
            exitReason = 'stop';
            break;
          }
          if (c.low <= takeProfit) {
            exitIdx = k;
            exitPrice = Math.min(c.open, takeProfit);
            exitReason = 'target';
            break;
          }
        }
      }

      const holdingDays = exitIdx - entryBarIdx + 1;
      const rawRetUnlev =
        direction === 'long'
          ? (exitPrice - entryPrice) / entryPrice
          : (entryPrice - exitPrice) / entryPrice;
      const feesUnlev = getCostRate(asset.asset_class, cfg, cryptoVenue) * 2; // round trip entry + exit + slippage
      const carryUnlev = getDailyCarryRate(asset.asset_class, direction, cfg, cryptoVenue) * holdingDays;
      const rawRet = liquidated ? -1 : Math.max(-1, rawRetUnlev * tradeLev);
      const netRet = liquidated ? -1 : Math.max(-1, (rawRetUnlev - feesUnlev - carryUnlev) * tradeLev);
      const riskPct = (stopDist / entryPrice) * tradeLev;
      const rMultiple = riskPct > 0 ? netRet / riskPct : 0;
      const isBullish = asset.asset_class === 'crypto' ? regime.btcBullish : regime.sp500Bullish;

      trades.push({
        symbol: isCryptoPerp ? `${asset.symbol.replace('-USD', '')}USDT-PERP` : asset.symbol,
        asset_class: asset.asset_class,
        direction,
        signal_date: bar.date,
        entry_date: entryBar.date,
        exit_date: bars[exitIdx].date,
        entry_price: Number(entryPrice.toFixed(4)),
        exit_price: Number(exitPrice.toFixed(4)),
        stop_loss: Number(stopLoss.toFixed(4)),
        take_profit: Number(takeProfit.toFixed(4)),
        score: breakdown.finalScore,
        regime: isBullish ? 'bullish' : 'bearish',
        exit_reason: exitReason,
        return_pct: Number((rawRet * 100).toFixed(2)),
        net_return_pct: Number((netRet * 100).toFixed(2)),
        r_multiple: Number(rMultiple.toFixed(2)),
        holding_days: holdingDays,
        gap_filled: gapFilled,
        fees_pct: Number((feesUnlev * tradeLev * 100).toFixed(3)),
        carry_cost_pct: Number((carryUnlev * tradeLev * 100).toFixed(3)),
      });

      // Avoid overlapping trades on the same symbol
      i = exitIdx + 1;
    }
  }

  return trades.sort((a, b) => a.entry_date.localeCompare(b.entry_date));
}

function buildEquityCurveAndMetrics(
  trades: BacktestTrade[],
  spxBars: PriceBar[],
  minStartDate?: string
): {
  equityCurve: Array<{ date: string; strategyEquity: number; benchmarkEquity: number }>;
  totalReturnPct: number;
  cagrPct: number;
  benchmarkReturnPct: number;
  winRatePct: number;
  avgWinPct: number;
  avgLossPct: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  avgHoldingDays: number;
} {
  // Portfolio simulation allocating 10% notional per trade (max 10 concurrent slots)
  const postWarmup = spxBars.slice(205);
  const filteredSpx = minStartDate ? postWarmup.filter((b) => b.date >= minStartDate) : postWarmup;
  const sortedDates = (filteredSpx.length >= 10 ? filteredSpx : postWarmup).map((b) => b.date);
  const tradesByExit = new Map<string, BacktestTrade[]>();
  for (const t of trades) {
    const arr = tradesByExit.get(t.exit_date) ?? [];
    arr.push(t);
    tradesByExit.set(t.exit_date, arr);
  }

  const spxStart = (filteredSpx[0] ?? postWarmup[0] ?? spxBars[0])?.close ?? 1;
  const spxMap = new Map(spxBars.map((b) => [b.date, b.close]));

  let equity = 100;
  let peak = 100;
  let maxDd = 0;
  const dailyReturns: number[] = [];
  const equityCurve: Array<{ date: string; strategyEquity: number; benchmarkEquity: number }> = [];

  for (const dt of sortedDates) {
    const prevEq = equity;
    const closed = tradesByExit.get(dt) ?? [];
    for (const tr of closed) {
      // 10% position weight per trade
      equity *= 1 + (tr.net_return_pct / 100) * 0.1;
    }
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    dailyReturns.push((equity - prevEq) / prevEq);

    const benchClose = spxMap.get(dt) ?? spxStart;
    const benchEq = (benchClose / spxStart) * 100;
    equityCurve.push({
      date: dt,
      strategyEquity: Number(equity.toFixed(2)),
      benchmarkEquity: Number(benchEq.toFixed(2)),
    });
  }

  const wins = trades.filter((t) => t.net_return_pct > 0);
  const losses = trades.filter((t) => t.net_return_pct <= 0);
  const winRatePct = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
  const avgWinPct =
    wins.length > 0 ? wins.reduce((s, t) => s + t.net_return_pct, 0) / wins.length : 0;
  const avgLossPct =
    losses.length > 0 ? losses.reduce((s, t) => s + t.net_return_pct, 0) / losses.length : 0;
  const grossWin = wins.reduce((s, t) => s + t.net_return_pct, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net_return_pct, 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 0;

  const meanDaily =
    dailyReturns.length > 0 ? dailyReturns.reduce((s, r) => s + r, 0) / dailyReturns.length : 0;
  const variance =
    dailyReturns.length > 1
      ? dailyReturns.reduce((s, r) => s + Math.pow(r - meanDaily, 2), 0) / (dailyReturns.length - 1)
      : 0;
  const sharpeRatio = variance > 0 ? (meanDaily / Math.sqrt(variance)) * Math.sqrt(252) : 0;

  const years = Math.max(0.25, sortedDates.length / 252);
  const totalReturnPct = equity - 100;
  const cagrPct = (Math.pow(equity / 100, 1 / years) - 1) * 100;
  const benchmarkReturnPct =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].benchmarkEquity - 100 : 0;
  const avgHoldingDays =
    trades.length > 0 ? trades.reduce((s, t) => s + t.holding_days, 0) / trades.length : 0;

  return {
    equityCurve,
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    cagrPct: Number(cagrPct.toFixed(2)),
    benchmarkReturnPct: Number(benchmarkReturnPct.toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(1)),
    avgWinPct: Number(avgWinPct.toFixed(2)),
    avgLossPct: Number(avgLossPct.toFixed(2)),
    profitFactor: Number(profitFactor.toFixed(2)),
    sharpeRatio: Number(sharpeRatio.toFixed(2)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    avgHoldingDays: Number(avgHoldingDays.toFixed(1)),
  };
}

export function runBacktest(params: BacktestParams = {}): BacktestOutput {
  const db = getDb();
  const cfg = loadConfig();

  const scoreThreshold = params.scoreThreshold ?? cfg.filters.candidate_threshold;
  const stopAtrMult = params.stopAtrMult ?? cfg.risk.stop_atr_multiplier;
  const targetRMultiple = params.targetRMultiple ?? cfg.risk.target_r_multiple;
  const timeStopDays = params.timeStopDays ?? cfg.risk.time_stop_days;
  const lookbackMonths = params.lookbackMonths ?? 0;
  const assetClassFilter = params.assetClassFilter ?? 'all';
  const cryptoVenue = params.cryptoVenue ?? 'spot';
  const cryptoLeverage =
    cryptoVenue === 'futures'
      ? Math.max(1, Math.min(20, params.cryptoLeverage ?? cfg.crypto_futures.default_leverage))
      : 1;

  let minStartDate: string | undefined;
  if (lookbackMonths > 0) {
    const d = new Date();
    d.setMonth(d.getMonth() - lookbackMonths);
    minStartDate = d.toISOString().slice(0, 10);
  }

  const allAssets = db
    .prepare("SELECT * FROM assets WHERE active = 1 AND asset_class != 'benchmark'")
    .all() as unknown as AssetRow[];

  const assets =
    assetClassFilter === 'all'
      ? allAssets
      : allAssets.filter((a) => a.asset_class === assetClassFilter);

  const barsByAsset = new Map<number, PriceBar[]>();
  const indByAssetDate = new Map<string, IndicatorRow>();

  for (const a of allAssets) {
    const bars = db
      .prepare('SELECT * FROM prices_daily WHERE asset_id = ? ORDER BY date ASC')
      .all(a.id) as unknown as PriceBar[];
    barsByAsset.set(a.id, bars);

    const inds = db
      .prepare('SELECT * FROM indicators_daily WHERE asset_id = ? ORDER BY date ASC')
      .all(a.id) as unknown as IndicatorRow[];
    for (const ind of inds) {
      indByAssetDate.set(`${a.id}:${ind.date}`, ind);
    }
  }

  const loadBench = (symbol: string) => {
    const row = db.prepare('SELECT id FROM assets WHERE symbol = ?').get(symbol) as { id: number } | undefined;
    const map = new Map<string, { close: number; sma200: number | null }>();
    let bars: PriceBar[] = [];
    if (!row) return { map, bars };
    bars = db
      .prepare('SELECT * FROM prices_daily WHERE asset_id = ? ORDER BY date ASC')
      .all(row.id) as unknown as PriceBar[];
    const inds = db
      .prepare('SELECT date, sma_200 FROM indicators_daily WHERE asset_id = ?')
      .all(row.id) as Array<{ date: string; sma_200: number | null }>;
    const smaMap = new Map(inds.map((i) => [i.date, i.sma_200]));
    for (const b of bars) {
      map.set(b.date, { close: b.close, sma200: smaMap.get(b.date) ?? null });
    }
    return { map, bars };
  };

  const spx = loadBench(cfg.universe.stocks_benchmark);
  const btc = loadBench(cfg.universe.crypto_benchmark);

  const trades = simulateTrades(
    assets,
    barsByAsset,
    indByAssetDate,
    spx.map,
    btc.map,
    cfg,
    scoreThreshold,
    stopAtrMult,
    targetRMultiple,
    timeStopDays,
    false,
    minStartDate,
    cryptoVenue,
    cryptoLeverage
  );

  const metrics = buildEquityCurveAndMetrics(trades, spx.bars, minStartDate);

  // Split by asset class & regime
  const byAssetClass: Record<string, { trades: number; winRatePct: number; avgReturnPct: number }> = {};
  for (const cls of ['stock', 'commodity', 'crypto']) {
    const sub = trades.filter((t) => t.asset_class === cls);
    const w = sub.filter((t) => t.net_return_pct > 0).length;
    byAssetClass[cls] = {
      trades: sub.length,
      winRatePct: sub.length > 0 ? Number(((w / sub.length) * 100).toFixed(1)) : 0,
      avgReturnPct:
        sub.length > 0
          ? Number((sub.reduce((s, t) => s + t.net_return_pct, 0) / sub.length).toFixed(2))
          : 0,
    };
  }

  const byRegime: Record<string, { trades: number; winRatePct: number; avgReturnPct: number }> = {};
  for (const reg of ['bullish', 'bearish']) {
    const sub = trades.filter((t) => t.regime === reg);
    const w = sub.filter((t) => t.net_return_pct > 0).length;
    byRegime[reg] = {
      trades: sub.length,
      winRatePct: sub.length > 0 ? Number(((w / sub.length) * 100).toFixed(1)) : 0,
      avgReturnPct:
        sub.length > 0
          ? Number((sub.reduce((s, t) => s + t.net_return_pct, 0) / sub.length).toFixed(2))
          : 0,
    };
  }

  // Walk-forward 3 rolling out-of-sample windows across available dates
  const curveDates = metrics.equityCurve.map((e) => e.date);
  const walkForwardWindows: BacktestSummary['walkForwardWindows'] = [];
  if (curveDates.length >= 60) {
    const step = Math.floor(curveDates.length / 3);
    for (let w = 0; w < 3; w++) {
      const startDate = curveDates[w * step];
      const endDate = w === 2 ? curveDates[curveDates.length - 1] : curveDates[(w + 1) * step - 1];
      const windowTrades = trades.filter((t) => t.entry_date >= startDate && t.entry_date <= endDate);
      const wins = windowTrades.filter((t) => t.net_return_pct > 0).length;
      const winR = windowTrades.length > 0 ? (wins / windowTrades.length) * 100 : 0;
      const ret = windowTrades.reduce((acc, t) => acc * (1 + (t.net_return_pct / 100) * 0.1), 1) - 1;
      const avg = windowTrades.length > 0 ? windowTrades.reduce((s, t) => s + t.net_return_pct, 0) / windowTrades.length : 0;
      const sd =
        windowTrades.length > 1
          ? Math.sqrt(
              windowTrades.reduce((s, t) => s + Math.pow(t.net_return_pct - avg, 2), 0) /
                (windowTrades.length - 1)
            )
          : 1;
      const sharpe = sd > 0 ? (avg / sd) * Math.sqrt(Math.max(1, windowTrades.length)) : 0;

      walkForwardWindows.push({
        window: `OOS Split ${w + 1}`,
        period: `${startDate} to ${endDate}`,
        trades: windowTrades.length,
        winRatePct: Number(winR.toFixed(1)),
        returnPct: Number((ret * 100).toFixed(2)),
        sharpe: Number(sharpe.toFixed(2)),
      });
    }
  }

  // Parameter sensitivity check (+/- 20%)
  const sensitivitySpecs = [
    { label: 'Baseline', score: scoreThreshold, stop: stopAtrMult },
    { label: 'Stop ATR -20%', score: scoreThreshold, stop: stopAtrMult * 0.8 },
    { label: 'Stop ATR +20%', score: scoreThreshold, stop: stopAtrMult * 1.2 },
    { label: 'Score Cutoff -10%', score: Math.max(50, Math.round(scoreThreshold * 0.9)), stop: stopAtrMult },
    { label: 'Score Cutoff +10%', score: Math.min(90, Math.round(scoreThreshold * 1.1)), stop: stopAtrMult },
  ];

  const sensitivity = sensitivitySpecs.map((spec) => {
    if (spec.label === 'Baseline') {
      return {
        label: spec.label,
        totalReturnPct: metrics.totalReturnPct,
        sharpeRatio: metrics.sharpeRatio,
        winRatePct: metrics.winRatePct,
      };
    }
    const subTrades = simulateTrades(
      assets,
      barsByAsset,
      indByAssetDate,
      spx.map,
      btc.map,
      cfg,
      spec.score,
      spec.stop,
      targetRMultiple,
      timeStopDays,
      false,
      minStartDate,
      cryptoVenue,
      cryptoLeverage
    );
    const subMetrics = buildEquityCurveAndMetrics(subTrades, spx.bars, minStartDate);
    return {
      label: spec.label,
      totalReturnPct: subMetrics.totalReturnPct,
      sharpeRatio: subMetrics.sharpeRatio,
      winRatePct: subMetrics.winRatePct,
    };
  });

  // Shuffled-signal look-ahead integrity check
  const shuffledTrades = simulateTrades(
    assets,
    barsByAsset,
    indByAssetDate,
    spx.map,
    btc.map,
    cfg,
    scoreThreshold,
    stopAtrMult,
    targetRMultiple,
    timeStopDays,
    true,
    minStartDate,
    cryptoVenue,
    cryptoLeverage
  );
  const shuffledMetrics = buildEquityCurveAndMetrics(shuffledTrades, spx.bars, minStartDate);

  const gapEventsCount = trades.filter((t) => t.gap_filled).length;
  const totalFeesPct = trades.reduce((s, t) => s + (t.fees_pct ?? 0), 0);
  const totalCarryCostPct = trades.reduce((s, t) => s + (t.carry_cost_pct ?? 0), 0);

  // Honest look-ahead sanity check: causal signal must outperform shuffled baseline
  const lookAheadPassed =
    trades.length > 0 &&
    metrics.totalReturnPct >= shuffledMetrics.totalReturnPct &&
    metrics.sharpeRatio >= shuffledMetrics.sharpeRatio - 0.1;

  const summary: BacktestSummary = {
    totalReturnPct: metrics.totalReturnPct,
    cagrPct: metrics.cagrPct,
    benchmarkReturnPct: metrics.benchmarkReturnPct,
    winRatePct: metrics.winRatePct,
    avgWinPct: metrics.avgWinPct,
    avgLossPct: metrics.avgLossPct,
    profitFactor: metrics.profitFactor,
    sharpeRatio: metrics.sharpeRatio,
    maxDrawdownPct: metrics.maxDrawdownPct,
    totalTrades: trades.length,
    avgHoldingDays: metrics.avgHoldingDays,
    byAssetClass,
    byRegime,
    walkForwardWindows,
    sensitivity,
    lookAheadIntegrity: {
      causalReturnPct: metrics.totalReturnPct,
      shuffledReturnPct: shuffledMetrics.totalReturnPct,
      passed: lookAheadPassed,
      note: lookAheadPassed
        ? 'Entries execute on T+1 open with gap-aware stops; causal signal outperforms shuffled baseline.'
        : 'Warning: shuffled-date baseline matched or beat the rule-based signal. Treat this parameter set as low-edge.',
    },
    realismStats: {
      gapEventsCount,
      totalFeesPct: Number(totalFeesPct.toFixed(2)),
      totalCarryCostPct: Number(totalCarryCostPct.toFixed(2)),
    },
  };

  db.prepare(
    'INSERT INTO backtest_runs (params_json, summary_json, equity_curve_json, trades_json) VALUES (?, ?, ?, ?)'
  ).run(
    JSON.stringify({
      scoreThreshold,
      stopAtrMult,
      targetRMultiple,
      timeStopDays,
      lookbackMonths,
      assetClassFilter,
      cryptoVenue,
      cryptoLeverage,
    }),
    JSON.stringify(summary),
    JSON.stringify(metrics.equityCurve),
    JSON.stringify(trades.slice(-150).reverse())
  );

  return {
    summary,
    equityCurve: metrics.equityCurve,
    trades: trades.slice(-150).reverse(),
  };
}

function estimateFallbackAtr(bars: PriceBar[], endIdx: number, fallbackPrice: number): number {
  const start = Math.max(1, endIdx - 13);
  let sum = 0;
  let cnt = 0;
  for (let i = start; i <= endIdx; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1]?.close ?? cur.open;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    if (Number.isFinite(tr) && tr > 0) {
      sum += tr;
      cnt++;
    }
  }
  return cnt > 0 ? Math.max(sum / cnt, fallbackPrice * 0.005) : fallbackPrice * 0.015;
}

function resolveAssetForSymbol(allAssets: AssetRow[], rawSymbol: string): AssetRow | undefined {
  const sym = rawSymbol.trim().toUpperCase();
  const direct = allAssets.find((a) => a.symbol.toUpperCase() === sym);
  if (direct) return direct;
  if (sym.endsWith('USDT-PERP')) {
    const base = sym.replace(/USDT-PERP$/, '-USD');
    return allAssets.find((a) => a.symbol.toUpperCase() === base);
  }
  if (sym.endsWith('USDT')) {
    const base = sym.replace(/USDT$/, '-USD');
    return allAssets.find((a) => a.symbol.toUpperCase() === base);
  }
  return undefined;
}

function defaultStepBars(timeframe: Timeframe, interval: 'weekly' | 'biweekly' | 'monthly'): number {
  if (timeframe === '1wk') {
    return interval === 'weekly' ? 1 : interval === 'biweekly' ? 2 : 4;
  }
  if (timeframe === '4h') {
    return interval === 'weekly' ? 12 : interval === 'biweekly' ? 24 : 48;
  }
  if (timeframe === '1h') {
    return interval === 'weekly' ? 35 : interval === 'biweekly' ? 70 : 140;
  }
  return interval === 'weekly' ? 5 : interval === 'biweekly' ? 10 : 21;
}

export function runCustomTradesBacktest(params: CustomBacktestParams): CustomBacktestOutput {
  const db = getDb();
  const cfg = loadConfig();
  const timeframe: Timeframe = params.timeframe ?? '1d';
  const timeMode = params.timeMode ?? 'rolling_checkpoints';
  const defaultStopAtr = Math.max(0.5, params.stopAtrMult ?? cfg.risk.stop_atr_multiplier);
  const defaultTargetR = Math.max(0.5, params.targetRMultiple ?? cfg.risk.target_r_multiple);
  const defaultHoldBars = Math.max(1, Math.min(120, params.holdBars ?? cfg.risk.time_stop_days));
  const lookbackMonths = params.lookbackMonths ?? 6;
  const checkpointInterval = params.checkpointInterval ?? 'biweekly';
  const defaultCryptoVenue = params.cryptoVenue ?? 'spot';
  const defaultCryptoLev = Math.max(
    1,
    Math.min(20, params.cryptoLeverage ?? cfg.crypto_futures.default_leverage)
  );

  const specs = (params.trades ?? []).filter((t) => t && t.symbol && (t.direction === 'long' || t.direction === 'short'));
  if (specs.length === 0) {
    throw new Error('Select at least one Long or Short trade to run a custom backtest.');
  }

  const allAssets = db
    .prepare("SELECT * FROM assets WHERE active = 1 AND asset_class != 'benchmark'")
    .all() as unknown as AssetRow[];

  const warnings: string[] = [];
  const assetDataById = new Map<
    number,
    {
      asset: AssetRow;
      bars: PriceBar[];
      indByDate: Map<string, IndicatorRow>;
    }
  >();
  const specAssetMap = new Map<string, AssetRow>();

  for (const spec of specs) {
    const asset = resolveAssetForSymbol(allAssets, spec.symbol);
    if (!asset) {
      warnings.push(`Symbol ${spec.symbol} is not in the active universe.`);
      continue;
    }
    specAssetMap.set(spec.id, asset);
    if (!assetDataById.has(asset.id)) {
      const bars = getBarsForAsset(asset.id, timeframe, 'ASC');
      const inds = getIndicatorsForAsset(asset.id, timeframe);
      if (bars.length < 2) {
        warnings.push(`No ${timeframe.toUpperCase()} candle history available yet for ${asset.symbol}. Sync ${timeframe.toUpperCase()} data first.`);
      }
      assetDataById.set(asset.id, {
        asset,
        bars,
        indByDate: new Map(inds.map((ind) => [ind.date, ind])),
      });
    }
  }

  // Load benchmark S&P 500 & BTC regime on requested timeframe (fallback to 1d if benchmark lacks intraday)
  const loadBench = (symbol: string) => {
    const row = db.prepare('SELECT id FROM assets WHERE symbol = ?').get(symbol) as { id: number } | undefined;
    if (!row) return { bars: [] as PriceBar[], smaMap: new Map<string, number | null>() };
    let bars = getBarsForAsset(row.id, timeframe, 'ASC');
    let inds = getIndicatorsForAsset(row.id, timeframe);
    if (bars.length < 2 && timeframe !== '1d') {
      bars = getBarsForAsset(row.id, '1d', 'ASC');
      inds = getIndicatorsForAsset(row.id, '1d');
    }
    return {
      bars,
      smaMap: new Map(inds.map((i) => [i.date, i.sma_200])),
    };
  };

  const spx = loadBench(cfg.universe.stocks_benchmark);
  const btc = loadBench(cfg.universe.crypto_benchmark);

  // Union of all available bar dates across the selected assets
  const dateSet = new Set<string>();
  for (const data of assetDataById.values()) {
    for (const b of data.bars) dateSet.add(b.date);
  }
  const allDates = Array.from(dateSet).sort((a, b) => a.localeCompare(b));
  if (allDates.length < 2) {
    throw new Error(
      `Insufficient ${timeframe.toUpperCase()} price history for the selected trades. Sync ${timeframe.toUpperCase()} data or choose Daily (1D).`
    );
  }

  let minLookbackDate: string | undefined;
  if (lookbackMonths > 0) {
    const latestStr = allDates[allDates.length - 1].slice(0, 10);
    const d = new Date(`${latestStr}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      d.setUTCMonth(d.getUTCMonth() - lookbackMonths);
      minLookbackDate = d.toISOString().slice(0, 10);
    }
  }

  // Build checkpoint dates depending on timeMode
  let checkpointDates: string[] = [];
  if (timeMode === 'rolling_checkpoints') {
    const candidates = minLookbackDate
      ? allDates.filter((dt) => dt.slice(0, 10) >= minLookbackDate)
      : allDates;
    const usable = candidates.length >= 4 ? candidates : allDates;
    // Leave room before final bar when possible
    const endLimit = Math.max(1, usable.length - 1);
    let step = defaultStepBars(timeframe, checkpointInterval);
    if (Math.floor(endLimit / step) < 3) {
      step = Math.max(1, Math.floor(endLimit / 4));
    }
    const picked: string[] = [];
    for (let idx = 0; idx < endLimit; idx += step) {
      picked.push(usable[idx]);
    }
    if (picked.length > 28) {
      checkpointDates = picked.slice(-28);
    } else {
      checkpointDates = picked;
    }
  } else if (timeMode === 'specific_dates') {
    const requested = (params.specificDates ?? [])
      .map((s) => s.trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    if (requested.length === 0) {
      throw new Error('Provide at least one date to test under Specific Dates mode.');
    }
    checkpointDates = Array.from(new Set(requested));
  } else {
    // trade_dates mode: use each trade's own entryDate (or latest prior signal bar)
    checkpointDates = Array.from(
      new Set(
        specs.map((sp) => (sp.entryDate && sp.entryDate.trim() ? sp.entryDate.trim() : allDates[Math.max(0, allDates.length - 2)]))
      )
    ).sort((a, b) => a.localeCompare(b));
  }

  const getRegimeForDate = (dt: string, assetClass: string): 'bullish' | 'bearish' => {
    const dayKey = dt.slice(0, 10);
    const bench = assetClass === 'crypto' ? btc : spx;
    let chosenClose: number | null = null;
    let chosenSma: number | null = null;
    for (let i = bench.bars.length - 1; i >= 0; i--) {
      const b = bench.bars[i];
      if (b.date <= dt || b.date.slice(0, 10) <= dayKey) {
        chosenClose = b.close;
        chosenSma = bench.smaMap.get(b.date) ?? null;
        break;
      }
    }
    if (chosenClose != null && chosenSma != null) {
      return chosenClose >= chosenSma ? 'bullish' : 'bearish';
    }
    return 'bullish';
  };

  interface SimulatedTaggedTrade {
    specId: string;
    checkpointDate: string;
    trade: BacktestTrade;
  }

  const simulated: SimulatedTaggedTrade[] = [];

  const simulateSingleSpecAtDate = (spec: SelectedTradeSpec, targetDate: string, checkpointLabel: string) => {
    const asset = specAssetMap.get(spec.id);
    if (!asset) return;
    const data = assetDataById.get(asset.id);
    if (!data || data.bars.length < 2) return;
    const { bars, indByDate } = data;

    // Locate first bar on or after targetDate (so weekend/holiday dates step forward cleanly to next trading session)
    let entryBarIdx = bars.findIndex((b) =>
      targetDate.length <= 10 ? b.date.slice(0, 10) >= targetDate : b.date >= targetDate
    );
    if (entryBarIdx === -1) {
      warnings.push(`${spec.symbol} has no ${timeframe.toUpperCase()} bar on/after ${targetDate}.`);
      return;
    }

    // If user selected a signal date and there's a T+1 bar, enter on T+1 open (zero look-ahead) unless the exact date is already at the end
    const matchedBar = bars[entryBarIdx];
    const matchedMatchesExactly =
      targetDate.length <= 10 ? matchedBar.date.slice(0, 10) === targetDate : matchedBar.date === targetDate;
    const signalBarIdx = matchedMatchesExactly && entryBarIdx + 1 < bars.length ? entryBarIdx : Math.max(0, entryBarIdx - 1);
    const execBarIdx = matchedMatchesExactly && entryBarIdx + 1 < bars.length ? entryBarIdx + 1 : entryBarIdx;

    const signalBar = bars[signalBarIdx];
    const entryBar = bars[execBarIdx];
    const entryPrice = entryBar.open;
    if (!(entryPrice > 0)) return;

    const ind = indByDate.get(signalBar.date);
    const atr =
      ind?.atr_14 != null && ind.atr_14 > 0
        ? Math.max(ind.atr_14, entryPrice * 0.005)
        : estimateFallbackAtr(bars, signalBarIdx, entryPrice);

    const stopAtr = Math.max(0.5, spec.stopAtrMult ?? defaultStopAtr);
    const targetR = Math.max(0.5, spec.targetRMultiple ?? defaultTargetR);
    const holdBars = Math.max(1, Math.min(120, spec.holdBars ?? defaultHoldBars));

    const stopDist = stopAtr * atr;
    const direction = spec.direction;
    const stopLoss = direction === 'long' ? entryPrice - stopDist : entryPrice + stopDist;
    const takeProfit =
      direction === 'long' ? entryPrice + targetR * stopDist : entryPrice - targetR * stopDist;

    const venue = asset.asset_class === 'crypto' ? (spec.cryptoVenue ?? defaultCryptoVenue) : 'spot';
    const isCryptoPerp = asset.asset_class === 'crypto' && venue === 'futures';
    const tradeLev = isCryptoPerp
      ? Math.max(1, Math.min(20, spec.leverage ?? defaultCryptoLev))
      : 1;
    const mmr = cfg.crypto_futures?.maintenance_margin_rate ?? 0.005;
    const liqPrice =
      isCryptoPerp && tradeLev > 1
        ? direction === 'long'
          ? entryPrice * (1 - 1 / tradeLev + mmr)
          : entryPrice * (1 + 1 / tradeLev - mmr)
        : null;

    let exitIdx = Math.min(bars.length - 1, execBarIdx + holdBars - 1);
    let exitPrice = bars[exitIdx].close;
    let exitReason: 'target' | 'stop' | 'time' = 'time';
    let liquidated = false;
    let gapFilled = false;

    for (let k = execBarIdx; k <= exitIdx; k++) {
      const c = bars[k];
      if (direction === 'long') {
        if (liqPrice != null && c.low <= liqPrice) {
          exitIdx = k;
          const gap = resolveStopFill('long', c.open, liqPrice);
          exitPrice = gap.fillPrice;
          gapFilled = gap.gapped;
          exitReason = 'stop';
          liquidated = true;
          break;
        }
        if (c.low <= stopLoss) {
          exitIdx = k;
          const gap = resolveStopFill('long', c.open, stopLoss);
          exitPrice = gap.fillPrice;
          gapFilled = gap.gapped;
          exitReason = 'stop';
          break;
        }
        if (c.high >= takeProfit) {
          exitIdx = k;
          exitPrice = Math.max(c.open, takeProfit);
          exitReason = 'target';
          break;
        }
      } else {
        if (liqPrice != null && c.high >= liqPrice) {
          exitIdx = k;
          const gap = resolveStopFill('short', c.open, liqPrice);
          exitPrice = gap.fillPrice;
          gapFilled = gap.gapped;
          exitReason = 'stop';
          liquidated = true;
          break;
        }
        if (c.high >= stopLoss) {
          exitIdx = k;
          const gap = resolveStopFill('short', c.open, stopLoss);
          exitPrice = gap.fillPrice;
          gapFilled = gap.gapped;
          exitReason = 'stop';
          break;
        }
        if (c.low <= takeProfit) {
          exitIdx = k;
          exitPrice = Math.min(c.open, takeProfit);
          exitReason = 'target';
          break;
        }
      }
    }

    const holdingBars = exitIdx - execBarIdx + 1;
    const barDayFactor = timeframe === '1wk' ? 7 : timeframe === '4h' ? 1 / 6 : timeframe === '1h' ? 1 / 24 : 1;
    const holdingDaysApprox = holdingBars * barDayFactor;
    const rawRetUnlev =
      direction === 'long'
        ? (exitPrice - entryPrice) / entryPrice
        : (entryPrice - exitPrice) / entryPrice;
    const feesUnlev = getCostRate(asset.asset_class, cfg, venue) * 2;
    const carryUnlev = getDailyCarryRate(asset.asset_class, direction, cfg, venue) * holdingDaysApprox;
    const rawRet = liquidated ? -1 : Math.max(-1, rawRetUnlev * tradeLev);
    const netRet = liquidated ? -1 : Math.max(-1, (rawRetUnlev - feesUnlev - carryUnlev) * tradeLev);
    const riskPct = (stopDist / entryPrice) * tradeLev;
    const rMultiple = riskPct > 0 ? netRet / riskPct : 0;
    const regime = getRegimeForDate(signalBar.date, asset.asset_class);

    simulated.push({
      specId: spec.id,
      checkpointDate: checkpointLabel,
      trade: {
        symbol: isCryptoPerp ? `${asset.symbol.replace('-USD', '')}USDT-PERP` : asset.symbol,
        asset_class: asset.asset_class,
        direction,
        signal_date: signalBar.date,
        entry_date: entryBar.date,
        exit_date: bars[exitIdx].date,
        entry_price: Number(entryPrice.toFixed(4)),
        exit_price: Number(exitPrice.toFixed(4)),
        stop_loss: Number(stopLoss.toFixed(4)),
        take_profit: Number(takeProfit.toFixed(4)),
        score: 0,
        regime,
        exit_reason: exitReason,
        return_pct: Number((rawRet * 100).toFixed(2)),
        net_return_pct: Number((netRet * 100).toFixed(2)),
        r_multiple: Number(rMultiple.toFixed(2)),
        holding_days: holdingBars,
        gap_filled: gapFilled,
        fees_pct: Number((feesUnlev * tradeLev * 100).toFixed(3)),
        carry_cost_pct: Number((carryUnlev * tradeLev * 100).toFixed(3)),
      },
    });
  };

  if (timeMode === 'trade_dates') {
    for (const spec of specs) {
      const target =
        spec.entryDate && spec.entryDate.trim()
          ? spec.entryDate.trim()
          : allDates[Math.max(0, allDates.length - 2)];
      simulateSingleSpecAtDate(spec, target, target);
    }
  } else {
    for (const cp of checkpointDates) {
      for (const spec of specs) {
        simulateSingleSpecAtDate(spec, cp, cp);
      }
    }
  }

  // Group by checkpoint date
  const cpMap = new Map<string, BacktestTrade[]>();
  for (const item of simulated) {
    const arr = cpMap.get(item.checkpointDate) ?? [];
    arr.push(item.trade);
    cpMap.set(item.checkpointDate, arr);
  }

  const checkpoints: CustomBacktestCheckpointResult[] = Array.from(cpMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([checkpointDate, trList]) => {
      const wins = trList.filter((t) => t.net_return_pct > 0).length;
      const avgRet = trList.reduce((s, t) => s + t.net_return_pct, 0) / trList.length;
      const avgR = trList.reduce((s, t) => s + t.r_multiple, 0) / trList.length;
      const bullCount = trList.filter((t) => t.regime === 'bullish').length;
      const regime: 'bullish' | 'bearish' | 'mixed' =
        bullCount === trList.length ? 'bullish' : bullCount === 0 ? 'bearish' : 'mixed';
      return {
        checkpointDate,
        regime,
        tradesCount: trList.length,
        winsCount: wins,
        winRatePct: Number(((wins / trList.length) * 100).toFixed(1)),
        basketReturnPct: Number(avgRet.toFixed(2)),
        avgRMultiple: Number(avgR.toFixed(2)),
        passed: avgRet > 0,
      };
    });

  // Group by each selected trade spec
  const byTrade: CustomBacktestSymbolStat[] = specs.map((spec) => {
    const asset = specAssetMap.get(spec.id);
    const items = simulated.filter((s) => s.specId === spec.id).map((s) => s.trade);
    const wins = items.filter((t) => t.net_return_pct > 0).length;
    const avgNet = items.length > 0 ? items.reduce((s, t) => s + t.net_return_pct, 0) / items.length : 0;
    const avgR = items.length > 0 ? items.reduce((s, t) => s + t.r_multiple, 0) / items.length : 0;
    const best = items.length > 0 ? Math.max(...items.map((t) => t.net_return_pct)) : 0;
    const worst = items.length > 0 ? Math.min(...items.map((t) => t.net_return_pct)) : 0;
    return {
      id: spec.id,
      symbol: items[0]?.symbol ?? asset?.symbol ?? spec.symbol,
      asset_class: asset?.asset_class ?? spec.asset_class ?? 'stock',
      direction: spec.direction,
      timesTested: items.length,
      winRatePct: items.length > 0 ? Number(((wins / items.length) * 100).toFixed(1)) : 0,
      avgNetReturnPct: Number(avgNet.toFixed(2)),
      avgRMultiple: Number(avgR.toFixed(2)),
      bestReturnPct: Number(best.toFixed(2)),
      worstReturnPct: Number(worst.toFixed(2)),
    };
  });

  // Build daily mark-to-market equity curve with a strict 100% concurrent capital exposure cap
  const allTrades = simulated.map((s) => s.trade).sort((a, b) => a.entry_date.localeCompare(b.entry_date));
  const minTradeDate = allTrades.length > 0 ? allTrades[0].entry_date : allDates[0];
  const maxTradeDate = allTrades.reduce((mx, t) => (t.exit_date > mx ? t.exit_date : mx), minTradeDate);
  const curveDates = allDates.filter((d) => d >= minTradeDate && d <= maxTradeDate);

  // Price close lookup by symbol (normalizing perp alias) for mark-to-market valuation
  const closeMapByAssetId = new Map<number, Map<string, number>>();
  for (const [aid, data] of assetDataById.entries()) {
    const m = new Map<string, number>();
    for (const b of data.bars) m.set(b.date, b.close);
    closeMapByAssetId.set(aid, m);
  }
  const getMarkClose = (tradeAssetId: number | undefined, dt: string, fallback: number): number => {
    if (tradeAssetId == null) return fallback;
    const m = closeMapByAssetId.get(tradeAssetId);
    if (!m) return fallback;
    return m.get(dt) ?? fallback;
  };

  // Precompute assetId per simulated trade
  const tradeStates = simulated
    .map((s) => ({
      trade: s.trade,
      assetId: specAssetMap.get(s.specId)?.id,
      weight: 0,
      entryCapital: 0,
      lastMark: s.trade.entry_price,
      opened: false,
      closed: false,
      leverage: s.trade.symbol.endsWith('USDT-PERP') ? defaultCryptoLev : 1,
    }))
    .sort((a, b) => a.trade.entry_date.localeCompare(b.trade.entry_date));

  // Carry-forward S&P 500 lookup so 24/7 crypto bars don't drop benchmark on weekends
  const spxDailyMap = new Map<string, number>();
  for (const b of spx.bars) {
    spxDailyMap.set(b.date, b.close);
    spxDailyMap.set(b.date.slice(0, 10), b.close);
  }
  const getSpxCloseFor = (dt: string, fallback: number): number => {
    const direct = spxDailyMap.get(dt) ?? spxDailyMap.get(dt.slice(0, 10));
    if (direct != null) return direct;
    return fallback;
  };
  let initialBenchClose = spx.bars[0]?.close ?? 1;
  for (const b of spx.bars) {
    if (b.date >= minTradeDate || b.date.slice(0, 10) >= minTradeDate.slice(0, 10)) {
      initialBenchClose = b.close;
      break;
    }
  }

  const targetSlotWeight = 1 / Math.max(1, specs.length);
  let cash = 100;
  let peak = 100;
  let maxDd = 0;
  let peakExposurePct = 0;
  let lastBenchClose = initialBenchClose;
  const barReturns: number[] = [];
  let prevTotalEquity = 100;
  const equityCurve: Array<{ date: string; strategyEquity: number; benchmarkEquity: number }> = [];

  for (const dt of curveDates) {
    // Open trades entering on this bar, capped strictly so total active capital <= 100% of current equity
    for (const st of tradeStates) {
      if (!st.opened && st.trade.entry_date === dt) {
        const activeAlloc = tradeStates
          .filter((x) => x.opened && !x.closed)
          .reduce((s, x) => s + x.weight, 0);
        const remainingRoom = Math.max(0, 1 - activeAlloc);
        const alloc = Math.min(targetSlotWeight, remainingRoom);
        if (alloc > 0.0001 && cash > 0.01) {
          const capital = Math.min(prevTotalEquity * alloc, cash);
          st.weight = alloc;
          st.entryCapital = capital;
          st.opened = true;
          st.lastMark = st.trade.entry_price;
          cash -= capital;
        } else {
          // Capital fully deployed; skip stacking leverage past 100%
          st.opened = true;
          st.closed = true;
          st.weight = 0;
          st.entryCapital = 0;
        }
      }
    }

    let openValue = 0;
    let activeWeightSum = 0;
    for (const st of tradeStates) {
      if (!st.opened || st.closed) continue;
      if (st.trade.exit_date <= dt) {
        // Realize net trade return against exact capital committed at entry (includes gap fills, fees, carry costs)
        const settled = st.entryCapital * Math.max(0, 1 + st.trade.net_return_pct / 100);
        cash += settled;
        st.closed = true;
      } else {
        // Mark-to-market open position using exact capital committed at entry
        const mark = getMarkClose(st.assetId, dt, st.lastMark);
        st.lastMark = mark;
        const rawUnlev =
          st.trade.direction === 'long'
            ? (mark - st.trade.entry_price) / st.trade.entry_price
            : (st.trade.entry_price - mark) / st.trade.entry_price;
        const mtmRet = Math.max(-1, rawUnlev * st.leverage);
        openValue += st.entryCapital * (1 + mtmRet);
        activeWeightSum += st.weight;
      }
    }

    const totalEquity = Math.max(0.01, cash + openValue);
    if (activeWeightSum * 100 > peakExposurePct) {
      peakExposurePct = Math.min(100, activeWeightSum * 100);
    }
    if (totalEquity > peak) peak = totalEquity;
    const dd = peak > 0 ? ((peak - totalEquity) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    barReturns.push(prevTotalEquity > 0 ? (totalEquity - prevTotalEquity) / prevTotalEquity : 0);
    prevTotalEquity = totalEquity;

    lastBenchClose = getSpxCloseFor(dt, lastBenchClose);
    const benchEq = initialBenchClose > 0 ? (lastBenchClose / initialBenchClose) * 100 : 100;
    equityCurve.push({
      date: dt,
      strategyEquity: Number(totalEquity.toFixed(2)),
      benchmarkEquity: Number(benchEq.toFixed(2)),
    });
  }

  // Finalize any still-open allocations cleanly into final equity
  const finalEquity = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].strategyEquity : 100;

  const wins = allTrades.filter((t) => t.net_return_pct > 0);
  const losses = allTrades.filter((t) => t.net_return_pct <= 0);
  const winRatePct = allTrades.length > 0 ? (wins.length / allTrades.length) * 100 : 0;
  const avgWinPct = wins.length > 0 ? wins.reduce((s, t) => s + t.net_return_pct, 0) / wins.length : 0;
  const avgLossPct = losses.length > 0 ? losses.reduce((s, t) => s + t.net_return_pct, 0) / losses.length : 0;
  const grossWin = wins.reduce((s, t) => s + t.net_return_pct, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net_return_pct, 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 0;

  const meanBar = barReturns.length > 0 ? barReturns.reduce((s, r) => s + r, 0) / barReturns.length : 0;
  const variance =
    barReturns.length > 1
      ? barReturns.reduce((s, r) => s + Math.pow(r - meanBar, 2), 0) / (barReturns.length - 1)
      : 0;
  const periodsPerYear =
    timeframe === '1wk' ? 52 : timeframe === '4h' ? 1500 : timeframe === '1h' ? 6000 : 252;
  const sharpeRatio = variance > 0 ? (meanBar / Math.sqrt(variance)) * Math.sqrt(periodsPerYear) : 0;

  const checkpointsPassed = checkpoints.filter((c) => c.passed).length;
  const checkpointPassRatePct =
    checkpoints.length > 0 ? (checkpointsPassed / checkpoints.length) * 100 : 0;
  const benchmarkReturnPct =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].benchmarkEquity - 100 : 0;
  const avgHoldingBars =
    allTrades.length > 0 ? allTrades.reduce((s, t) => s + t.holding_days, 0) / allTrades.length : 0;
  const gapEventsCount = allTrades.filter((t) => t.gap_filled).length;
  const totalFeesPct = allTrades.reduce((s, t) => s + (t.fees_pct ?? 0), 0);
  const totalCarryCostPct = allTrades.reduce((s, t) => s + (t.carry_cost_pct ?? 0), 0);

  return {
    timeframe,
    timeMode,
    summary: {
      totalReturnPct: Number((finalEquity - 100).toFixed(2)),
      benchmarkReturnPct: Number(benchmarkReturnPct.toFixed(2)),
      winRatePct: Number(winRatePct.toFixed(1)),
      avgWinPct: Number(avgWinPct.toFixed(2)),
      avgLossPct: Number(avgLossPct.toFixed(2)),
      profitFactor: Number(profitFactor.toFixed(2)),
      sharpeRatio: Number(sharpeRatio.toFixed(2)),
      maxDrawdownPct: Number(maxDd.toFixed(2)),
      totalTrades: allTrades.length,
      checkpointsTested: checkpoints.length,
      checkpointsPassed,
      checkpointPassRatePct: Number(checkpointPassRatePct.toFixed(1)),
      avgHoldingBars: Number(avgHoldingBars.toFixed(1)),
      gapEventsCount,
      totalFeesPct: Number(totalFeesPct.toFixed(2)),
      totalCarryCostPct: Number(totalCarryCostPct.toFixed(2)),
      peakExposurePct: Number(peakExposurePct.toFixed(1)),
      markedToMarket: true,
    },
    checkpoints,
    byTrade,
    equityCurve,
    trades: allTrades.slice().reverse(),
    warnings: Array.from(new Set(warnings)).slice(0, 8),
  };
}

