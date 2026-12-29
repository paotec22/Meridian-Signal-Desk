export type AssetClass = 'stock' | 'commodity' | 'crypto' | 'benchmark';
export type Timeframe = '1h' | '4h' | '1d' | '1wk';
export type SignalDirection = 'long' | 'short' | 'avoid';
export type CryptoTradingMode = 'spot' | 'futures';
export type MarginMode = 'isolated' | 'cross';

export interface CryptoFuturesContractMeta {
  perpSymbol: string;
  markPrice: number;
  indexPrice: number;
  basisPct: number;
  fundingRate: number;
  fundingRatePct: number;
  annualizedFundingPct: number;
  nextFundingTime: string | null;
  openInterestUnits: number | null;
  openInterestUsd: number | null;
  fetchedAt: string;
}

export interface FreshnessSummary {
  timeframe: Timeframe;
  status: 'Current' | 'Aging' | 'Stale';
  statusReason: string;
  lastFetchedAt: string | null;
  latestBarOverall: string | null;
  expectedClosedBar?: string | null;
  unclosedBarsDropped?: number;
  dataSources?: Record<string, string>;
  schedulerEnabled?: boolean;
  nextScheduledCheckAt?: string | null;
  byClass: Record<
    string,
    {
      assetsCount: number;
      latestBarTime: string | null;
      latestMarketTime: string | null;
      lastFetchedAt: string | null;
      sourceLabel?: string;
    }
  >;
}

export interface RegimeStatus {
  sp500Close: number;
  sp500Sma200: number;
  sp500Bullish: boolean;
  btcClose: number;
  btcSma200: number;
  btcBullish: boolean;
  dxyClose: number;
  dxySma50: number;
  summary: string;
}

export interface SignalRecord {
  id?: number;
  date: string;
  asset_id: number;
  symbol: string;
  name: string;
  asset_class: AssetClass;
  sector: string;
  direction: SignalDirection;
  long_score: number;
  short_score: number;
  score: number;
  close: number;
  entry_low: number;
  entry_high: number;
  stop_loss: number;
  take_profit: number;
  risk_reward: number;
  position_pct: number;
  reasons: string[];
  regime: string;
  selected?: boolean;
  skipReason?: string | null;
  isClosedBar?: boolean;
  cryptoFutures?: CryptoFuturesContractMeta | null;
}

export interface PipelineRunRow {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'completed' | 'partial' | 'failed';
  assets_processed: number;
  signals_generated: number;
  errors_json: string;
  warnings_json: string;
}

export interface AppConfig {
  universe: {
    stocks_benchmark: string;
    crypto_benchmark: string;
    commodities_benchmark: string;
    excluded_crypto_tokens: string[];
  };
  filters: {
    min_history_days: number;
    min_stock_dollar_volume_20d: number;
    min_crypto_dollar_volume_20d: number;
    min_commodity_dollar_volume_20d: number;
    candidate_threshold: number;
    avoid_threshold: number;
    max_picks_total: number;
    max_picks_per_class: number;
  };
  regime: {
    bearish_long_multiplier: number;
    bearish_max_long_picks: number;
  };
  scoring_weights: {
    above_sma50: number;
    above_sma200: number;
    sma50_above_sma200: number;
    rsi_momentum_band: number;
    adx_trend_strength: number;
    macd_cross: number;
    volume_confirmation: number;
    relative_strength: number;
  };
  scoring_thresholds: {
    long_rsi_min: number;
    long_rsi_max: number;
    short_rsi_min: number;
    short_rsi_max: number;
    adx_min: number;
    vol_ratio_min: number;
  };
  risk: {
    entry_atr_band: number;
    stop_atr_multiplier: number;
    min_risk_reward: number;
    target_r_multiple: number;
    default_account_equity: number;
    default_risk_pct: number;
    max_position_pct: number;
    correlation_window_days: number;
    max_pair_correlation: number;
    time_stop_days: number;
  };
  backtest: {
    stock_cost_bps: number;
    commodity_cost_bps: number;
    crypto_cost_bps: number;
    crypto_futures_cost_bps?: number;
    short_borrow_bps_per_day?: number;
    crypto_funding_bps_per_day?: number;
    walk_forward_train_days: number;
    walk_forward_test_days: number;
  };
  crypto_futures?: {
    enabled_by_default: boolean;
    default_leverage: number;
    max_leverage: number;
    margin_mode: MarginMode;
    taker_fee_bps: number;
    maintenance_margin_rate: number;
  };
}

export interface DashboardResponse {
  bootstrapping: boolean;
  timeframe: Timeframe;
  cryptoMode?: CryptoTradingMode;
  serverTime?: string;
  freshness?: FreshnessSummary;
  pipelineRunning: boolean;
  lastRun: PipelineRunRow | null;
  asOfDate: string | null;
  regime: RegimeStatus | null;
  signals: SignalRecord[];
  correlationMatrix: { symbols: string[]; matrix: number[][] };
  config: AppConfig;
  digestText: string;
}

export interface ChartSeriesPoint {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adj_close: number;
  volume: number;
  sma_20: number | null;
  sma_50: number | null;
  sma_200: number | null;
  rsi_14: number | null;
  atr_14: number | null;
  adx_14: number | null;
  macd: number | null;
  macd_signal: number | null;
  vol_ratio_20: number | null;
  rel_strength: number | null;
  ret_3m: number | null;
  ret_6m: number | null;
  pct_from_52w_high: number | null;
  dollar_vol_20: number | null;
}

export interface ScannerRow {
  id: number;
  symbol: string;
  name: string;
  asset_class: AssetClass;
  sector: string;
  date: string;
  direction: SignalDirection;
  long_score: number;
  short_score: number;
  score: number;
  close: number;
  entry_low: number;
  entry_high: number;
  stop_loss: number;
  take_profit: number;
  risk_reward: number;
  position_pct: number;
  rsi_14: number | null;
  atr_14: number | null;
  adx_14: number | null;
  vol_ratio_20: number | null;
  ret_3m: number | null;
  ret_6m: number | null;
  rel_strength: number | null;
  pct_from_52w_high: number | null;
  dollar_vol_20: number | null;
  cryptoFutures?: CryptoFuturesContractMeta | null;
}

export interface SignalOutcomeRow {
  signal_id: number;
  symbol: string;
  name: string;
  asset_class: AssetClass;
  signal_date: string;
  direction: SignalDirection;
  score: number;
  entry_price: number;
  stop_loss: number;
  take_profit: number;
  evaluated_at: string;
  status: 'closed' | 'open';
  exit_reason: 'target' | 'stop' | 'time' | 'open';
  exit_price: number;
  return_pct: number;
  holding_days: number;
  r_multiple: number;
}

export interface OutcomeStats {
  totalSignals: number;
  closedCount: number;
  openCount: number;
  winRatePct: number;
  avgReturnPct: number;
  avgRMultiple: number;
  profitFactor: number;
  avgHoldingDays: number;
}

export interface BacktestResult {
  ready: boolean;
  createdAt?: string;
  summary?: {
    totalReturnPct: number;
    cagrPct: number;
    benchmarkReturnPct: number;
    winRatePct: number;
    avgWinPct: number;
    avgLossPct: number;
    profitFactor: number;
    sharpeRatio: number;
    maxDrawdownPct: number;
    totalTrades: number;
    avgHoldingDays: number;
    byAssetClass: Record<string, { trades: number; winRatePct: number; avgReturnPct: number }>;
    byRegime: Record<string, { trades: number; winRatePct: number; avgReturnPct: number }>;
    walkForwardWindows: Array<{
      window: string;
      period: string;
      trades: number;
      winRatePct: number;
      returnPct: number;
      sharpe: number;
    }>;
    sensitivity: Array<{
      label: string;
      totalReturnPct: number;
      sharpeRatio: number;
      winRatePct: number;
    }>;
    lookAheadIntegrity: {
      causalReturnPct: number;
      shuffledReturnPct: number;
      passed: boolean;
      note: string;
    };
    realismStats?: {
      gapEventsCount: number;
      totalFeesPct: number;
      totalCarryCostPct: number;
    };
  };
  equityCurve?: Array<{ date: string; strategyEquity: number; benchmarkEquity: number }>;
  trades?: Array<{
    symbol: string;
    asset_class: AssetClass;
    direction: 'long' | 'short';
    signal_date: string;
    entry_date: string;
    exit_date: string;
    entry_price: number;
    exit_price: number;
    stop_loss: number;
    take_profit: number;
    score: number;
    regime: 'bullish' | 'bearish';
    exit_reason: 'target' | 'stop' | 'time';
    return_pct: number;
    net_return_pct: number;
    r_multiple: number;
    holding_days: number;
    gap_filled?: boolean;
    fees_pct?: number;
    carry_cost_pct?: number;
  }>;
}

export interface SignalResearchBrief {
  catalystSummary: string;
  bullCase: string[];
  bearRisks: string[];
  macroAlignment: string;
  riskVerdict: 'Aligned' | 'Elevated Event Risk' | 'Counter-Trend Caution';
  sources: Array<{ title: string; uri: string; publishedAt?: string }>;
  checkedAt?: string;
  timeframe?: Timeframe;
  notice?: string;
}

export type CustomTimeMode = 'rolling_checkpoints' | 'specific_dates' | 'trade_dates';

export interface SelectedTradeSpec {
  id: string;
  symbol: string;
  name?: string;
  asset_class?: AssetClass;
  direction: 'long' | 'short';
  entryDate?: string;
  stopAtrMult?: number;
  targetRMultiple?: number;
  holdBars?: number;
  cryptoVenue?: CryptoTradingMode;
  leverage?: number;
  sourceView?: string;
}

export interface CustomBacktestParams {
  trades: SelectedTradeSpec[];
  timeframe?: Timeframe;
  timeMode?: CustomTimeMode;
  lookbackMonths?: number;
  checkpointInterval?: 'weekly' | 'biweekly' | 'monthly';
  specificDates?: string[];
  stopAtrMult?: number;
  targetRMultiple?: number;
  holdBars?: number;
  cryptoVenue?: CryptoTradingMode;
  cryptoLeverage?: number;
}

export interface CustomBacktestCheckpointResult {
  checkpointDate: string;
  regime: 'bullish' | 'bearish' | 'mixed';
  tradesCount: number;
  winsCount: number;
  winRatePct: number;
  basketReturnPct: number;
  avgRMultiple: number;
  passed: boolean;
}

export interface CustomBacktestSymbolStat {
  id: string;
  symbol: string;
  asset_class: AssetClass;
  direction: 'long' | 'short';
  timesTested: number;
  winRatePct: number;
  avgNetReturnPct: number;
  avgRMultiple: number;
  bestReturnPct: number;
  worstReturnPct: number;
}

export interface CustomBacktestOutput {
  timeframe: Timeframe;
  timeMode: CustomTimeMode;
  summary: {
    totalReturnPct: number;
    benchmarkReturnPct: number;
    winRatePct: number;
    avgWinPct: number;
    avgLossPct: number;
    profitFactor: number;
    sharpeRatio: number;
    maxDrawdownPct: number;
    totalTrades: number;
    checkpointsTested: number;
    checkpointsPassed: number;
    checkpointPassRatePct: number;
    avgHoldingBars: number;
    gapEventsCount?: number;
    totalFeesPct?: number;
    totalCarryCostPct?: number;
    peakExposurePct?: number;
    markedToMarket?: boolean;
  };
  checkpoints: CustomBacktestCheckpointResult[];
  byTrade: CustomBacktestSymbolStat[];
  equityCurve: Array<{ date: string; strategyEquity: number; benchmarkEquity: number }>;
  trades: NonNullable<BacktestResult['trades']>;
  warnings: string[];
}

export interface SavedTradeBasket {
  id: number;
  name: string;
  trades: SelectedTradeSpec[];
  params: Partial<CustomBacktestParams>;
  created_at: string;
}

export interface PaperAccount {
  id: number;
  starting_cash: number;
  cash: number;
  max_portfolio_heat_pct: number;
  max_drawdown_halt_pct: number;
  peak_equity: number;
  updated_at: string;
}

export interface PaperPositionRow {
  id: number;
  symbol: string;
  name: string;
  asset_class: AssetClass;
  venue: CryptoTradingMode;
  margin_mode: MarginMode;
  leverage: number;
  direction: 'long' | 'short';
  quantity: number;
  entry_date: string;
  entry_price: number;
  planned_entry_price: number | null;
  stop_loss: number;
  take_profit: number;
  fees_paid: number;
  carry_paid: number;
  status: 'open' | 'closed';
  exit_date: string | null;
  exit_price: number | null;
  exit_reason: string | null;
  realized_pnl: number | null;
  slippage_bps: number;
  signal_date: string | null;
  signal_score: number | null;
  notes: string;
  created_at: string;
}

export interface PaperPositionView extends PaperPositionRow {
  markPrice: number;
  notionalValue: number;
  marginUsed: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  riskToStopUsd: number;
  riskToStopPctEquity: number;
  liquidationPrice: number | null;
  distanceToStopPct: number;
  distanceToTargetPct: number;
  alertState: 'ok' | 'stop_hit' | 'target_hit' | 'near_stop' | 'liq_risk';
}

export interface PaperAlert {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  symbol?: string;
  message: string;
  createdAt: string;
}

export interface PortfolioSummary {
  account: PaperAccount;
  equity: number;
  freeCash: number;
  marginLocked: number;
  grossExposure: number;
  grossExposurePct: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalReturnPct: number;
  drawdownPct: number;
  openHeatUsd: number;
  openHeatPct: number;
  circuitBreakerHalted: boolean;
  circuitBreakerReason: string | null;
  exposureByClass: Record<string, number>;
  exposureByDirection: { long: number; short: number };
  winRatePct: number;
  closedTradesCount: number;
  openPositions: PaperPositionView[];
  closedPositions: PaperPositionRow[];
  equitySnapshots: Array<{
    date: string;
    equity: number;
    cash: number;
    unrealized_pnl: number;
    open_heat_pct: number;
    drawdown_pct: number;
  }>;
  alerts: PaperAlert[];
}

export interface SignalAuditRow {
  id: number;
  recorded_at: string;
  timeframe: Timeframe;
  as_of_date: string;
  rule_hash: string;
  symbol: string;
  direction: SignalDirection;
  score: number;
  selected: number;
  skip_reason: string | null;
  close: number;
  stop_loss: number;
  take_profit: number;
  regime: string;
}

