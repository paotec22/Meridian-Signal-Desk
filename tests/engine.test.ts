import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveStopFill, runCustomTradesBacktest } from '../src/engine/backtest.ts';
import { loadConfig } from '../src/engine/config.ts';
import {
  deleteSavedTradeBasket,
  getDb,
  listSavedTradeBaskets,
  saveTradeBasket,
  upsertAsset,
  upsertPrices,
} from '../src/engine/db.ts';
import { computeAssetIndicators } from '../src/engine/indicators.ts';
import { aggregate1hTo4h, dropUnclosedBars, validateBars } from '../src/engine/ingestion.ts';
import {
  closePaperPosition,
  deletePaperPosition,
  getPortfolioSummary,
  openPaperPosition,
  resetPaperAccount,
} from '../src/engine/portfolio.ts';
import { computeCryptoFuturesMetrics, computeRiskLevels, pearsonCorrelation } from '../src/engine/risk.ts';
import { applyPortfolioSelectionRules, scoreAssetRow } from '../src/engine/signals.ts';
import type {
  AssetRow,
  IndicatorRow,
  PaperAccount,
  PaperPositionRow,
  PriceBar,
  RegimeStatus,
  SignalRecord,
} from '../src/engine/types.ts';
import { isExcludedCryptoToken, normalizeYahooTicker } from '../src/engine/universe.ts';

test('Phase 2: Universe normalizes Yahoo tickers and excludes stablecoins/wrapped tokens', () => {
  assert.equal(normalizeYahooTicker('BRK.B'), 'BRK-B');
  assert.equal(isExcludedCryptoToken('USDT-USD'), true);
  assert.equal(isExcludedCryptoToken('USDC-USD'), true);
  assert.equal(isExcludedCryptoToken('WBTC-USD'), true);
  assert.equal(isExcludedCryptoToken('BTC-USD'), false);
  assert.equal(isExcludedCryptoToken('SOL-USD'), false);
});

test('Phase 3: OHLCV validator rejects invalid bars, duplicates, and flags >40% jumps', () => {
  const asset: AssetRow = {
    id: 1,
    symbol: 'TEST',
    name: 'Test Asset',
    asset_class: 'stock',
    sector: 'Tech',
    source: 'yahoo',
    active: 1,
    added_at: '2026-01-01',
  };
  const raw: PriceBar[] = [
    { asset_id: 1, date: '2026-01-02', open: 100, high: 105, low: 99, close: 102, adj_close: 102, volume: 1000 },
    { asset_id: 1, date: '2026-01-02', open: 100, high: 105, low: 99, close: 102, adj_close: 102, volume: 1000 }, // duplicate
    { asset_id: 1, date: '2026-01-03', open: 100, high: 95, low: 101, close: 98, adj_close: 98, volume: 1000 }, // high < low
    { asset_id: 1, date: '2026-01-04', open: -5, high: 10, low: 5, close: 8, adj_close: 8, volume: 1000 }, // negative price
    { asset_id: 1, date: '2026-01-05', open: 150, high: 160, low: 148, close: 155, adj_close: 155, volume: 1000 }, // >40% jump
  ];
  const res = validateBars(asset, raw);
  assert.equal(res.validBars.length, 2);
  assert.equal(res.rejectedCount, 3);
  assert.equal(res.warnings.length >= 1, true);
});

test('Phase 3b: aggregate1hTo4h resamples hourly bars into 4h OHLCV buckets cleanly', () => {
  const asset: AssetRow = {
    id: 1,
    symbol: 'BTC-USD',
    name: 'Bitcoin',
    asset_class: 'crypto',
    sector: 'Crypto',
    source: 'crypto',
    active: 1,
    added_at: '2026-01-01',
  };
  const raw1h: PriceBar[] = [
    { asset_id: 1, date: '2026-11-16 00:00', open: 100, high: 102, low: 99, close: 101, adj_close: 101, volume: 10 },
    { asset_id: 1, date: '2026-11-16 01:00', open: 101, high: 106, low: 100, close: 104, adj_close: 104, volume: 20 },
    { asset_id: 1, date: '2026-11-16 03:00', open: 104, high: 105, low: 98, close: 103, adj_close: 103, volume: 15 },
    { asset_id: 1, date: '2026-11-16 04:00', open: 103, high: 107, low: 102, close: 106, adj_close: 106, volume: 25 },
  ];
  const validated = validateBars(asset, raw1h, '1h');
  assert.equal(validated.validBars.length, 4);
  const bars4h = aggregate1hTo4h(validated.validBars);
  assert.equal(bars4h.length, 2);
  assert.equal(bars4h[0].date, '2026-11-16 00:00');
  assert.equal(bars4h[0].open, 100);
  assert.equal(bars4h[0].high, 106);
  assert.equal(bars4h[0].low, 98);
  assert.equal(bars4h[0].close, 103);
  assert.equal(bars4h[0].volume, 45);
  assert.equal(bars4h[1].date, '2026-11-16 04:00');
});

test('Phase 4: Indicator engine produces non-NaN SMA/RSI/ATR after warm-up period', () => {
  const asset: AssetRow = {
    id: 1,
    symbol: 'AAPL',
    name: 'Apple',
    asset_class: 'stock',
    sector: 'Tech',
    source: 'yahoo',
    active: 1,
    added_at: '2026-01-01',
  };
  const bars: PriceBar[] = [];
  const bench = new Map<string, number>();
  for (let i = 0; i < 240; i++) {
    const dt = new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
    const base = 100 + i * 0.25 + Math.sin(i / 5) * 2;
    bars.push({
      asset_id: 1,
      date: dt,
      open: base - 0.5,
      high: base + 1.2,
      low: base - 1.1,
      close: base,
      adj_close: base,
      volume: 1_000_000 + i * 1000,
    });
    bench.set(dt, 4000 + i * 2);
  }
  const rows = computeAssetIndicators(asset, bars, bench);
  assert.equal(rows.length, 240);
  const last = rows[239];
  assert.ok(last.sma_200 != null && last.sma_200 > 100);
  assert.ok(last.rsi_14 != null && last.rsi_14 > 0 && last.rsi_14 <= 100);
  assert.ok(last.atr_14 != null && last.atr_14 > 0);
  assert.ok(last.adx_14 != null && last.adx_14 >= 0);
});

test('Phase 5: Signal scoring matches hand calculation and respects bearish regime multiplier', () => {
  const cfg = loadConfig();
  const ind: IndicatorRow = {
    asset_id: 1,
    date: '2026-11-12',
    sma_20: 145,
    sma_50: 140,
    sma_200: 120,
    ema_12: 148,
    ema_26: 142,
    rsi_14: 61,
    atr_14: 3.5,
    adx_14: 28,
    macd: 2.1,
    macd_signal: 1.4,
    bb_width: 0.08,
    vol_ratio_20: 1.35,
    ret_3m: 0.14,
    ret_6m: 0.24,
    ret_12m: 0.4,
    rel_strength: 0.08,
    pct_from_52w_high: -0.02,
    dollar_vol_20: 50_000_000,
  };
  const bullRegime: RegimeStatus = {
    sp500Close: 6000,
    sp500Sma200: 5500,
    sp500Bullish: true,
    btcClose: 90000,
    btcSma200: 70000,
    btcBullish: true,
    dxyClose: 104,
    dxySma50: 103,
    summary: 'Bullish',
  };
  const bull = scoreAssetRow('stock', 150, 148, ind, bullRegime, cfg);
  assert.equal(bull.longScore, 100);
  assert.equal(bull.direction, 'long');

  const bearRegime = { ...bullRegime, sp500Bullish: false };
  const bear = scoreAssetRow('stock', 150, 148, ind, bearRegime, cfg);
  assert.equal(bear.longScore, 80); // 100 * 0.80
});

test('Phase 6: Risk formula computes exact shares, stop-loss, and correlation', () => {
  const cfg = loadConfig();
  // Entry 100, ATR 2, stop = 100 - 2*2 = 96, risk 1% of $10,000 = $100 -> 25 shares ($2500 -> >15% cap of $1500 -> capped at 15 shares)
  const levels = computeRiskLevels('long', 100, 2, [], 10000, 1.0, cfg);
  assert.equal(levels.stopLoss, 96);
  assert.equal(levels.entryLow, 100);
  assert.equal(levels.entryHigh, 101);
  assert.equal(levels.positionPct, 15);
  assert.equal(levels.shares, 15);

  const corr = pearsonCorrelation([0.01, 0.02, -0.01, 0.03, 0.01, -0.02, 0.04, 0.01, 0.02, -0.01], [0.01, 0.02, -0.01, 0.03, 0.01, -0.02, 0.04, 0.01, 0.02, -0.01]);
  assert.ok(Math.abs(corr - 1) < 1e-6);
});

test('Phase 6b: Crypto perpetual futures sizing computes isolated liquidation, safety guard, and funding carry', () => {
  // Long BTC at 50000, stop 45000 (10% stop), equity 10000, risk 1% ($100), lev 5x, maxPos 15% ($1500 margin -> $7500 max notional)
  // Risk-budget notional = (100 / 5000) * 50000 = $1000 -> initial margin $200, liq = 50000 * (1 - 0.2 + 0.005) = 40250 < stop 45000 (safe)
  const safeLong = computeCryptoFuturesMetrics({
    direction: 'long',
    entryPrice: 50000,
    stopLoss: 45000,
    equity: 10000,
    riskPct: 1,
    maxPositionPct: 15,
    leverage: 5,
    marginMode: 'isolated',
    fundingRate8h: 0.0001,
  });
  assert.equal(safeLong.notionalUsd, 1000);
  assert.equal(safeLong.initialMarginUsd, 200);
  assert.equal(safeLong.liquidationPrice, 40250);
  assert.equal(safeLong.stopSafeBeforeLiq, true);
  assert.ok(safeLong.dailyFundingUsd < 0); // Long pays positive funding

  // Over-leveraged 20x: liq = 50000 * (1 - 0.05 + 0.005) = 47750 > stop 45000 -> unsafe!
  const riskyLong = computeCryptoFuturesMetrics({
    direction: 'long',
    entryPrice: 50000,
    stopLoss: 45000,
    equity: 10000,
    riskPct: 1,
    maxPositionPct: 15,
    leverage: 20,
    marginMode: 'isolated',
    fundingRate8h: 0.0001,
  });
  assert.equal(riskyLong.liquidationPrice, 47750);
  assert.equal(riskyLong.stopSafeBeforeLiq, false);

  // Short earns positive funding
  const shortPerp = computeCryptoFuturesMetrics({
    direction: 'short',
    entryPrice: 50000,
    stopLoss: 55000,
    equity: 10000,
    riskPct: 1,
    maxPositionPct: 15,
    leverage: 5,
    marginMode: 'isolated',
    fundingRate8h: 0.0001,
  });
  assert.ok(shortPerp.dailyFundingUsd > 0);
  assert.equal(shortPerp.stopSafeBeforeLiq, true);
});

test('Phase 7: runCustomTradesBacktest evaluates multi-trade baskets across multiple times & persists baskets', () => {
  const db = getDb();
  try {
    const assetLong = upsertAsset('TESTLONG', 'Test Long Corp', 'stock', 'Tech', 'yahoo', 1);
    const assetShort = upsertAsset('TESTSHORT', 'Test Short Corp', 'stock', 'Tech', 'yahoo', 1);

    const barsLong: PriceBar[] = [];
    const barsShort: PriceBar[] = [];
    for (let i = 0; i < 60; i++) {
      const dt = new Date(Date.UTC(2025, 4, 1 + i)).toISOString().slice(0, 10);
      const upPrice = 100 + i * 1.2;
      const downPrice = 200 - i * 1.1;
      barsLong.push({
        asset_id: assetLong.id,
        date: dt,
        open: upPrice,
        high: upPrice + 1.5,
        low: upPrice - 0.5,
        close: upPrice + 0.8,
        adj_close: upPrice + 0.8,
        volume: 1_000_000,
      });
      barsShort.push({
        asset_id: assetShort.id,
        date: dt,
        open: downPrice,
        high: downPrice + 0.5,
        low: downPrice - 1.5,
        close: downPrice - 0.8,
        adj_close: downPrice - 0.8,
        volume: 1_000_000,
      });
    }
    upsertPrices(barsLong);
    upsertPrices(barsShort);

    const resultSpecific = runCustomTradesBacktest({
      trades: [
        { id: 't1', symbol: 'TESTLONG', asset_class: 'stock', direction: 'long' },
        { id: 't2', symbol: 'TESTSHORT', asset_class: 'stock', direction: 'short' },
      ],
      timeframe: '1d',
      timeMode: 'specific_dates',
      specificDates: ['2025-05-05', '2025-05-20', '2025-06-02'],
      stopAtrMult: 2,
      targetRMultiple: 2,
      holdBars: 10,
    });

    assert.equal(resultSpecific.checkpoints.length, 3);
    assert.equal(resultSpecific.trades.length, 6);
    assert.equal(resultSpecific.byTrade.length, 2);
    assert.equal(resultSpecific.summary.checkpointsPassed, 3);
    assert.ok(resultSpecific.summary.totalReturnPct > 0);

    const resultRolling = runCustomTradesBacktest({
      trades: [{ id: 't1', symbol: 'TESTLONG', asset_class: 'stock', direction: 'long' }],
      timeframe: '1d',
      timeMode: 'rolling_checkpoints',
      lookbackMonths: 3,
      checkpointInterval: 'biweekly',
      holdBars: 8,
    });
    assert.ok(resultRolling.checkpoints.length >= 3);
    assert.ok(resultRolling.summary.winRatePct >= 80);
    assert.equal(resultRolling.summary.markedToMarket, true);
    assert.ok((resultRolling.summary.peakExposurePct ?? 0) <= 100);
    assert.ok((resultSpecific.summary.peakExposurePct ?? 0) <= 100);

    const saved = saveTradeBasket('Unit Test Basket', [
      { id: 't1', symbol: 'TESTLONG', asset_class: 'stock', direction: 'long' },
    ]);
    assert.equal(saved.name, 'Unit Test Basket');
    const allBaskets = listSavedTradeBaskets();
    assert.ok(allBaskets.some((b) => b.id === saved.id));
    deleteSavedTradeBasket(saved.id);
    const afterDelete = listSavedTradeBaskets();
    assert.equal(afterDelete.some((b) => b.id === saved.id), false);
  } finally {
    db.prepare("DELETE FROM assets WHERE symbol IN ('TESTLONG', 'TESTSHORT')").run();
  }
});

test('Phase 8a: resolveStopFill handles gap-down longs and gap-up shorts conservatively', () => {
  const longNormal = resolveStopFill('long', 99, 95);
  assert.deepEqual(longNormal, { fillPrice: 95, gapped: false });

  const longGap = resolveStopFill('long', 91.5, 95);
  assert.deepEqual(longGap, { fillPrice: 91.5, gapped: true });

  const shortNormal = resolveStopFill('short', 101, 105);
  assert.deepEqual(shortNormal, { fillPrice: 105, gapped: false });

  const shortGap = resolveStopFill('short', 109.25, 105);
  assert.deepEqual(shortGap, { fillPrice: 109.25, gapped: true });
});

test('Phase 8b: dropUnclosedBars drops still-forming intraday and daily bars', () => {
  // Fixed UTC timestamp: Tuesday 2026-12-01 16:30 UTC (mid-US session & mid 1h/4h bar)
  const midSessionMs = Date.parse('2026-12-01T16:30:00Z');
  const bars1h: PriceBar[] = [
    { asset_id: 1, date: '2026-12-01 14:00', open: 100, high: 101, low: 99, close: 100.5, adj_close: 100.5, volume: 10 },
    { asset_id: 1, date: '2026-12-01 15:00', open: 100.5, high: 102, low: 100, close: 101, adj_close: 101, volume: 12 },
    { asset_id: 1, date: '2026-12-01 16:00', open: 101, high: 103, low: 100.5, close: 102, adj_close: 102, volume: 5 },
  ];
  const res1h = dropUnclosedBars(bars1h, '1h', 'stock', midSessionMs);
  assert.equal(res1h.closedBars.length, 2);
  assert.equal(res1h.dropped, 1);

  const bars1dStock: PriceBar[] = [
    { asset_id: 1, date: '2026-11-30', open: 100, high: 102, low: 99, close: 101, adj_close: 101, volume: 100 },
    { asset_id: 1, date: '2026-12-01', open: 101, high: 103, low: 100, close: 102, adj_close: 102, volume: 50 },
  ];
  const res1dStock = dropUnclosedBars(bars1dStock, '1d', 'stock', midSessionMs);
  assert.equal(res1dStock.closedBars.length, 1);
  assert.equal(res1dStock.dropped, 1);

  const res1dCrypto = dropUnclosedBars(bars1dStock, '1d', 'crypto', Date.parse('2026-12-01T23:00:00Z'));
  assert.equal(res1dCrypto.closedBars.length, 1);
  assert.equal(res1dCrypto.dropped, 1);
});

test('Phase 8c: applyPortfolioSelectionRules enforces correlation, class, bearish-long, and total caps', () => {
  const baseCfg = loadConfig();
  const cfg = {
    ...baseCfg,
    filters: {
      ...baseCfg.filters,
      avoid_threshold: 60,
      max_picks_total: 3,
      max_picks_per_class: 2,
    },
    regime: {
      ...baseCfg.regime,
      bearish_max_long_picks: 1,
    },
  };
  const makeSig = (
    asset_id: number,
    symbol: string,
    asset_class: SignalRecord['asset_class'],
    direction: SignalRecord['direction'],
    score: number
  ): SignalRecord => ({
    date: '2026-12-01',
    asset_id,
    symbol,
    name: symbol,
    asset_class,
    sector: 'Test',
    direction,
    long_score: direction === 'long' ? score : 20,
    short_score: direction === 'short' ? score : 20,
    score,
    close: 100,
    entry_low: 99,
    entry_high: 101,
    stop_loss: direction === 'short' ? 105 : 95,
    take_profit: direction === 'short' ? 90 : 110,
    risk_reward: 2,
    position_pct: 10,
    reasons: [],
    regime: 'bearish',
  });

  const candidates: SignalRecord[] = [
    makeSig(1, 'AAA', 'stock', 'long', 90),
    makeSig(2, 'BBB', 'stock', 'long', 85), // should be blocked by correlation
    makeSig(3, 'CCC', 'stock', 'long', 82), // should be blocked by bearish long cap (1)
    makeSig(4, 'DDD', 'stock', 'short', 80), // selected (stock #2)
    makeSig(5, 'EEE', 'stock', 'short', 78), // blocked by max stock picks (2)
    makeSig(6, 'BTC-USD', 'crypto', 'short', 75), // selected (total #3)
    makeSig(7, 'GLD', 'commodity', 'short', 72), // blocked by max total picks (3)
    makeSig(8, 'LOW', 'commodity', 'avoid', 40), // blocked by avoid direction
  ];

  // Exclude asset 2 from diversifiedCandidates to simulate high correlation
  const diversified = candidates.filter((c) => c.asset_id !== 2 && c.direction !== 'avoid' && c.score >= 60);
  const bearRegime: RegimeStatus = {
    sp500Close: 5000,
    sp500Sma200: 5500,
    sp500Bullish: false,
    btcClose: 60000,
    btcSma200: 70000,
    btcBullish: false,
    dxyClose: 105,
    dxySma50: 103,
    summary: 'Bearish',
  };

  const out = applyPortfolioSelectionRules(candidates, diversified, bearRegime, cfg);
  const byId = new Map(out.map((s) => [s.asset_id, s]));

  assert.equal(byId.get(1)?.selected, true);
  assert.equal(byId.get(1)?.skipReason, null);
  assert.equal(byId.get(2)?.selected, false);
  assert.match(byId.get(2)?.skipReason ?? '', /correlated/i);
  assert.equal(byId.get(3)?.selected, false);
  assert.match(byId.get(3)?.skipReason ?? '', /bearish/i);
  assert.equal(byId.get(4)?.selected, true);
  assert.equal(byId.get(5)?.selected, false);
  assert.match(byId.get(5)?.skipReason ?? '', /Max stock picks/i);
  assert.equal(byId.get(6)?.selected, true);
  assert.equal(byId.get(7)?.selected, false);
  assert.match(byId.get(7)?.skipReason ?? '', /Max portfolio picks/i);
  assert.equal(byId.get(8)?.selected, false);
});

test('Phase 8d: paper portfolio enforces exact fee/equity accounting, heat cap, drawdown halt, close, delete, and reset', async () => {
  const db = getDb();
  const prevAccount = db.prepare('SELECT * FROM paper_account WHERE id = 1').get() as unknown as PaperAccount | undefined;
  const prevPositions = db.prepare('SELECT * FROM paper_positions').all() as unknown as PaperPositionRow[];
  const prevSnaps = db.prepare('SELECT * FROM paper_equity_snapshots').all() as Array<{
    date: string;
    equity: number;
    cash: number;
    unrealized_pnl: number;
    open_heat_pct: number;
    drawdown_pct: number;
  }>;

  try {
    await resetPaperAccount(10000);

    // 1. Open a valid trade at 100, stop 95 (risk $5 * 50 = $250 -> 2.5% heat < 6% cap)
    const opened = await openPaperPosition({
      symbol: 'PAPERTEST',
      asset_class: 'stock',
      direction: 'long',
      quantity: 50,
      entry_price: 100,
      stop_loss: 95,
      take_profit: 115,
    });
    const entryFee = opened.position.fees_paid;
    assert.ok(entryFee > 0);
    // Crucial exact accounting identity: no double-subtraction of entryFee on equity!
    assert.ok(Math.abs(opened.portfolio.equity - (10000 - entryFee)) < 0.05);
    assert.ok(Math.abs(opened.portfolio.freeCash - (10000 - 5000 - entryFee)) < 0.05);
    assert.equal(opened.portfolio.marginLocked, 5000);

    // 2. Heat cap block: try adding $500 risk (total 7.5% > 6% cap)
    await assert.rejects(
      () =>
        openPaperPosition({
          symbol: 'OVERHEAT',
          asset_class: 'stock',
          direction: 'long',
          quantity: 50,
          entry_price: 100,
          stop_loss: 90,
          take_profit: 130,
        }),
      /heat/i
    );

    // 3. Delete open position restores cash to exact starting cash
    const afterDel = await deletePaperPosition(opened.position.id);
    assert.ok(Math.abs(afterDel.freeCash - 10000) < 0.02);
    assert.ok(Math.abs(afterDel.equity - 10000) < 0.02);

    // 4. Open & close trade and verify cash = starting + realizedPnl
    const opened2 = await openPaperPosition({
      symbol: 'PAPERCLOSE',
      asset_class: 'stock',
      direction: 'long',
      quantity: 40,
      entry_price: 100,
      stop_loss: 90,
      take_profit: 120,
    });
    const closed = await closePaperPosition(opened2.position.id, 110, 'target');
    const realized = closed.position.realized_pnl ?? 0;
    assert.ok(realized > 380 && realized < 400);
    assert.ok(Math.abs(closed.portfolio.equity - (10000 + realized)) < 0.05);
    assert.ok(Math.abs(closed.portfolio.freeCash - (10000 + realized)) < 0.05);

    // 5. Drawdown circuit breaker halts new entries when peak_equity drawdown >= 15%
    db.prepare('UPDATE paper_account SET peak_equity = ? WHERE id = 1').run(closed.portfolio.equity * 1.25);
    await assert.rejects(
      () =>
        openPaperPosition({
          symbol: 'AFTERHALT',
          asset_class: 'stock',
          direction: 'long',
          quantity: 10,
          entry_price: 100,
          stop_loss: 95,
          take_profit: 110,
        }),
      /drawdown/i
    );

    const checkSum = await getPortfolioSummary(false);
    assert.equal(checkSum.circuitBreakerHalted, true);
  } finally {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare('DELETE FROM paper_positions').run();
      db.prepare('DELETE FROM paper_equity_snapshots').run();
      db.prepare('DELETE FROM paper_account').run();
      if (prevAccount) {
        db.prepare(
          `INSERT INTO paper_account (id, starting_cash, cash, max_portfolio_heat_pct, max_drawdown_halt_pct, peak_equity, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          prevAccount.id,
          prevAccount.starting_cash,
          prevAccount.cash,
          prevAccount.max_portfolio_heat_pct,
          prevAccount.max_drawdown_halt_pct,
          prevAccount.peak_equity,
          prevAccount.updated_at
        );
      }
      for (const p of prevPositions) {
        db.prepare(
          `INSERT INTO paper_positions (
            id, symbol, name, asset_class, venue, margin_mode, leverage, direction,
            quantity, entry_date, entry_price, planned_entry_price, stop_loss, take_profit,
            fees_paid, carry_paid, status, exit_date, exit_price, exit_reason, realized_pnl,
            slippage_bps, signal_date, signal_score, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          p.id,
          p.symbol,
          p.name,
          p.asset_class,
          p.venue,
          p.margin_mode,
          p.leverage,
          p.direction,
          p.quantity,
          p.entry_date,
          p.entry_price,
          p.planned_entry_price,
          p.stop_loss,
          p.take_profit,
          p.fees_paid,
          p.carry_paid,
          p.status,
          p.exit_date,
          p.exit_price,
          p.exit_reason,
          p.realized_pnl,
          p.slippage_bps,
          p.signal_date,
          p.signal_score,
          p.notes
        );
      }
      for (const s of prevSnaps) {
        db.prepare(
          `INSERT INTO paper_equity_snapshots (date, equity, cash, unrealized_pnl, open_heat_pct, drawdown_pct)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(s.date, s.equity, s.cash, s.unrealized_pnl, s.open_heat_pct, s.drawdown_pct);
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
});


