import { FlaskConical, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { OutcomeStats, SelectedTradeSpec, SignalAuditRow, SignalOutcomeRow } from '../types';

interface Props {
  backtestBasket: SelectedTradeSpec[];
  onToggleBacktestTrade: (trade: SelectedTradeSpec) => void;
  onOpenBacktest: () => void;
}

export function TrackRecordView({ backtestBasket, onToggleBacktestTrade, onOpenBacktest }: Props) {
  const [outcomes, setOutcomes] = useState<SignalOutcomeRow[]>([]);
  const [stats, setStats] = useState<OutcomeStats | null>(null);
  const [auditEntries, setAuditEntries] = useState<SignalAuditRow[]>([]);
  const [viewMode, setViewMode] = useState<'outcomes' | 'audit'>('outcomes');
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'closed' | 'open'>('all');

  useEffect(() => {
    Promise.all([
      fetch('/api/outcomes').then((r) => r.json()),
      fetch('/api/audit/signals?limit=150').then((r) => r.json()),
    ])
      .then(([oData, aData]) => {
        setOutcomes(oData.outcomes ?? []);
        setStats(oData.stats ?? null);
        setAuditEntries(aData.entries ?? []);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" /> Evaluating historical signals against subsequent bars...
      </div>
    );
  }

  const visible = outcomes.filter((o) => (statusFilter === 'all' ? true : o.status === statusFilter));

  return (
    <div className="space-y-6">
      {stats && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Tracked Signals</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {stats.totalSignals} <span className="text-xs font-normal text-slate-500">({stats.openCount} open)</span>
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Closed Hit Rate</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {stats.winRatePct}%
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Avg Net Return</div>
            <div
              className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
                stats.avgReturnPct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
              }`}
            >
              {stats.avgReturnPct >= 0 ? '+' : ''}
              {stats.avgReturnPct}%
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Avg R-Multiple</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {stats.avgRMultiple >= 0 ? '+' : ''}
              {stats.avgRMultiple}R
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Profit Factor</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {stats.profitFactor.toFixed(2)}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Avg Hold Days</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {stats.avgHoldingDays}d
            </div>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {viewMode === 'outcomes'
                ? 'Signal Outcome Ledger (Net of Fees, Carry & Gap Stops)'
                : 'Immutable Signal Audit Log (Append-Only Snapshots)'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {viewMode === 'outcomes'
                ? 'Historical rows stay frozen on rule edits, evaluated with point-in-time regimes, gap-aware stop fills, fees, and borrow/funding carry.'
                : 'Append-only snapshot recorded per (timeframe, bar date, rule hash) so you can audit exact recommendations generated at the time.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
              <button
                type="button"
                onClick={() => setViewMode('outcomes')}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                  viewMode === 'outcomes'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Outcomes
              </button>
              <button
                type="button"
                onClick={() => setViewMode('audit')}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                  viewMode === 'audit'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Audit Log ({auditEntries.length})
              </button>
            </div>
            {viewMode === 'outcomes' && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                {(['all', 'closed', 'open'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1 text-xs font-medium rounded capitalize transition-colors ${
                      statusFilter === st
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            )}
            {backtestBasket.length > 0 && (
              <button
                type="button"
                onClick={onOpenBacktest}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                Backtest {backtestBasket.length} Selected
              </button>
            )}
          </div>
        </div>

        {viewMode === 'audit' ? (
          <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                  <th className="px-4 py-2.5 font-medium">Recorded</th>
                  <th className="px-4 py-2.5 font-medium">TF / Bar</th>
                  <th className="px-4 py-2.5 font-medium">Rule Hash</th>
                  <th className="px-4 py-2.5 font-medium">Symbol</th>
                  <th className="px-4 py-2.5 font-medium">Side</th>
                  <th className="px-4 py-2.5 font-medium text-right">Score</th>
                  <th className="px-4 py-2.5 font-medium">Selection</th>
                  <th className="px-4 py-2.5 font-medium">Reason / Skip Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                {auditEntries.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center font-sans text-slate-500">
                      No immutable audit snapshots recorded yet. Refresh Daily Signals to record the first snapshot.
                    </td>
                  </tr>
                ) : (
                  auditEntries.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2 text-slate-500">{row.recorded_at.slice(0, 16).replace('T', ' ')}</td>
                      <td className="px-4 py-2">
                        {row.timeframe.toUpperCase()} · {row.as_of_date}
                      </td>
                      <td className="px-4 py-2 text-slate-500">{row.rule_hash}</td>
                      <td className="px-4 py-2 font-semibold text-slate-900 dark:text-slate-100">{row.symbol}</td>
                      <td
                        className={`px-4 py-2 uppercase font-medium ${
                          row.direction === 'long'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : row.direction === 'short'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {row.direction}
                      </td>
                      <td className="px-4 py-2 text-right">{row.score}</td>
                      <td className={`px-4 py-2 font-sans ${row.selected ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}`}>
                        {row.selected ? 'Selected' : 'Skipped'}
                      </td>
                      <td className="px-4 py-2 font-sans text-slate-500">{row.skip_reason ?? 'Passed all filters'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                <th className="pl-4 pr-2 py-2.5 font-medium w-8">Test</th>
                <th className="px-4 py-2.5 font-medium">Signal Date</th>
                <th className="px-4 py-2.5 font-medium">Asset</th>
                <th className="px-4 py-2.5 font-medium">Side</th>
                <th className="px-4 py-2.5 font-medium text-right">Score</th>
                <th className="px-4 py-2.5 font-medium text-right">Entry (T+1)</th>
                <th className="px-4 py-2.5 font-medium text-right">Stop / Target</th>
                <th className="px-4 py-2.5 font-medium">Exit / Status</th>
                <th className="px-4 py-2.5 font-medium text-right">Days</th>
                <th className="px-4 py-2.5 font-medium text-right">Return</th>
                <th className="px-4 py-2.5 font-medium text-right">R-Mult</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
              {visible.map((o) => {
                const tradeId = `${o.symbol}:${o.direction}:${o.signal_date}`;
                const isStaged = backtestBasket.some(
                  (t) => t.id === tradeId || (t.symbol === o.symbol && t.entryDate === o.signal_date)
                );
                const dir: 'long' | 'short' = o.direction === 'short' ? 'short' : 'long';
                return (
                <tr key={o.signal_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <td className="pl-4 pr-2 py-2.5">
                    <input
                      type="checkbox"
                      aria-label={`Select ${o.symbol} (${o.signal_date}) for backtest`}
                      checked={isStaged}
                      onChange={() =>
                        onToggleBacktestTrade({
                          id: tradeId,
                          symbol: o.symbol,
                          name: o.name,
                          asset_class: o.asset_class,
                          direction: dir,
                          entryDate: o.signal_date,
                          sourceView: 'Track Record',
                        })
                      }
                      className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-blue-700 focus:ring-blue-600 cursor-pointer"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{o.signal_date}</td>
                  <td className="px-4 py-2.5">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{o.symbol}</span>{' '}
                    <span className="font-sans text-slate-400">· {o.asset_class}</span>
                  </td>
                  <td
                    className={`px-4 py-2.5 uppercase font-medium ${
                      o.direction === 'long' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {o.direction}
                  </td>
                  <td className="px-4 py-2.5 text-right">{o.score}</td>
                  <td className="px-4 py-2.5 text-right">{o.entry_price}</td>
                  <td className="px-4 py-2.5 text-right text-slate-500">
                    {o.stop_loss} / {o.take_profit}
                  </td>
                  <td className="px-4 py-2.5 font-sans capitalize">
                    {o.status === 'open' ? (
                      <span className="text-blue-700 dark:text-blue-400 font-medium">Open (Live)</span>
                    ) : (
                      <span
                        className={
                          o.exit_reason === 'target'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : o.exit_reason === 'stop'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-600 dark:text-slate-300'
                        }
                      >
                        {o.exit_reason} @ {o.exit_price}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right">{o.holding_days}</td>
                  <td
                    className={`px-4 py-2.5 text-right font-medium ${
                      o.return_pct > 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : o.return_pct < 0
                        ? 'text-red-700 dark:text-red-400'
                        : 'text-slate-500'
                    }`}
                  >
                    {o.return_pct > 0 ? '+' : ''}
                    {o.return_pct}%
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {o.r_multiple > 0 ? '+' : ''}
                    {o.r_multiple}R
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        )}
      </div>
    </div>
  );
}
