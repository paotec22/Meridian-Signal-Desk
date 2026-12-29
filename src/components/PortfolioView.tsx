import { AlertTriangle, Check, Edit2, Loader2, RefreshCw, ShieldAlert, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PaperPositionView, PortfolioSummary } from '../types';

function fmtUsd(v: number): string {
  return `$${Math.round(v).toLocaleString()}`;
}

function fmtSignedUsd(v: number): string {
  const abs = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${v >= 0 ? '+' : '-'}$${abs}`;
}

function fmtPrice(v: number): string {
  if (v >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

export function PortfolioView() {
  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editStop, setEditStop] = useState('');
  const [editTp, setEditTp] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const [closingPos, setClosingPos] = useState<PaperPositionView | null>(null);
  const [closePrice, setClosePrice] = useState('');
  const [closeReason, setCloseReason] = useState('manual');
  const [closeNotes, setCloseNotes] = useState('');

  const [maxHeatInput, setMaxHeatInput] = useState('6');
  const [maxDdInput, setMaxDdInput] = useState('15');
  const [resetCashInput, setResetCashInput] = useState('25000');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const loadPortfolio = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch('/api/portfolio');
      const data = (await res.json()) as { portfolio?: PortfolioSummary; error?: string };
      if (!res.ok || data.error || !data.portfolio) {
        throw new Error(data.error || 'Failed to load paper portfolio');
      }
      setPortfolio(data.portfolio);
      setMaxHeatInput(String(data.portfolio.account.max_portfolio_heat_pct));
      setMaxDdInput(String(data.portfolio.account.max_drawdown_halt_pct));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach portfolio API');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPortfolio();
  }, [loadPortfolio]);

  const startEdit = (p: PaperPositionView) => {
    setEditingId(p.id);
    setEditStop(String(p.stop_loss));
    setEditTp(String(p.take_profit));
    setEditNotes(p.notes || '');
  };

  const handleSaveEdit = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/portfolio/positions/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stop_loss: Number(editStop),
          take_profit: Number(editTp),
          notes: editNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Update failed');
      setPortfolio(data.portfolio);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmClose = async () => {
    if (!closingPos) return;
    setBusyId(closingPos.id);
    setError(null);
    try {
      const res = await fetch(`/api/portfolio/positions/${closingPos.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exit_price: closePrice ? Number(closePrice) : undefined,
          exit_reason: closeReason,
          notes: closeNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Close failed');
      setPortfolio(data.portfolio);
      setClosingPos(null);
      setCloseNotes('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Close failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/portfolio/positions/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Delete failed');
      setPortfolio(data.portfolio);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setSettingsSaved(false);
    setError(null);
    try {
      const res = await fetch('/api/portfolio/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          max_portfolio_heat_pct: Number(maxHeatInput),
          max_drawdown_halt_pct: Number(maxDdInput),
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Failed to update guardrails');
      setPortfolio(data.portfolio);
      setSettingsSaved(true);
      setTimeout(() => setSettingsSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update guardrails');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetAccount = async () => {
    setSavingSettings(true);
    setError(null);
    try {
      const res = await fetch('/api/portfolio/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starting_cash: Number(resetCashInput) }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Reset failed');
      setPortfolio(data.portfolio);
      setConfirmReset(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading) {
    return (
      <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading paper portfolio and live mark prices...
      </div>
    );
  }

  if (!portfolio) {
    return (
      <div className="p-6 text-sm text-red-600 dark:text-red-400">
        {error || 'Paper portfolio unavailable.'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100 font-display">
            Paper Portfolio &amp; Trade Journal
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Simulated execution ledger with portfolio heat caps, drawdown circuit breaker, slippage, fees, and carry tracking. No real money or broker connection.
          </p>
        </div>
        <button
          type="button"
          onClick={loadPortfolio}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Marks
        </button>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Alerts & Drawdown Circuit Breaker */}
      {portfolio.alerts.length > 0 && (
        <div className="space-y-2">
          {portfolio.alerts.map((a) => (
            <div
              key={a.id}
              className={`px-4 py-2.5 rounded-md border flex items-center gap-2 text-xs ${
                a.severity === 'critical'
                  ? 'border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
                  : a.severity === 'warning'
                  ? 'border-amber-300 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                  : 'border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300'
              }`}
            >
              {a.severity === 'critical' ? (
                <ShieldAlert className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{a.message}</span>
            </div>
          ))}
        </div>
      )}

      {/* Account Summary Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Account Equity</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {fmtUsd(portfolio.equity)}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            {portfolio.totalReturnPct >= 0 ? '+' : ''}
            {portfolio.totalReturnPct}% vs start
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Free Cash</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {fmtUsd(portfolio.freeCash)}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            Margin locked {fmtUsd(portfolio.marginLocked)}
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Open P&amp;L</div>
          <div
            className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
              portfolio.unrealizedPnl >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
            }`}
          >
            {fmtSignedUsd(portfolio.unrealizedPnl)}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            Gross exp {portfolio.grossExposurePct}%
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Realized P&amp;L</div>
          <div
            className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
              portfolio.realizedPnl >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
            }`}
          >
            {fmtSignedUsd(portfolio.realizedPnl)}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            {portfolio.closedTradesCount} closed · {portfolio.winRatePct}% win
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Portfolio Heat</div>
          <div
            className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
              portfolio.openHeatPct > portfolio.account.max_portfolio_heat_pct
                ? 'text-red-700 dark:text-red-400'
                : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {portfolio.openHeatPct.toFixed(2)}%
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            {fmtUsd(portfolio.openHeatUsd)} risk / {portfolio.account.max_portfolio_heat_pct}% cap
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Current Drawdown</div>
          <div
            className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
              portfolio.circuitBreakerHalted
                ? 'text-red-700 dark:text-red-400'
                : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            -{portfolio.drawdownPct.toFixed(2)}%
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            {portfolio.circuitBreakerHalted ? 'HALTED' : `Halt at -${portfolio.account.max_drawdown_halt_pct}%`}
          </div>
        </div>
      </div>

      {/* Open Positions */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Open Paper Positions ({portfolio.openPositions.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Open a new paper position directly from any setup inside Daily Signals using the Paper Trade form.
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Long {fmtUsd(portfolio.exposureByDirection.long)} · Short {fmtUsd(portfolio.exposureByDirection.short)}
          </div>
        </div>

        {portfolio.openPositions.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No open paper positions yet. Go to <strong>Daily Signals</strong>, select a setup, and click <strong>Paper Trade This Setup</strong> to test execution, heat limits, and stop tracking.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                  <th className="px-4 py-2.5 font-medium">Asset</th>
                  <th className="px-4 py-2.5 font-medium">Side</th>
                  <th className="px-4 py-2.5 font-medium text-right">Qty</th>
                  <th className="px-4 py-2.5 font-medium text-right">Entry / Mark</th>
                  <th className="px-4 py-2.5 font-medium text-right">Stop / Target</th>
                  <th className="px-4 py-2.5 font-medium text-right">Risk %</th>
                  <th className="px-4 py-2.5 font-medium text-right">Open P&amp;L</th>
                  <th className="px-4 py-2.5 font-medium">Notes</th>
                  <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                {portfolio.openPositions.map((p) => {
                  const isEditing = editingId === p.id;
                  return (
                    <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{p.symbol}</div>
                        <div className="font-sans text-[11px] text-slate-500">
                          {p.venue === 'futures' ? `${p.leverage}× Perp` : p.asset_class}
                          {p.slippage_bps !== 0 ? ` · Slip ${p.slippage_bps > 0 ? '+' : ''}${p.slippage_bps}bp` : ''}
                        </div>
                      </td>
                      <td
                        className={`px-4 py-2.5 uppercase font-medium ${
                          p.direction === 'long' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {p.direction}
                      </td>
                      <td className="px-4 py-2.5 text-right">{p.quantity >= 10 ? p.quantity.toFixed(2) : p.quantity.toFixed(4)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <div>{fmtPrice(p.entry_price)}</div>
                        <div className="text-[11px] text-slate-500">Mark {fmtPrice(p.markPrice)}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {isEditing ? (
                          <div className="flex flex-col gap-1 items-end">
                            <input
                              type="number"
                              step="any"
                              value={editStop}
                              onChange={(e) => setEditStop(e.target.value)}
                              className="w-24 px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-right text-[11px]"
                            />
                            <input
                              type="number"
                              step="any"
                              value={editTp}
                              onChange={(e) => setEditTp(e.target.value)}
                              className="w-24 px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-right text-[11px]"
                            />
                          </div>
                        ) : (
                          <>
                            <div className="text-red-700 dark:text-red-400">{fmtPrice(p.stop_loss)}</div>
                            <div className="text-[11px] text-emerald-700 dark:text-emerald-400">{fmtPrice(p.take_profit)}</div>
                          </>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div>{p.riskToStopPctEquity.toFixed(2)}%</div>
                        <div className="text-[11px] text-slate-500">{fmtUsd(p.riskToStopUsd)}</div>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-medium ${
                          p.unrealizedPnl >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        <div>{fmtSignedUsd(p.unrealizedPnl)}</div>
                        <div className="text-[11px]">
                          {p.unrealizedPnlPct >= 0 ? '+' : ''}
                          {p.unrealizedPnlPct}%
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-sans text-slate-600 dark:text-slate-400 max-w-[180px]">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editNotes}
                            onChange={(e) => setEditNotes(e.target.value)}
                            placeholder="Journal note..."
                            className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-[11px]"
                          />
                        ) : (
                          <span className="truncate block">{p.notes || '—'}</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyId === p.id}
                              onClick={() => handleSaveEdit(p.id)}
                              className="p-1 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded"
                              aria-label="Save edit"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                              aria-label="Cancel edit"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 font-sans">
                            <button
                              type="button"
                              onClick={() => startEdit(p)}
                              className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                              aria-label={`Edit ${p.symbol}`}
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setClosingPos(p);
                                setClosePrice(String(p.markPrice));
                                setCloseReason(
                                  p.alertState === 'stop_hit'
                                    ? 'stop'
                                    : p.alertState === 'target_hit'
                                    ? 'target'
                                    : 'manual'
                                );
                              }}
                              className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              Close
                            </button>
                            <button
                              type="button"
                              disabled={busyId === p.id}
                              onClick={() => handleDelete(p.id)}
                              className="p-1 text-slate-400 hover:text-red-600"
                              aria-label={`Delete ${p.symbol}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Inline Close Position Bar */}
      {closingPos && (
        <div className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900/60 rounded-lg p-4 flex flex-wrap items-end gap-4 text-xs">
          <div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Close {closingPos.symbol} ({closingPos.direction.toUpperCase()})
            </div>
            <div className="text-slate-500">
              Entry {fmtPrice(closingPos.entry_price)} · Qty {closingPos.quantity}
            </div>
          </div>
          <label className="space-y-1">
            <span className="text-slate-600 dark:text-slate-400 block">Exit Fill Price</span>
            <input
              type="number"
              step="any"
              value={closePrice}
              onChange={(e) => setClosePrice(e.target.value)}
              className="w-28 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600 dark:text-slate-400 block">Reason</span>
            <select
              value={closeReason}
              onChange={(e) => setCloseReason(e.target.value)}
              className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="manual">Manual Exit</option>
              <option value="target">Take-Profit Hit</option>
              <option value="stop">Stop-Loss Hit</option>
              <option value="time">Time Stop</option>
            </select>
          </label>
          <label className="space-y-1 flex-1 min-w-[160px]">
            <span className="text-slate-600 dark:text-slate-400 block">Exit Lesson / Note</span>
            <input
              type="text"
              value={closeNotes}
              onChange={(e) => setCloseNotes(e.target.value)}
              placeholder="What worked or went wrong?"
              className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyId === closingPos.id}
              onClick={handleConfirmClose}
              className="px-3 py-1.5 rounded bg-blue-700 text-white hover:bg-blue-800 font-medium disabled:opacity-50"
            >
              Confirm Close
            </button>
            <button
              type="button"
              onClick={() => setClosingPos(null)}
              className="px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Closed Trade Journal */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Closed Trade Journal ({portfolio.closedPositions.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Includes estimated round-trip fees, short-borrow / perp funding carry, and fill slippage vs. planned signal entry.
          </p>
        </div>

        {portfolio.closedPositions.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            Closed trades will appear here with realized P&amp;L, fees, carry, and journal notes.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                  <th className="px-4 py-2.5 font-medium">Closed</th>
                  <th className="px-4 py-2.5 font-medium">Asset</th>
                  <th className="px-4 py-2.5 font-medium">Side</th>
                  <th className="px-4 py-2.5 font-medium text-right">Entry / Exit</th>
                  <th className="px-4 py-2.5 font-medium text-right">Fees + Carry</th>
                  <th className="px-4 py-2.5 font-medium">Reason</th>
                  <th className="px-4 py-2.5 font-medium text-right">Realized P&amp;L</th>
                  <th className="px-4 py-2.5 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                {portfolio.closedPositions.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 text-slate-500">{p.exit_date}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-slate-100">{p.symbol}</td>
                    <td
                      className={`px-4 py-2.5 uppercase font-medium ${
                        p.direction === 'long' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {p.direction}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {fmtPrice(p.entry_price)} → {p.exit_price != null ? fmtPrice(p.exit_price) : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-500">
                      ${(p.fees_paid + p.carry_paid).toFixed(2)}
                    </td>
                    <td className="px-4 py-2.5 font-sans capitalize text-slate-600 dark:text-slate-300">
                      {p.exit_reason ?? 'manual'}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-medium ${
                        (p.realized_pnl ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {fmtSignedUsd(p.realized_pnl ?? 0)}
                    </td>
                    <td className="px-4 py-2.5 font-sans text-slate-500 max-w-[200px] truncate">
                      {p.notes || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Risk Guardrails & Reset */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Account Risk Guardrails
            </h3>
            <p className="text-slate-500 dark:text-slate-400">
              Automatically blocks new paper entries that push open risk-to-stop past your cap or when drawdown breaches the halt limit.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1">
              <span className="text-slate-600 dark:text-slate-400 block">Max Open Heat %</span>
              <input
                type="number"
                min={1}
                max={30}
                step={0.5}
                value={maxHeatInput}
                onChange={(e) => setMaxHeatInput(e.target.value)}
                className="w-24 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 dark:text-slate-400 block">Drawdown Halt %</span>
              <input
                type="number"
                min={2}
                max={60}
                step={1}
                value={maxDdInput}
                onChange={(e) => setMaxDdInput(e.target.value)}
                className="w-24 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
              />
            </label>
            <button
              type="button"
              disabled={savingSettings}
              onClick={handleSaveSettings}
              className="px-3 py-1.5 rounded bg-blue-700 text-white hover:bg-blue-800 font-medium disabled:opacity-50"
            >
              {settingsSaved ? 'Saved' : 'Save Guardrails'}
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Reset Paper Account
            </h3>
            <p className="text-slate-500 dark:text-slate-400">
              Clears open and closed paper trades and starts a fresh simulated cash balance.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1">
              <span className="text-slate-600 dark:text-slate-400 block">Starting Balance ($)</span>
              <input
                type="number"
                min={100}
                step={1000}
                value={resetCashInput}
                onChange={(e) => setResetCashInput(e.target.value)}
                className="w-28 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
              />
            </label>
            {confirmReset ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={handleResetAccount}
                  className="px-3 py-1.5 rounded bg-red-700 text-white hover:bg-red-800 font-medium"
                >
                  Confirm Reset
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="px-3 py-1.5 rounded border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 font-medium"
              >
                Reset Account
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
