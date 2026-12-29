import {
  Bookmark,
  Calendar,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  BacktestResult,
  CryptoTradingMode,
  CustomBacktestOutput,
  CustomTimeMode,
  SavedTradeBasket,
  ScannerRow,
  SelectedTradeSpec,
  SignalRecord,
  Timeframe,
} from '../types';
import { EquityCurveChart } from './EquityCurveChart';

interface Props {
  selectedTrades: SelectedTradeSpec[];
  onAddTrade: (trade: SelectedTradeSpec) => void;
  onUpdateTrade: (id: string, patch: Partial<SelectedTradeSpec>) => void;
  onRemoveTrade: (id: string) => void;
  onReplaceTrades: (trades: SelectedTradeSpec[]) => void;
  onClearTrades: () => void;
  actionableSignals: SignalRecord[];
  defaultTimeframe: Timeframe;
  defaultCryptoMode: CryptoTradingMode;
  defaultCryptoLeverage: number;
}

type LabMode = 'custom' | 'rule_scan';
type RiskPreset = 'balanced' | 'quick' | 'wide' | 'custom';

function buildDefaultSpecificDates(): string[] {
  const now = new Date();
  const offsetsMonths = [9, 6, 3, 1];
  return offsetsMonths.map((m) => {
    const d = new Date(now);
    d.setMonth(d.getMonth() - m);
    return d.toISOString().slice(0, 10);
  });
}

function fmtUsd(amount: number): string {
  return `$${amount.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function fmtSignedUsd(amount: number): string {
  const abs = Math.abs(amount).toLocaleString(undefined, { maximumFractionDigits: 0 });
  return `${amount >= 0 ? '+' : '-'}$${abs}`;
}

function formatExitReason(reason: 'target' | 'stop' | 'time'): string {
  if (reason === 'target') return 'Hit Profit Target';
  if (reason === 'stop') return 'Hit Safety Stop';
  return 'Time Limit Reached';
}

function formatRegime(regime: 'bullish' | 'bearish' | 'mixed'): string {
  if (regime === 'bullish') return 'Market Rising';
  if (regime === 'bearish') return 'Market Falling';
  return 'Mixed Market';
}

export function BacktestView({
  selectedTrades,
  onAddTrade,
  onUpdateTrade,
  onRemoveTrade,
  onReplaceTrades,
  onClearTrades,
  actionableSignals,
  defaultTimeframe,
  defaultCryptoMode,
  defaultCryptoLeverage,
}: Props) {
  const [labMode, setLabMode] = useState<LabMode>('custom');

  // Rule-engine global scan state
  const [data, setData] = useState<BacktestResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scoreThreshold, setScoreThreshold] = useState(70);
  const [stopAtrMult, setStopAtrMult] = useState(2.0);
  const [targetRMultiple, setTargetRMultiple] = useState(2.0);
  const [timeStopDays, setTimeStopDays] = useState(15);
  const [lookbackMonths, setLookbackMonths] = useState<number>(0);
  const [assetClassFilter, setAssetClassFilter] = useState<'all' | 'stock' | 'commodity' | 'crypto'>('all');
  const [cryptoVenue, setCryptoVenue] = useState<'spot' | 'futures'>(defaultCryptoMode);
  const [cryptoLeverage, setCryptoLeverage] = useState<number>(defaultCryptoLeverage);

  // Custom multi-trade & multi-time backtester state
  const [universeRows, setUniverseRows] = useState<ScannerRow[]>([]);
  const [quickSymbol, setQuickSymbol] = useState<string>('AAPL');
  const [quickDirection, setQuickDirection] = useState<'long' | 'short'>('long');
  const [quickEntryDate, setQuickEntryDate] = useState<string>('');

  const [virtualBudget, setVirtualBudget] = useState<number>(1000);
  const [riskPreset, setRiskPreset] = useState<RiskPreset>('balanced');
  const [customTimeframe, setCustomTimeframe] = useState<Timeframe>(defaultTimeframe);
  const [timeMode, setTimeMode] = useState<CustomTimeMode>('rolling_checkpoints');
  const [customLookbackMonths, setCustomLookbackMonths] = useState<number>(6);
  const [checkpointInterval, setCheckpointInterval] = useState<'weekly' | 'biweekly' | 'monthly'>('biweekly');
  const [specificDates, setSpecificDates] = useState<string[]>(() => buildDefaultSpecificDates());
  const [newSpecificDate, setNewSpecificDate] = useState<string>('');
  const [customStopAtr, setCustomStopAtr] = useState<number>(2.0);
  const [customTargetR, setCustomTargetR] = useState<number>(2.0);
  const [customHoldBars, setCustomHoldBars] = useState<number>(15);
  const [showProMetrics, setShowProMetrics] = useState(false);

  const [customRunning, setCustomRunning] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);
  const [customResult, setCustomResult] = useState<CustomBacktestOutput | null>(null);

  // Saved trade baskets state
  const [savedBaskets, setSavedBaskets] = useState<SavedTradeBasket[]>([]);
  const [basketName, setBasketName] = useState('');
  const [savingBasket, setSavingBasket] = useState(false);

  useEffect(() => {
    fetch('/api/backtest/latest')
      .then((r) => r.json())
      .then((res) => {
        if (res.error) throw new Error(res.error);
        setData(res);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load backtest'))
      .finally(() => setLoading(false));

    fetch('/api/backtest/baskets')
      .then((r) => r.json())
      .then((res) => {
        if (Array.isArray(res.baskets)) setSavedBaskets(res.baskets);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch(`/api/scanner?timeframe=${customTimeframe}&cryptoMode=${cryptoVenue}`)
      .then((r) => r.json())
      .then((res) => {
        const rows = (res.rows ?? []) as ScannerRow[];
        setUniverseRows(rows);
        if (rows.length > 0 && !rows.some((r) => r.symbol === quickSymbol)) {
          setQuickSymbol(rows[0].symbol);
        }
      })
      .catch(() => {});
  }, [customTimeframe, cryptoVenue]);

  const applyRiskPreset = (preset: RiskPreset) => {
    setRiskPreset(preset);
    if (preset === 'balanced') {
      setCustomStopAtr(2.0);
      setCustomTargetR(2.0);
      setCustomHoldBars(15);
    } else if (preset === 'quick') {
      setCustomStopAtr(1.4);
      setCustomTargetR(1.5);
      setCustomHoldBars(7);
    } else if (preset === 'wide') {
      setCustomStopAtr(2.6);
      setCustomTargetR(2.6);
      setCustomHoldBars(25);
    }
  };

  const handleRunBacktest = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const res = await fetch('/api/backtest/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scoreThreshold,
          stopAtrMult,
          targetRMultiple,
          timeStopDays,
          lookbackMonths,
          assetClassFilter,
          cryptoVenue,
          cryptoLeverage,
        }),
      });
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || 'Backtest failed');
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setRunning(false);
    }
  };

  const handleRunCustomBacktest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTrades.length === 0) {
      setCustomError('Step 1 is empty: pick at least one trade or click a starter mix above.');
      return;
    }
    setCustomRunning(true);
    setCustomError(null);
    try {
      const res = await fetch('/api/backtest/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trades: selectedTrades,
          timeframe: customTimeframe,
          timeMode,
          lookbackMonths: customLookbackMonths,
          checkpointInterval,
          specificDates,
          stopAtrMult: customStopAtr,
          targetRMultiple: customTargetR,
          holdBars: customHoldBars,
          cryptoVenue,
          cryptoLeverage,
        }),
      });
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || 'Custom backtest failed');
      setCustomResult(json);
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : 'Custom backtest failed');
    } finally {
      setCustomRunning(false);
    }
  };

  const handleAddQuickTrade = () => {
    if (!quickSymbol) return;
    const match = universeRows.find((r) => r.symbol === quickSymbol);
    const id = `${quickSymbol}:${quickDirection}:${quickEntryDate || Date.now()}`;
    onAddTrade({
      id,
      symbol: quickSymbol,
      name: match?.name ?? quickSymbol,
      asset_class: match?.asset_class ?? 'stock',
      direction: quickDirection,
      entryDate: quickEntryDate || match?.date || undefined,
      cryptoVenue: match?.asset_class === 'crypto' ? cryptoVenue : 'spot',
      leverage: match?.asset_class === 'crypto' && cryptoVenue === 'futures' ? cryptoLeverage : 1,
      sourceView: 'Backtest Lab',
    });
  };

  const handleLoadActionableSignals = () => {
    const actionable = actionableSignals
      .filter((s) => s.direction === 'long' || s.direction === 'short')
      .slice(0, 5);
    if (actionable.length === 0) return;
    const nextTrades: SelectedTradeSpec[] = actionable.map((s) => ({
      id: `${s.symbol}:${s.direction}`,
      symbol: s.symbol,
      name: s.name,
      asset_class: s.asset_class,
      direction: s.direction === 'short' ? 'short' : 'long',
      entryDate: s.date,
      cryptoVenue: s.asset_class === 'crypto' ? defaultCryptoMode : 'spot',
      leverage: s.asset_class === 'crypto' && defaultCryptoMode === 'futures' ? defaultCryptoLeverage : 1,
      sourceView: 'Daily Signals',
    }));
    onReplaceTrades(nextTrades);
    setCustomError(null);
  };

  const handleLoadStarterPreset = (preset: 'tech_gold' | 'crypto_pair') => {
    const specs: SelectedTradeSpec[] =
      preset === 'tech_gold'
        ? [
            { id: 'starter:AAPL:long', symbol: 'AAPL', name: 'Apple', asset_class: 'stock', direction: 'long', sourceView: 'Starter Mix' },
            { id: 'starter:NVDA:long', symbol: 'NVDA', name: 'NVIDIA', asset_class: 'stock', direction: 'long', sourceView: 'Starter Mix' },
            { id: 'starter:GC=F:long', symbol: 'GC=F', name: 'Gold Futures', asset_class: 'commodity', direction: 'long', sourceView: 'Starter Mix' },
          ]
        : [
            { id: 'starter:BTC-USD:long', symbol: 'BTC-USD', name: 'Bitcoin', asset_class: 'crypto', direction: 'long', cryptoVenue: 'spot', leverage: 1, sourceView: 'Starter Mix' },
            { id: 'starter:ETH-USD:long', symbol: 'ETH-USD', name: 'Ethereum', asset_class: 'crypto', direction: 'long', cryptoVenue: 'spot', leverage: 1, sourceView: 'Starter Mix' },
          ];
    onReplaceTrades(specs);
    setCustomError(null);
  };

  const handleSaveBasket = async () => {
    const trimmed = basketName.trim();
    if (!trimmed || selectedTrades.length === 0) return;
    setSavingBasket(true);
    try {
      const res = await fetch('/api/backtest/baskets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmed,
          trades: selectedTrades,
          params: {
            timeframe: customTimeframe,
            timeMode,
            lookbackMonths: customLookbackMonths,
            checkpointInterval,
            specificDates,
            stopAtrMult: customStopAtr,
            targetRMultiple: customTargetR,
            holdBars: customHoldBars,
          },
        }),
      });
      const json = await res.json();
      if (res.ok && Array.isArray(json.baskets)) {
        setSavedBaskets(json.baskets);
        setBasketName('');
      }
    } finally {
      setSavingBasket(false);
    }
  };

  const handleLoadSavedBasket = (basket: SavedTradeBasket) => {
    onReplaceTrades(basket.trades);
    if (basket.params.timeframe) setCustomTimeframe(basket.params.timeframe);
    if (basket.params.timeMode) setTimeMode(basket.params.timeMode);
    if (basket.params.lookbackMonths != null) setCustomLookbackMonths(basket.params.lookbackMonths);
    if (basket.params.checkpointInterval) setCheckpointInterval(basket.params.checkpointInterval);
    if (Array.isArray(basket.params.specificDates) && basket.params.specificDates.length > 0) {
      setSpecificDates(basket.params.specificDates);
    }
    if (basket.params.stopAtrMult != null) {
      setCustomStopAtr(basket.params.stopAtrMult);
      setRiskPreset('custom');
    }
    if (basket.params.targetRMultiple != null) setCustomTargetR(basket.params.targetRMultiple);
    if (basket.params.holdBars != null) setCustomHoldBars(basket.params.holdBars);
    setCustomResult(null);
  };

  const handleDeleteSavedBasket = async (id: number) => {
    const res = await fetch(`/api/backtest/baskets/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (res.ok && Array.isArray(json.baskets)) {
      setSavedBaskets(json.baskets);
    }
  };

  const s = data?.summary;
  const endingUsd = customResult ? virtualBudget * (1 + customResult.summary.totalReturnPct / 100) : virtualBudget;
  const profitUsd = endingUsd - virtualBudget;
  const benchEndingUsd = customResult ? virtualBudget * (1 + customResult.summary.benchmarkReturnPct / 100) : virtualBudget;

  return (
    <div className="space-y-6">
      {/* Header + Beginner Overview */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl">
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100 font-display">
            Backtest Lab — Test Trades Before Risking Real Money
          </h1>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            A backtest replays real historical prices to show how your trade ideas would have performed in the past. Pick your trades, pick when to test them, and see if the setup works consistently.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md text-xs shrink-0">
          <button
            type="button"
            onClick={() => setLabMode('custom')}
            className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap ${
              labMode === 'custom'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Test Selected Trades ({selectedTrades.length})
          </button>
          <button
            type="button"
            onClick={() => setLabMode('rule_scan')}
            className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap ${
              labMode === 'rule_scan'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Full Strategy Scan (Advanced)
          </button>
        </div>
      </div>

      {labMode === 'custom' ? (
        <div className="space-y-6">
          {/* STEP 1: Pick Trades */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-[11px] font-mono uppercase tracking-wider text-blue-700 dark:text-blue-400 font-semibold">
                  Step 1 of 3
                </div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  Pick the trades you want to test ({selectedTrades.length} selected)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Tick checkboxes anywhere in Daily Signals, Scanner, or Track Record — or pick a starter basket or individual asset below.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {actionableSignals.some((sig) => sig.direction !== 'avoid') && (
                  <button
                    type="button"
                    onClick={handleLoadActionableSignals}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 whitespace-nowrap"
                  >
                    Use Today&apos;s Top Picks
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleLoadStarterPreset('tech_gold')}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Starter: Tech + Gold
                </button>
                <button
                  type="button"
                  onClick={() => handleLoadStarterPreset('crypto_pair')}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Starter: BTC + ETH
                </button>
                {selectedTrades.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onClearTrades();
                      setCustomResult(null);
                    }}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
                  >
                    Clear List
                  </button>
                )}
              </div>
            </div>

            {/* Quick Add Row */}
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-wrap items-end gap-2.5">
                <label className="text-xs space-y-1">
                  <span className="text-slate-600 dark:text-slate-400 block font-medium">Stock / Commodity / Crypto</span>
                  <select
                    value={quickSymbol}
                    onChange={(e) => setQuickSymbol(e.target.value)}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs min-w-[170px]"
                  >
                    {universeRows.length === 0 ? (
                      <option value="AAPL">AAPL</option>
                    ) : (
                      universeRows.map((r) => (
                        <option key={r.symbol} value={r.symbol}>
                          {r.symbol} · {r.name}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="text-xs space-y-1">
                  <span className="text-slate-600 dark:text-slate-400 block font-medium">Your Bet</span>
                  <select
                    value={quickDirection}
                    onChange={(e) => setQuickDirection(e.target.value as 'long' | 'short')}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="long">Buy · Price Goes Up (Long)</option>
                    <option value="short">Sell Short · Price Goes Down</option>
                  </select>
                </label>

                <label className="text-xs space-y-1">
                  <span className="text-slate-600 dark:text-slate-400 block font-medium">Specific Start Date (Optional)</span>
                  <input
                    type="date"
                    value={quickEntryDate}
                    onChange={(e) => setQuickEntryDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                  />
                </label>

                <button
                  type="button"
                  onClick={handleAddQuickTrade}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add to Test
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs space-y-1">
                  <span className="text-slate-600 dark:text-slate-400 block font-medium">Save This Mix for Later</span>
                  <input
                    type="text"
                    value={basketName}
                    onChange={(e) => setBasketName(e.target.value)}
                    placeholder="Name this basket..."
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs w-44"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleSaveBasket}
                  disabled={savingBasket || !basketName.trim() || selectedTrades.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  Save
                </button>
              </div>
            </div>

            {savedBaskets.length > 0 && (
              <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Saved Mixes:</span>
                {savedBaskets.map((b) => (
                  <div
                    key={b.id}
                    className="inline-flex items-center border border-slate-200 dark:border-slate-700 rounded-md overflow-hidden bg-white dark:bg-slate-950"
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadSavedBasket(b)}
                      className="px-2.5 py-1 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
                    >
                      {b.name} ({b.trades.length})
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete saved basket ${b.name}`}
                      onClick={() => handleDeleteSavedBasket(b.id)}
                      className="px-1.5 py-1 text-slate-400 hover:text-red-600 border-l border-slate-200 dark:border-slate-700"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {selectedTrades.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Your test basket is empty
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Click one of the starter buttons above (like &ldquo;Starter: Tech + Gold&rdquo; or &ldquo;Use Today&apos;s Top Picks&rdquo;), or add any symbol using the dropdown above.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                      <th className="px-4 py-2 font-medium">Asset</th>
                      <th className="px-4 py-2 font-medium">Direction (Click to flip)</th>
                      <th className="px-4 py-2 font-medium">Staged Date</th>
                      <th className="px-4 py-2 font-medium">Trading Type</th>
                      <th className="px-4 py-2 font-medium">Added From</th>
                      <th className="px-4 py-2 font-medium text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {selectedTrades.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5">
                          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {t.symbol}
                          </span>
                          {t.name && (
                            <span className="ml-2 text-slate-500 dark:text-slate-400">{t.name}</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateTrade(t.id, {
                                direction: t.direction === 'long' ? 'short' : 'long',
                              })
                            }
                            className={`px-2.5 py-1 rounded border font-medium text-[11px] ${
                              t.direction === 'long'
                                ? 'border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/30'
                                : 'border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 bg-red-50/50 dark:bg-red-950/30'
                            }`}
                          >
                            {t.direction === 'long' ? 'Buy (Price Up)' : 'Short (Price Down)'}
                          </button>
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="text"
                            value={t.entryDate ?? ''}
                            placeholder="Auto"
                            onChange={(e) => onUpdateTrade(t.id, { entryDate: e.target.value })}
                            className="w-28 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          {t.asset_class === 'crypto' ? (
                            <div className="flex items-center gap-1.5">
                              <select
                                value={t.cryptoVenue ?? 'spot'}
                                onChange={(e) =>
                                  onUpdateTrade(t.id, {
                                    cryptoVenue: e.target.value as CryptoTradingMode,
                                  })
                                }
                                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                              >
                                <option value="spot">Spot (1× No Leverage)</option>
                                <option value="futures">Futures (With Leverage)</option>
                              </select>
                              {(t.cryptoVenue ?? 'spot') === 'futures' && (
                                <select
                                  value={t.leverage ?? 3}
                                  onChange={(e) =>
                                    onUpdateTrade(t.id, { leverage: Number(e.target.value) })
                                  }
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                                >
                                  {[2, 3, 5, 10, 20].map((lv) => (
                                    <option key={lv} value={lv}>
                                      {lv}×
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-500 capitalize">
                              {t.asset_class ?? 'stock'} (Standard)
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">
                          {t.sourceView ?? 'Manual'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            aria-label={`Remove ${t.symbol}`}
                            onClick={() => onRemoveTrade(t.id)}
                            className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* STEP 2 & STEP 3 Form */}
          <form onSubmit={handleRunCustomBacktest} className="space-y-6">
            {/* STEP 2: Choose When to Test */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div>
                <div className="text-[11px] font-mono uppercase tracking-wider text-blue-700 dark:text-blue-400 font-semibold">
                  Step 2 of 3
                </div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  Choose when to test your trades
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Testing across many dates tells you whether an idea actually works over time instead of just getting lucky once.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(
                  [
                    {
                      id: 'rolling_checkpoints' as const,
                      title: 'Test Repeatedly Over Recent Months',
                      badge: 'Recommended',
                      desc: 'Simulates entering your trades every 1–4 weeks over the past months so you can see how often they work.',
                    },
                    {
                      id: 'specific_dates' as const,
                      title: 'Pick Exact Calendar Dates',
                      badge: '',
                      desc: 'Choose specific dates (e.g. a market dip or rally) to check "What if I bought on those exact days?"',
                    },
                    {
                      id: 'trade_dates' as const,
                      title: 'Use Each Trade’s Own Date',
                      badge: '',
                      desc: 'Tests each trade once starting from the Staged Date listed in Step 1.',
                    },
                  ] as const
                ).map((opt) => {
                  const active = timeMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTimeMode(opt.id)}
                      className={`text-left p-3.5 rounded-lg border transition-colors ${
                        active
                          ? 'border-blue-700 bg-blue-50/60 dark:border-blue-500 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {opt.title}
                        </span>
                        {opt.badge && (
                          <span className="text-[11px] font-medium text-blue-700 dark:text-blue-400">
                            {opt.badge}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Relevant Sub-Controls for Step 2 */}
              <div className="pt-2 flex flex-wrap items-end gap-4 text-xs">
                <label className="space-y-1">
                  <span className="text-slate-600 dark:text-slate-400 block font-medium">Chart Timeframe</span>
                  <select
                    value={customTimeframe}
                    onChange={(e) => setCustomTimeframe(e.target.value as Timeframe)}
                    className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="1d">Daily Bars (1D — Best for swing trades)</option>
                    <option value="1wk">Weekly Bars (1W — Longer trends)</option>
                    <option value="4h">4-Hour Bars (4H — Faster moves)</option>
                    <option value="1h">1-Hour Bars (1H — Short intraday)</option>
                  </select>
                </label>

                {timeMode === 'rolling_checkpoints' && (
                  <>
                    <label className="space-y-1">
                      <span className="text-slate-600 dark:text-slate-400 block font-medium">How Far Back?</span>
                      <select
                        value={customLookbackMonths}
                        onChange={(e) => setCustomLookbackMonths(Number(e.target.value))}
                        className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value={3}>Last 3 Months</option>
                        <option value={6}>Last 6 Months</option>
                        <option value={12}>Last 12 Months</option>
                        <option value={0}>All Available History</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-600 dark:text-slate-400 block font-medium">How Often to Test?</span>
                      <select
                        value={checkpointInterval}
                        onChange={(e) =>
                          setCheckpointInterval(e.target.value as 'weekly' | 'biweekly' | 'monthly')
                        }
                        className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="weekly">Once a Week (Most tests)</option>
                        <option value="biweekly">Every 2 Weeks (Balanced)</option>
                        <option value="monthly">Once a Month</option>
                      </select>
                    </label>
                  </>
                )}
              </div>

              {timeMode === 'specific_dates' && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 font-medium">
                    <Calendar className="w-3.5 h-3.5" /> Starting Dates to Test:
                  </span>
                  {specificDates.map((dt) => (
                    <span
                      key={dt}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                    >
                      {dt}
                      <button
                        type="button"
                        aria-label={`Remove date ${dt}`}
                        onClick={() => setSpecificDates((prev) => prev.filter((d) => d !== dt))}
                        className="text-slate-400 hover:text-red-600"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  <div className="inline-flex items-center gap-1">
                    <input
                      type="date"
                      value={newSpecificDate}
                      onChange={(e) => setNewSpecificDate(e.target.value)}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newSpecificDate) return;
                        setSpecificDates((prev) =>
                          prev.includes(newSpecificDate)
                            ? prev
                            : [...prev, newSpecificDate].sort()
                        );
                        setNewSpecificDate('');
                      }}
                      className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    >
                      + Add Date
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* STEP 3: Starting Budget & Profit/Safety Rules */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div>
                <div className="text-[11px] font-mono uppercase tracking-wider text-blue-700 dark:text-blue-400 font-semibold">
                  Step 3 of 3
                </div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  Set your starting budget &amp; when to exit each trade
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Every simulated trade automatically uses a safety net (stop-loss), a profit goal (take-profit), and a time limit so losses never run unchecked.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Virtual Budget */}
                <div className="lg:col-span-4 space-y-2 text-xs">
                  <div className="font-medium text-slate-700 dark:text-slate-300">
                    Virtual Starting Budget (Practice Money)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[1000, 5000, 10000, 25000].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setVirtualBudget(amt)}
                        className={`px-2.5 py-1.5 rounded border font-mono tabular-nums transition-colors ${
                          virtualBudget === amt
                            ? 'border-blue-700 bg-blue-50 dark:border-blue-500 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 font-semibold'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {fmtUsd(amt)}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={100}
                      step={500}
                      aria-label="Custom virtual starting budget"
                      value={virtualBudget}
                      onChange={(e) => setVirtualBudget(Math.max(100, Number(e.target.value) || 1000))}
                      className="w-24 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                    />
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Used only to show dollar profit &amp; loss instead of raw percentages.
                  </p>
                </div>

                {/* Risk Style Presets */}
                <div className="lg:col-span-8 space-y-2 text-xs">
                  <div className="font-medium text-slate-700 dark:text-slate-300">
                    Profit Goal &amp; Safety Net Style
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
                    {(
                      [
                        {
                          id: 'balanced' as const,
                          name: 'Balanced',
                          detail: 'Normal safety stop · 2× profit target · up to 15 bars',
                        },
                        {
                          id: 'quick' as const,
                          name: 'Quick & Tight',
                          detail: 'Tight safety stop · 1.5× faster target · up to 7 bars',
                        },
                        {
                          id: 'wide' as const,
                          name: 'Patient Swing',
                          detail: 'Wider price cushion · 2.6× bigger target · up to 25 bars',
                        },
                        {
                          id: 'custom' as const,
                          name: 'Custom Numbers',
                          detail: 'Adjust exact stop width, target ratio & max bars',
                        },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyRiskPreset(p.id)}
                        className={`text-left p-2.5 rounded-md border transition-colors ${
                          riskPreset === p.id
                            ? 'border-blue-700 bg-blue-50/60 dark:border-blue-500 dark:bg-blue-950/30'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                          {p.detail}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {riskPreset === 'custom' && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-700 dark:text-slate-300 font-medium block">
                      Safety Stop Width (ATR Multiple)
                    </span>
                    <input
                      type="number"
                      step="0.2"
                      min={0.6}
                      max={4}
                      value={customStopAtr}
                      onChange={(e) => setCustomStopAtr(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                      How much normal price wiggle room you give a trade before cutting losses (2.0 is standard).
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-700 dark:text-slate-300 font-medium block">
                      Profit Target (Reward vs. Risk)
                    </span>
                    <input
                      type="number"
                      step="0.2"
                      min={1}
                      max={5}
                      value={customTargetR}
                      onChange={(e) => setCustomTargetR(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                      2.0 means aiming to make $2 for every $1 you could lose at your safety stop.
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-700 dark:text-slate-300 font-medium block">
                      Max Holding Time (Bars)
                    </span>
                    <input
                      type="number"
                      min={2}
                      max={90}
                      value={customHoldBars}
                      onChange={(e) => setCustomHoldBars(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                      Close the trade automatically after this many {customTimeframe.toUpperCase()} candles if neither target nor stop is hit.
                    </span>
                  </label>
                </div>
              )}

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <Info className="w-3.5 h-3.5 shrink-0" />
                  Includes realistic trading fees &amp; enters on the next session open so results never peek into the future.
                </div>
                <button
                  type="submit"
                  disabled={customRunning || selectedTrades.length === 0}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {customRunning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  {customRunning ? 'Running Backtest...' : 'Run Backtest Simulation'}
                </button>
              </div>
            </div>
          </form>

          {customError && (
            <div className="px-4 py-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
              {customError}
            </div>
          )}

          {customResult && (
            <div className="space-y-6">
              {customResult.warnings.length > 0 && (
                <div className="px-4 py-3 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 space-y-1">
                  {customResult.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}

              {/* Plain-English Verdict Banner */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Plain-English Summary
                </div>
                <p className="text-sm text-slate-900 dark:text-slate-100 leading-relaxed">
                  If you started with{' '}
                  <span className="font-mono font-semibold">{fmtUsd(virtualBudget)}</span> and tested{' '}
                  <span className="font-semibold">
                    {selectedTrades.length} selected trade{selectedTrades.length === 1 ? '' : 's'}
                  </span>{' '}
                  across{' '}
                  <span className="font-mono font-semibold">
                    {customResult.summary.checkpointsTested} different starting time
                    {customResult.summary.checkpointsTested === 1 ? '' : 's'}
                  </span>
                  , your basket made money in{' '}
                  <span
                    className={`font-mono font-semibold ${
                      customResult.summary.checkpointPassRatePct >= 50
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {customResult.summary.checkpointsPassed} out of {customResult.summary.checkpointsTested} (
                    {customResult.summary.checkpointPassRatePct}%)
                  </span>
                  . Your practice balance finished at{' '}
                  <span
                    className={`font-mono font-semibold ${
                      profitUsd >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {fmtUsd(endingUsd)} ({fmtSignedUsd(profitUsd)} /{' '}
                    {customResult.summary.totalReturnPct >= 0 ? '+' : ''}
                    {customResult.summary.totalReturnPct}%)
                  </span>
                  , compared to{' '}
                  <span className="font-mono font-semibold">
                    {fmtUsd(benchEndingUsd)} ({customResult.summary.benchmarkReturnPct >= 0 ? '+' : ''}
                    {customResult.summary.benchmarkReturnPct}%)
                  </span>{' '}
                  if you had simply held the S&amp;P 500 stock index.
                </p>
              </div>

              {/* Beginner-Readable KPI Strip */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
                <div className="p-4">
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">Ending Value</div>
                  <div
                    className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
                      profitUsd >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {fmtUsd(endingUsd)}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {fmtSignedUsd(profitUsd)} ({customResult.summary.totalReturnPct >= 0 ? '+' : ''}
                    {customResult.summary.totalReturnPct}%)
                  </div>
                </div>

                <div className="p-4">
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">S&amp;P 500 Market</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {fmtUsd(benchEndingUsd)}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {customResult.summary.benchmarkReturnPct >= 0 ? '+' : ''}
                    {customResult.summary.benchmarkReturnPct}% passive buy &amp; hold
                  </div>
                </div>

                <div className="p-4">
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">Dates That Worked</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {customResult.summary.checkpointsPassed}/{customResult.summary.checkpointsTested}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {customResult.summary.checkpointPassRatePct}% profitable start dates
                  </div>
                </div>

                <div className="p-4">
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">Winning Trades</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {customResult.summary.winRatePct}%
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Avg win +{customResult.summary.avgWinPct}% · loss {customResult.summary.avgLossPct}%
                  </div>
                </div>

                <div className="p-4">
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">Biggest Dip</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-red-700 dark:text-red-400">
                    -{customResult.summary.maxDrawdownPct}%
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Worst drop from a peak
                  </div>
                </div>

                <div className="p-4">
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">Gain vs. Loss Ratio</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {customResult.summary.profitFactor.toFixed(2)}×
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    ${customResult.summary.profitFactor.toFixed(2)} won per $1 lost
                  </div>
                </div>
              </div>

              {/* Optional Pro Metrics Toggle */}
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowProMetrics((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  {showProMetrics ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  {showProMetrics ? 'Hide Advanced Pro Stats' : 'Show Advanced Pro Stats (Sharpe, R-Multiple)'}
                </button>
              </div>

              {showProMetrics && (
                <div className="bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-lg px-5 py-3 flex flex-wrap gap-6 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  <span>
                    Sharpe Ratio: <strong>{customResult.summary.sharpeRatio.toFixed(2)}</strong>
                  </span>
                  <span>
                    Trades: <strong>{customResult.summary.totalTrades}</strong>
                  </span>
                  <span>
                    Avg Hold: <strong>{customResult.summary.avgHoldingBars} bars</strong>
                  </span>
                  <span>
                    Peak Exposure: <strong>{customResult.summary.peakExposurePct ?? 100}%</strong> (100% cap)
                  </span>
                  <span>
                    Gap Stop Fills: <strong>{customResult.summary.gapEventsCount ?? 0}</strong>
                  </span>
                  <span>
                    Fees + Carry: <strong>{((customResult.summary.totalFeesPct ?? 0) + (customResult.summary.totalCarryCostPct ?? 0)).toFixed(2)}%</strong>
                  </span>
                  <span>
                    Curve: <strong>{customResult.summary.markedToMarket ? 'Mark-to-Market' : 'Closed-only'}</strong>
                  </span>
                </div>
              )}

              {/* Equity Curve */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      How Your {fmtUsd(virtualBudget)} Practice Budget Grew Over Time
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Blue line = your selected trades · Dashed gray line = just buying &amp; holding the S&amp;P 500.
                    </p>
                  </div>
                </div>
                <EquityCurveChart data={customResult.equityCurve} startingCapital={virtualBudget} />
              </div>

              {/* Effectiveness Across Different Times + Per-Trade Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Did It Work at Different Times? ({customResult.checkpoints.length} dates)
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Each row shows what happened if you started your trade basket on that date.
                    </p>
                  </div>
                  <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                          <th className="px-4 py-2 font-medium">Start Date</th>
                          <th className="px-4 py-2 font-medium">Market Mood</th>
                          <th className="px-4 py-2 font-medium text-right">Winning Trades</th>
                          <th className="px-4 py-2 font-medium text-right">Basket Gain/Loss</th>
                          <th className="px-4 py-2 font-medium text-right">Result</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                        {customResult.checkpoints.map((cp) => (
                          <tr key={cp.checkpointDate} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-4 py-2 text-slate-900 dark:text-slate-100">
                              {cp.checkpointDate}
                            </td>
                            <td className="px-4 py-2 font-sans text-slate-600 dark:text-slate-300">
                              {formatRegime(cp.regime)}
                            </td>
                            <td className="px-4 py-2 text-right">
                              {cp.winsCount}/{cp.tradesCount} ({cp.winRatePct}%)
                            </td>
                            <td
                              className={`px-4 py-2 text-right font-medium ${
                                cp.basketReturnPct >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {cp.basketReturnPct >= 0 ? '+' : ''}
                              {cp.basketReturnPct}%
                            </td>
                            <td
                              className={`px-4 py-2 text-right font-sans font-medium ${
                                cp.passed
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {cp.passed ? 'Made Money' : 'Lost Money'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Which Trades Helped Most? ({customResult.byTrade.length})
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Average result of each pick across all the dates tested.
                    </p>
                  </div>
                  <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                          <th className="px-4 py-2 font-medium">Asset</th>
                          <th className="px-4 py-2 font-medium">Bet</th>
                          <th className="px-4 py-2 font-medium text-right">Win %</th>
                          <th className="px-4 py-2 font-medium text-right">Avg Result</th>
                          <th className="px-4 py-2 font-medium text-right">Best / Worst</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                        {customResult.byTrade.map((row) => (
                          <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-4 py-2 font-semibold text-slate-900 dark:text-slate-100">
                              {row.symbol}{' '}
                              <span className="font-sans font-normal text-slate-400">
                                · {row.asset_class}
                              </span>
                            </td>
                            <td
                              className={`px-4 py-2 font-sans font-medium ${
                                row.direction === 'long'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {row.direction === 'long' ? 'Buy (Up)' : 'Short (Down)'}
                            </td>
                            <td className="px-4 py-2 text-right">{row.winRatePct}%</td>
                            <td
                              className={`px-4 py-2 text-right font-medium ${
                                row.avgNetReturnPct >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {row.avgNetReturnPct >= 0 ? '+' : ''}
                              {row.avgNetReturnPct}%
                            </td>
                            <td className="px-4 py-2 text-right text-slate-500">
                              <span className="text-emerald-700 dark:text-emerald-400">
                                +{row.bestReturnPct}%
                              </span>{' '}
                              / <span className="text-red-700 dark:text-red-400">{row.worstReturnPct}%</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Simulated Trades Ledger */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Individual Trade Log ({customResult.trades.length} total trades)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Exact entry price, exit price, and why each simulated trade closed (after estimated fees).
                  </p>
                </div>
                <div className="overflow-x-auto max-h-[400px] overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                        <th className="px-4 py-2.5 font-medium">Asset</th>
                        <th className="px-4 py-2.5 font-medium">Bet</th>
                        <th className="px-4 py-2.5 font-medium">Entered</th>
                        <th className="px-4 py-2.5 font-medium">Exited</th>
                        <th className="px-4 py-2.5 font-medium text-right">Buy/Sell Price</th>
                        <th className="px-4 py-2.5 font-medium text-right">Exit Price</th>
                        <th className="px-4 py-2.5 font-medium">Why It Closed</th>
                        <th className="px-4 py-2.5 font-medium text-right">Gain / Loss</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {customResult.trades.slice(0, 80).map((t, idx) => (
                        <tr
                          key={`${t.symbol}-${t.entry_date}-${idx}`}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/50"
                        >
                          <td className="px-4 py-2 font-semibold text-slate-900 dark:text-slate-100">
                            {t.symbol}{' '}
                            <span className="font-sans font-normal text-slate-400">
                              · {t.asset_class}
                            </span>
                          </td>
                          <td
                            className={`px-4 py-2 font-sans font-medium ${
                              t.direction === 'long'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {t.direction === 'long' ? 'Buy (Up)' : 'Short (Down)'}
                          </td>
                          <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{t.entry_date}</td>
                          <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{t.exit_date}</td>
                          <td className="px-4 py-2 text-right">{t.entry_price}</td>
                          <td className="px-4 py-2 text-right">{t.exit_price}</td>
                          <td className="px-4 py-2 font-sans text-slate-600 dark:text-slate-300">
                            {formatExitReason(t.exit_reason)}
                          </td>
                          <td
                            className={`px-4 py-2 text-right font-medium ${
                              t.net_return_pct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {t.net_return_pct >= 0 ? '+' : ''}
                            {t.net_return_pct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" /> Running full-market strategy scan...
        </div>
      ) : error ? (
        <div className="p-6 text-sm text-red-600">{error}</div>
      ) : (
        <>
          {/* Global Rule-Engine Simulation Controls */}
          <form
            onSubmit={handleRunBacktest}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
          >
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Full Strategy Scan (Automatic Rules Across All Assets)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Tests what would have happened if you automatically took every signal above your Minimum Conviction Score across the entire market.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Time Period</span>
                <select
                  value={lookbackMonths}
                  onChange={(e) => setLookbackMonths(Number(e.target.value))}
                  className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value={0}>Full History (2 Years)</option>
                  <option value={12}>Last 12 Months</option>
                  <option value={6}>Last 6 Months</option>
                  <option value={3}>Last 3 Months</option>
                </select>
              </label>
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Min Signal Score (50–95)</span>
                <input
                  type="number"
                  min={50}
                  max={95}
                  value={scoreThreshold}
                  onChange={(e) => setScoreThreshold(Number(e.target.value))}
                  className="w-28 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Safety Stop Width (ATR)</span>
                <input
                  type="number"
                  step="0.2"
                  min={0.8}
                  max={4}
                  value={stopAtrMult}
                  onChange={(e) => setStopAtrMult(Number(e.target.value))}
                  className="w-28 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Profit Goal (Reward:Risk)</span>
                <input
                  type="number"
                  step="0.2"
                  min={1.0}
                  max={5}
                  value={targetRMultiple}
                  onChange={(e) => setTargetRMultiple(Number(e.target.value))}
                  className="w-28 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Max Hold Days</span>
                <input
                  type="number"
                  min={5}
                  max={45}
                  value={timeStopDays}
                  onChange={(e) => setTimeStopDays(Number(e.target.value))}
                  className="w-24 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Market Type</span>
                <select
                  value={assetClassFilter}
                  onChange={(e) => setAssetClassFilter(e.target.value as typeof assetClassFilter)}
                  className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="all">All Markets</option>
                  <option value="stock">Stocks Only</option>
                  <option value="commodity">Commodities Only</option>
                  <option value="crypto">Crypto Only</option>
                </select>
              </label>
              <label className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Crypto Trading Mode</span>
                <select
                  value={cryptoVenue}
                  onChange={(e) => setCryptoVenue(e.target.value as 'spot' | 'futures')}
                  className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="spot">Spot (1× · No Leverage)</option>
                  <option value="futures">Perp Futures (Leveraged)</option>
                </select>
              </label>
              {cryptoVenue === 'futures' && (
                <label className="text-xs space-y-1">
                  <span className="text-slate-500 dark:text-slate-400 block">Crypto Leverage</span>
                  <select
                    value={cryptoLeverage}
                    onChange={(e) => setCryptoLeverage(Number(e.target.value))}
                    className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                  >
                    <option value={2}>2×</option>
                    <option value={3}>3×</option>
                    <option value={5}>5×</option>
                    <option value={10}>10×</option>
                  </select>
                </label>
              )}

              <button
                type="submit"
                disabled={running}
                className="ml-auto inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
              >
                {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {running ? 'Scanning...' : 'Run Strategy Scan'}
              </button>
            </div>
          </form>

          {s && (
            <>
              {/* Summary KPI Grid */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Strategy Return</div>
                  <div
                    className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
                      s.totalReturnPct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {s.totalReturnPct >= 0 ? '+' : ''}
                    {s.totalReturnPct}%
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">S&amp;P 500 Market</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {s.benchmarkReturnPct >= 0 ? '+' : ''}
                    {s.benchmarkReturnPct}%
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Winning Trades</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {s.winRatePct}%
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Gain vs. Loss Ratio</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {s.profitFactor.toFixed(2)}×
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Sharpe Score</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {s.sharpeRatio.toFixed(2)}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Biggest Dip</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-red-700 dark:text-red-400">
                    -{s.maxDrawdownPct}%
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Total Trades</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {s.totalTrades}
                  </div>
                </div>
              </div>

              {/* Equity Curve */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Simulated Growth Curve (Base 100 · Next-Day Open Fills)
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    Yearly Rate {s.cagrPct}% · Avg Hold {s.avgHoldingDays}d · Avg Win +{s.avgWinPct}% / Loss {s.avgLossPct}%
                  </span>
                </div>
                <EquityCurveChart data={data?.equityCurve ?? []} />
              </div>

              {/* Walk-Forward, Sensitivity & Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Time-Period Splits &amp; Market Mood Breakdown
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Splits history into 3 separate periods to verify the rules don&apos;t only work in one month.
                    </p>
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                        <th className="py-2 font-medium">Time Split</th>
                        <th className="py-2 font-medium">Dates</th>
                        <th className="py-2 font-medium text-right">Trades</th>
                        <th className="py-2 font-medium text-right">Win %</th>
                        <th className="py-2 font-medium text-right">Return</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {s.walkForwardWindows.map((w) => (
                        <tr key={w.window}>
                          <td className="py-2 font-sans font-medium text-slate-900 dark:text-slate-100">{w.window}</td>
                          <td className="py-2 text-slate-500">{w.period}</td>
                          <td className="py-2 text-right">{w.trades}</td>
                          <td className="py-2 text-right">{w.winRatePct}%</td>
                          <td
                            className={`py-2 text-right ${
                              w.returnPct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {w.returnPct >= 0 ? '+' : ''}
                            {w.returnPct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 gap-4 text-xs">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-slate-100 mb-1.5">By Market Type</div>
                      {Object.entries(s.byAssetClass).map(([cls, m]) => (
                        <div key={cls} className="flex justify-between py-1 font-mono tabular-nums">
                          <span className="capitalize font-sans text-slate-600 dark:text-slate-400">{cls}</span>
                          <span>
                            {m.trades} tr · {m.winRatePct}% · {m.avgReturnPct >= 0 ? '+' : ''}
                            {m.avgReturnPct}%
                          </span>
                        </div>
                      ))}
                    </div>
                    <div>
                      <div className="font-medium text-slate-900 dark:text-slate-100 mb-1.5">By Market Direction</div>
                      {Object.entries(s.byRegime).map(([reg, m]) => (
                        <div key={reg} className="flex justify-between py-1 font-mono tabular-nums">
                          <span className="font-sans text-slate-600 dark:text-slate-400">
                            {reg === 'bullish' ? 'Market Rising' : 'Market Falling'}
                          </span>
                          <span>
                            {m.trades} tr · {m.winRatePct}% · {m.avgReturnPct >= 0 ? '+' : ''}
                            {m.avgReturnPct}%
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Rule Stability (±20%) &amp; Fairness Check
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Nudges your stop &amp; score settings up/down to make sure the strategy isn&apos;t fragile.
                    </p>
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                        <th className="py-2 font-medium">Setting Test</th>
                        <th className="py-2 font-medium text-right">Win %</th>
                        <th className="py-2 font-medium text-right">Sharpe</th>
                        <th className="py-2 font-medium text-right">Total Return</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {s.sensitivity.map((row) => (
                        <tr key={row.label}>
                          <td className="py-2 font-sans text-slate-900 dark:text-slate-100">{row.label}</td>
                          <td className="py-2 text-right">{row.winRatePct}%</td>
                          <td className="py-2 text-right">{row.sharpeRatio.toFixed(2)}</td>
                          <td
                            className={`py-2 text-right ${
                              row.totalReturnPct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {row.totalReturnPct >= 0 ? '+' : ''}
                            {row.totalReturnPct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        No-Cheating (Look-Ahead) &amp; Execution Audit
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          s.lookAheadIntegrity.passed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {s.lookAheadIntegrity.passed ? 'PASSED' : 'LOW-EDGE WARNING'}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      {s.lookAheadIntegrity.note} Real signal return:{' '}
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {s.lookAheadIntegrity.causalReturnPct}%
                      </span>{' '}
                      vs. Random Shuffled Dates:{' '}
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {s.lookAheadIntegrity.shuffledReturnPct}%
                      </span>
                      .
                    </p>
                    {s.realismStats && (
                      <p className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        Gap stop fills: {s.realismStats.gapEventsCount} · Cumulative fees: {s.realismStats.totalFeesPct}% · Borrow/funding carry: {s.realismStats.totalCarryCostPct}%
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Simulated Trades Ledger */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Recent Simulated Trades (After Estimated Fees)
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                        <th className="px-4 py-2.5 font-medium">Asset</th>
                        <th className="px-4 py-2.5 font-medium">Bet</th>
                        <th className="px-4 py-2.5 font-medium">Entered</th>
                        <th className="px-4 py-2.5 font-medium">Exited</th>
                        <th className="px-4 py-2.5 font-medium text-right">Entry</th>
                        <th className="px-4 py-2.5 font-medium text-right">Exit</th>
                        <th className="px-4 py-2.5 font-medium">Why It Closed</th>
                        <th className="px-4 py-2.5 font-medium text-right">Days</th>
                        <th className="px-4 py-2.5 font-medium text-right">Gain / Loss</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {(data?.trades ?? []).slice(0, 30).map((t, idx) => (
                        <tr key={`${t.symbol}-${t.entry_date}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                          <td className="px-4 py-2 font-semibold text-slate-900 dark:text-slate-100">
                            {t.symbol} <span className="font-sans font-normal text-slate-400">· {t.asset_class}</span>
                          </td>
                          <td
                            className={`px-4 py-2 font-sans font-medium ${
                              t.direction === 'long' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {t.direction === 'long' ? 'Buy (Up)' : 'Short (Down)'}
                          </td>
                          <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{t.entry_date}</td>
                          <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{t.exit_date}</td>
                          <td className="px-4 py-2 text-right">{t.entry_price}</td>
                          <td className="px-4 py-2 text-right">{t.exit_price}</td>
                          <td className="px-4 py-2 font-sans text-slate-600 dark:text-slate-300">
                            {formatExitReason(t.exit_reason)}
                          </td>
                          <td className="px-4 py-2 text-right">{t.holding_days}</td>
                          <td
                            className={`px-4 py-2 text-right font-medium ${
                              t.net_return_pct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {t.net_return_pct >= 0 ? '+' : ''}
                            {t.net_return_pct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
