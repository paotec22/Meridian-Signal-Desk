import { getCostRate, getDailyCarryRate } from './backtest.ts';
import { loadConfig } from './config.ts';
import { ensurePaperAccount, getDb } from './db.ts';
import { fetchBinancePerpTelemetryMap, toPerpSymbol } from './ingestion.ts';
import type {
  AssetClass,
  CryptoTradingMode,
  MarginMode,
  PaperAccount,
  PaperAlert,
  PaperPositionRow,
  PaperPositionView,
  PortfolioSummary,
} from './types.ts';

export interface OpenPaperPositionInput {
  symbol: string;
  name?: string;
  asset_class: AssetClass;
  venue?: CryptoTradingMode;
  margin_mode?: MarginMode;
  leverage?: number;
  direction: 'long' | 'short';
  quantity: number;
  entry_price: number;
  planned_entry_price?: number | null;
  stop_loss: number;
  take_profit: number;
  signal_date?: string | null;
  signal_score?: number | null;
  notes?: string;
  entry_date?: string;
  bypassGuardrails?: boolean;
}

export interface UpdatePaperPositionInput {
  stop_loss?: number;
  take_profit?: number;
  notes?: string;
}

export interface PaperSettingsInput {
  starting_cash?: number;
  max_portfolio_heat_pct?: number;
  max_drawdown_halt_pct?: number;
}

function getLatestDbPrice(symbol: string): number | null {
  const db = getDb();
  const normalized = symbol.toUpperCase();
  const baseSymbol = normalized.endsWith('USDT-PERP')
    ? `${normalized.replace(/USDT-PERP$/, '')}-USD`
    : normalized;
  const row = db
    .prepare(
      `SELECT p.close
       FROM prices_daily p
       JOIN assets a ON a.id = p.asset_id
       WHERE UPPER(a.symbol) = ?
       ORDER BY p.date DESC LIMIT 1`
    )
    .get(baseSymbol) as { close: number } | undefined;
  return row && Number.isFinite(row.close) && row.close > 0 ? row.close : null;
}

function daysBetween(startIso: string, endIso: string): number {
  const s = Date.parse(startIso.slice(0, 10) + 'T00:00:00Z');
  const e = Date.parse(endIso.slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(s) || Number.isNaN(e)) return 0;
  return Math.max(0, Math.floor((e - s) / (24 * 60 * 60 * 1000)));
}

function computeLiquidationPrice(
  direction: 'long' | 'short',
  entryPrice: number,
  leverage: number,
  venue: CryptoTradingMode,
  mmr: number
): number | null {
  if (venue !== 'futures' || leverage <= 1) return null;
  return direction === 'long'
    ? entryPrice * (1 - 1 / leverage + mmr)
    : entryPrice * (1 + 1 / leverage - mmr);
}

/**
 * Pure portfolio risk computation used both by runtime API and unit tests.
 */
export function evaluatePositionMetrics(
  pos: PaperPositionRow,
  markPrice: number,
  equity: number,
  mmr: number,
  todayStr: string
): PaperPositionView {
  const lev = pos.venue === 'futures' ? Math.max(1, pos.leverage) : 1;
  const notionalValue = pos.quantity * pos.entry_price;
  const marginUsed = notionalValue / lev;
  const priceDiff =
    pos.direction === 'long' ? markPrice - pos.entry_price : pos.entry_price - markPrice;
  const unrealizedPnl = priceDiff * pos.quantity - pos.fees_paid - pos.carry_paid;
  const unrealizedPnlPct = marginUsed > 0 ? (unrealizedPnl / marginUsed) * 100 : 0;

  // Risk-to-stop in dollars (never negative if stop is trailed into profit)
  const rawRiskPerUnit =
    pos.direction === 'long'
      ? Math.max(0, pos.entry_price - pos.stop_loss)
      : Math.max(0, pos.stop_loss - pos.entry_price);
  const riskToStopUsd = rawRiskPerUnit * pos.quantity;
  const riskToStopPctEquity = equity > 0 ? (riskToStopUsd / equity) * 100 : 0;

  const liquidationPrice = computeLiquidationPrice(
    pos.direction,
    pos.entry_price,
    lev,
    pos.venue,
    mmr
  );

  const distanceToStopPct =
    markPrice > 0
      ? pos.direction === 'long'
        ? ((markPrice - pos.stop_loss) / markPrice) * 100
        : ((pos.stop_loss - markPrice) / markPrice) * 100
      : 0;
  const distanceToTargetPct =
    markPrice > 0
      ? pos.direction === 'long'
        ? ((pos.take_profit - markPrice) / markPrice) * 100
        : ((markPrice - pos.take_profit) / markPrice) * 100
      : 0;

  let alertState: PaperPositionView['alertState'] = 'ok';
  if (
    liquidationPrice != null &&
    ((pos.direction === 'long' && markPrice <= liquidationPrice) ||
      (pos.direction === 'short' && markPrice >= liquidationPrice))
  ) {
    alertState = 'liq_risk';
  } else if (
    (pos.direction === 'long' && markPrice <= pos.stop_loss) ||
    (pos.direction === 'short' && markPrice >= pos.stop_loss)
  ) {
    alertState = 'stop_hit';
  } else if (
    (pos.direction === 'long' && markPrice >= pos.take_profit) ||
    (pos.direction === 'short' && markPrice <= pos.take_profit)
  ) {
    alertState = 'target_hit';
  } else if (distanceToStopPct > 0 && distanceToStopPct <= 1.5) {
    alertState = 'near_stop';
  }

  // Note: todayStr is available for carry preview calculations if needed
  void todayStr;

  return {
    ...pos,
    markPrice: Number(markPrice.toFixed(4)),
    notionalValue: Number(notionalValue.toFixed(2)),
    marginUsed: Number(marginUsed.toFixed(2)),
    unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
    unrealizedPnlPct: Number(unrealizedPnlPct.toFixed(2)),
    riskToStopUsd: Number(riskToStopUsd.toFixed(2)),
    riskToStopPctEquity: Number(riskToStopPctEquity.toFixed(2)),
    liquidationPrice: liquidationPrice != null ? Number(liquidationPrice.toFixed(4)) : null,
    distanceToStopPct: Number(distanceToStopPct.toFixed(2)),
    distanceToTargetPct: Number(distanceToTargetPct.toFixed(2)),
    alertState,
  };
}

export async function getPortfolioSummary(useLivePerpPrices = true): Promise<PortfolioSummary> {
  const db = getDb();
  const cfg = loadConfig();
  const account = ensurePaperAccount(cfg.risk.default_account_equity);
  const mmr = cfg.crypto_futures?.maintenance_margin_rate ?? 0.005;
  const todayStr = new Date().toISOString().slice(0, 10);

  const openRows = db
    .prepare("SELECT * FROM paper_positions WHERE status = 'open' ORDER BY id DESC")
    .all() as unknown as PaperPositionRow[];
  const closedRows = db
    .prepare("SELECT * FROM paper_positions WHERE status = 'closed' ORDER BY exit_date DESC, id DESC LIMIT 100")
    .all() as unknown as PaperPositionRow[];

  const hasOpenCryptoPerp = openRows.some((r) => r.asset_class === 'crypto' && r.venue === 'futures');
  const perpMap = useLivePerpPrices && hasOpenCryptoPerp ? await fetchBinancePerpTelemetryMap() : null;

  const markPrices = new Map<number, number>();
  let marginLocked = 0;
  let grossExposure = 0;
  let grossUnrealizedForEquity = 0;
  let provisionalUnrealized = 0;
  const exposureByClass: Record<string, number> = {};
  const exposureByDirection = { long: 0, short: 0 };

  for (const pos of openRows) {
    const perpMark =
      pos.asset_class === 'crypto' && pos.venue === 'futures' && perpMap
        ? perpMap.get(toPerpSymbol(pos.symbol))?.markPrice
        : undefined;
    const mark = perpMark ?? getLatestDbPrice(pos.symbol) ?? pos.entry_price;
    markPrices.set(pos.id, mark);

    const lev = pos.venue === 'futures' ? Math.max(1, pos.leverage) : 1;
    const notional = pos.quantity * mark;
    const margin = (pos.quantity * pos.entry_price) / lev;
    const priceDiff = pos.direction === 'long' ? mark - pos.entry_price : pos.entry_price - mark;
    // entry fee is already deducted from account.cash on open, so exclude it from equity's unrealized term
    const grossUpnl = priceDiff * pos.quantity - pos.carry_paid;
    const netUpnl = grossUpnl - pos.fees_paid;

    marginLocked += margin;
    grossExposure += notional;
    grossUnrealizedForEquity += grossUpnl;
    provisionalUnrealized += netUpnl;
    exposureByClass[pos.asset_class] = (exposureByClass[pos.asset_class] ?? 0) + notional;
    exposureByDirection[pos.direction] += notional;
  }

  // Account cash holds unallocated cash; marginLocked is collateral tied up in open positions
  const equity = Math.max(0, account.cash + marginLocked + grossUnrealizedForEquity);
  const peakEquity = Math.max(account.peak_equity, equity);
  if (equity > account.peak_equity + 0.01) {
    db.prepare('UPDATE paper_account SET peak_equity = ?, updated_at = ? WHERE id = 1').run(
      Number(peakEquity.toFixed(2)),
      new Date().toISOString()
    );
    account.peak_equity = Number(peakEquity.toFixed(2));
  }

  const openPositions = openRows.map((pos) =>
    evaluatePositionMetrics(pos, markPrices.get(pos.id) ?? pos.entry_price, equity, mmr, todayStr)
  );

  const openHeatUsd = openPositions.reduce((s, p) => s + p.riskToStopUsd, 0);
  const openHeatPct = equity > 0 ? (openHeatUsd / equity) * 100 : 0;
  const drawdownPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
  const realizedPnl = closedRows.reduce((s, r) => s + (r.realized_pnl ?? 0), 0);
  const wins = closedRows.filter((r) => (r.realized_pnl ?? 0) > 0).length;
  const winRatePct = closedRows.length > 0 ? (wins / closedRows.length) * 100 : 0;
  const totalReturnPct =
    account.starting_cash > 0 ? ((equity - account.starting_cash) / account.starting_cash) * 100 : 0;

  const circuitBreakerHalted = drawdownPct >= account.max_drawdown_halt_pct;
  const circuitBreakerReason = circuitBreakerHalted
    ? `Account drawdown ${drawdownPct.toFixed(1)}% reached the ${account.max_drawdown_halt_pct.toFixed(1)}% halt limit. New entries are paused until risk is reduced or limit is adjusted.`
    : null;

  const alerts: PaperAlert[] = [];
  const nowIso = new Date().toISOString();
  if (circuitBreakerHalted) {
    alerts.push({
      id: 'cb-halt',
      severity: 'critical',
      message: circuitBreakerReason!,
      createdAt: nowIso,
    });
  }
  if (openHeatPct > account.max_portfolio_heat_pct) {
    alerts.push({
      id: 'heat-warn',
      severity: 'warning',
      message: `Open portfolio heat (${openHeatPct.toFixed(2)}%) exceeds your ${account.max_portfolio_heat_pct.toFixed(1)}% cap.`,
      createdAt: nowIso,
    });
  }
  for (const p of openPositions) {
    if (p.alertState === 'liq_risk') {
      alerts.push({
        id: `liq-${p.id}`,
        severity: 'critical',
        symbol: p.symbol,
        message: `${p.symbol} mark (${p.markPrice}) crossed estimated liquidation price (${p.liquidationPrice}).`,
        createdAt: nowIso,
      });
    } else if (p.alertState === 'stop_hit') {
      alerts.push({
        id: `stop-${p.id}`,
        severity: 'critical',
        symbol: p.symbol,
        message: `${p.symbol} ${p.direction.toUpperCase()} hit stop-loss (${p.stop_loss}). Current mark: ${p.markPrice}.`,
        createdAt: nowIso,
      });
    } else if (p.alertState === 'target_hit') {
      alerts.push({
        id: `tp-${p.id}`,
        severity: 'info',
        symbol: p.symbol,
        message: `${p.symbol} ${p.direction.toUpperCase()} reached take-profit (${p.take_profit}). Current mark: ${p.markPrice}.`,
        createdAt: nowIso,
      });
    } else if (p.alertState === 'near_stop') {
      alerts.push({
        id: `near-${p.id}`,
        severity: 'warning',
        symbol: p.symbol,
        message: `${p.symbol} is within ${p.distanceToStopPct.toFixed(1)}% of its stop-loss (${p.stop_loss}).`,
        createdAt: nowIso,
      });
    }
  }

  // Record daily equity snapshot
  db.prepare(`
    INSERT INTO paper_equity_snapshots (date, equity, cash, unrealized_pnl, open_heat_pct, drawdown_pct)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      equity = excluded.equity,
      cash = excluded.cash,
      unrealized_pnl = excluded.unrealized_pnl,
      open_heat_pct = excluded.open_heat_pct,
      drawdown_pct = excluded.drawdown_pct
  `).run(
    todayStr,
    Number(equity.toFixed(2)),
    Number(account.cash.toFixed(2)),
    Number(provisionalUnrealized.toFixed(2)),
    Number(openHeatPct.toFixed(2)),
    Number(drawdownPct.toFixed(2))
  );

  const equitySnapshots = db
    .prepare('SELECT * FROM paper_equity_snapshots ORDER BY date ASC LIMIT 180')
    .all() as unknown as PortfolioSummary['equitySnapshots'];

  return {
    account,
    equity: Number(equity.toFixed(2)),
    freeCash: Number(account.cash.toFixed(2)),
    marginLocked: Number(marginLocked.toFixed(2)),
    grossExposure: Number(grossExposure.toFixed(2)),
    grossExposurePct: equity > 0 ? Number(((grossExposure / equity) * 100).toFixed(1)) : 0,
    unrealizedPnl: Number(provisionalUnrealized.toFixed(2)),
    realizedPnl: Number(realizedPnl.toFixed(2)),
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    drawdownPct: Number(drawdownPct.toFixed(2)),
    openHeatUsd: Number(openHeatUsd.toFixed(2)),
    openHeatPct: Number(openHeatPct.toFixed(2)),
    circuitBreakerHalted,
    circuitBreakerReason,
    exposureByClass: Object.fromEntries(
      Object.entries(exposureByClass).map(([k, v]) => [k, Number(v.toFixed(2))])
    ),
    exposureByDirection: {
      long: Number(exposureByDirection.long.toFixed(2)),
      short: Number(exposureByDirection.short.toFixed(2)),
    },
    winRatePct: Number(winRatePct.toFixed(1)),
    closedTradesCount: closedRows.length,
    openPositions,
    closedPositions: closedRows,
    equitySnapshots,
    alerts,
  };
}

export async function openPaperPosition(input: OpenPaperPositionInput): Promise<{
  position: PaperPositionRow;
  portfolio: PortfolioSummary;
}> {
  const db = getDb();
  const cfg = loadConfig();
  const summary = await getPortfolioSummary(false);

  const symbol = String(input.symbol ?? '').trim().toUpperCase();
  if (!symbol) throw new Error('Symbol is required.');
  const quantity = Number(input.quantity);
  const entryPrice = Number(input.entry_price);
  const stopLoss = Number(input.stop_loss);
  const takeProfit = Number(input.take_profit);
  if (!(quantity > 0) || !Number.isFinite(quantity)) throw new Error('Quantity must be greater than zero.');
  if (!(entryPrice > 0) || !Number.isFinite(entryPrice)) throw new Error('Entry price must be greater than zero.');
  if (!(stopLoss > 0) || !(takeProfit > 0)) throw new Error('Stop-loss and take-profit must be positive.');

  if (input.direction === 'long' && stopLoss >= entryPrice) {
    throw new Error('For a Long trade, stop-loss must be below entry price.');
  }
  if (input.direction === 'short' && stopLoss <= entryPrice) {
    throw new Error('For a Short trade, stop-loss must be above entry price.');
  }

  const venue: CryptoTradingMode =
    input.asset_class === 'crypto' && input.venue === 'futures' ? 'futures' : 'spot';
  const marginMode: MarginMode = input.margin_mode === 'cross' ? 'cross' : 'isolated';
  const leverage =
    venue === 'futures'
      ? Math.max(1, Math.min(cfg.crypto_futures.max_leverage, Number(input.leverage ?? 1)))
      : 1;

  const notional = quantity * entryPrice;
  const requiredMargin = notional / leverage;
  const entryFee = notional * getCostRate(input.asset_class, cfg, venue);

  if (!input.bypassGuardrails) {
    if (summary.circuitBreakerHalted) {
      throw new Error(summary.circuitBreakerReason ?? 'Drawdown circuit breaker active. New trades halted.');
    }
    const addedRiskUsd = Math.abs(entryPrice - stopLoss) * quantity;
    const projectedHeatPct =
      summary.equity > 0 ? ((summary.openHeatUsd + addedRiskUsd) / summary.equity) * 100 : 100;
    if (projectedHeatPct > summary.account.max_portfolio_heat_pct + 0.05) {
      throw new Error(
        `Blocked by risk guardrail: projected portfolio heat (${projectedHeatPct.toFixed(2)}%) exceeds your ${summary.account.max_portfolio_heat_pct.toFixed(1)}% cap. Reduce size or raise the cap in Portfolio settings.`
      );
    }
  }

  if (requiredMargin + entryFee > summary.freeCash + 0.01) {
    throw new Error(
      `Insufficient free cash: need $${(requiredMargin + entryFee).toFixed(2)}, have $${summary.freeCash.toFixed(2)}.`
    );
  }

  const plannedEntry =
    input.planned_entry_price != null && input.planned_entry_price > 0
      ? Number(input.planned_entry_price)
      : null;
  const slippageBps =
    plannedEntry != null
      ? Number(
          (
            ((input.direction === 'long' ? entryPrice - plannedEntry : plannedEntry - entryPrice) /
              plannedEntry) *
            10000
          ).toFixed(1)
        )
      : 0;

  const entryDate = input.entry_date?.trim() || new Date().toISOString().slice(0, 10);
  const newCash = Number((summary.account.cash - requiredMargin - entryFee).toFixed(2));

  db.exec('BEGIN IMMEDIATE;');
  let insertedId = 0;
  try {
    db.prepare('UPDATE paper_account SET cash = ?, updated_at = ? WHERE id = 1').run(
      newCash,
      new Date().toISOString()
    );
    const info = db
      .prepare(
        `INSERT INTO paper_positions (
          symbol, name, asset_class, venue, margin_mode, leverage, direction,
          quantity, entry_date, entry_price, planned_entry_price, stop_loss, take_profit,
          fees_paid, carry_paid, status, slippage_bps, signal_date, signal_score, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?, ?)`
      )
      .run(
        symbol,
        (input.name ?? symbol).trim(),
        input.asset_class,
        venue,
        marginMode,
        leverage,
        input.direction,
        quantity,
        entryDate,
        entryPrice,
        plannedEntry,
        stopLoss,
        takeProfit,
        Number(entryFee.toFixed(2)),
        slippageBps,
        input.signal_date ?? null,
        input.signal_score ?? null,
        String(input.notes ?? '').trim()
      );
    insertedId = Number(info.lastInsertRowid);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const position = db
    .prepare('SELECT * FROM paper_positions WHERE id = ?')
    .get(insertedId) as unknown as PaperPositionRow;
  const portfolio = await getPortfolioSummary(false);
  return { position, portfolio };
}

export async function closePaperPosition(
  id: number,
  exitPrice?: number,
  exitReason = 'manual',
  notes?: string
): Promise<{ position: PaperPositionRow; portfolio: PortfolioSummary }> {
  const db = getDb();
  const cfg = loadConfig();
  const pos = db
    .prepare("SELECT * FROM paper_positions WHERE id = ? AND status = 'open'")
    .get(id) as unknown as PaperPositionRow | undefined;
  if (!pos) throw new Error('Open paper position not found.');

  const resolvedExitPrice =
    exitPrice != null && Number.isFinite(exitPrice) && exitPrice > 0
      ? Number(exitPrice)
      : getLatestDbPrice(pos.symbol) ?? pos.entry_price;
  const exitDate = new Date().toISOString().slice(0, 10);
  const heldDays = Math.max(1, daysBetween(pos.entry_date, exitDate));

  const lev = pos.venue === 'futures' ? Math.max(1, pos.leverage) : 1;
  const marginReturned = (pos.quantity * pos.entry_price) / lev;
  const exitNotional = pos.quantity * resolvedExitPrice;
  const exitFee = exitNotional * getCostRate(pos.asset_class, cfg, pos.venue);
  const carryFee =
    pos.quantity * pos.entry_price * getDailyCarryRate(pos.asset_class, pos.direction, cfg, pos.venue) * heldDays;

  const grossPnl =
    pos.direction === 'long'
      ? (resolvedExitPrice - pos.entry_price) * pos.quantity
      : (pos.entry_price - resolvedExitPrice) * pos.quantity;
  const totalFees = pos.fees_paid + exitFee;
  const totalCarry = pos.carry_paid + carryFee;
  const realizedPnl = grossPnl - totalFees - totalCarry;

  const account = ensurePaperAccount(cfg.risk.default_account_equity);
  const cashDelta = marginReturned + grossPnl - exitFee - carryFee;
  const nextCash = Math.max(0, Number((account.cash + cashDelta).toFixed(2)));
  const updatedNotes =
    notes != null ? (notes.trim() ? `${pos.notes ? `${pos.notes} | ` : ''}${notes.trim()}` : pos.notes) : pos.notes;

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare('UPDATE paper_account SET cash = ?, updated_at = ? WHERE id = 1').run(
      nextCash,
      new Date().toISOString()
    );
    db.prepare(
      `UPDATE paper_positions
       SET status = 'closed', exit_date = ?, exit_price = ?, exit_reason = ?,
           fees_paid = ?, carry_paid = ?, realized_pnl = ?, notes = ?
       WHERE id = ?`
    ).run(
      exitDate,
      Number(resolvedExitPrice.toFixed(4)),
      exitReason.slice(0, 32),
      Number(totalFees.toFixed(2)),
      Number(totalCarry.toFixed(2)),
      Number(realizedPnl.toFixed(2)),
      updatedNotes,
      id
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const closed = db.prepare('SELECT * FROM paper_positions WHERE id = ?').get(id) as unknown as PaperPositionRow;
  const portfolio = await getPortfolioSummary(false);
  return { position: closed, portfolio };
}

export async function updatePaperPosition(
  id: number,
  input: UpdatePaperPositionInput
): Promise<PortfolioSummary> {
  const db = getDb();
  const pos = db.prepare('SELECT * FROM paper_positions WHERE id = ?').get(id) as unknown as
    | PaperPositionRow
    | undefined;
  if (!pos) throw new Error('Paper position not found.');

  const nextStop = input.stop_loss != null ? Number(input.stop_loss) : pos.stop_loss;
  const nextTp = input.take_profit != null ? Number(input.take_profit) : pos.take_profit;
  const nextNotes = input.notes != null ? String(input.notes).trim() : pos.notes;
  if (!(nextStop > 0) || !(nextTp > 0)) throw new Error('Stop-loss and take-profit must be positive.');

  db.prepare('UPDATE paper_positions SET stop_loss = ?, take_profit = ?, notes = ? WHERE id = ?').run(
    nextStop,
    nextTp,
    nextNotes,
    id
  );
  return getPortfolioSummary(false);
}

export async function deletePaperPosition(id: number): Promise<PortfolioSummary> {
  const db = getDb();
  const cfg = loadConfig();
  const pos = db.prepare('SELECT * FROM paper_positions WHERE id = ?').get(id) as unknown as
    | PaperPositionRow
    | undefined;
  if (!pos) throw new Error('Paper position not found.');

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (pos.status === 'open') {
      const lev = pos.venue === 'futures' ? Math.max(1, pos.leverage) : 1;
      const refund = (pos.quantity * pos.entry_price) / lev + pos.fees_paid;
      const account = ensurePaperAccount(cfg.risk.default_account_equity);
      db.prepare('UPDATE paper_account SET cash = ?, updated_at = ? WHERE id = 1').run(
        Number((account.cash + refund).toFixed(2)),
        new Date().toISOString()
      );
    }
    db.prepare('DELETE FROM paper_positions WHERE id = ?').run(id);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
  return getPortfolioSummary(false);
}

export async function updatePaperSettings(input: PaperSettingsInput): Promise<PortfolioSummary> {
  const db = getDb();
  const cfg = loadConfig();
  const account = ensurePaperAccount(cfg.risk.default_account_equity);

  const nextHeat =
    input.max_portfolio_heat_pct != null
      ? Math.max(1, Math.min(30, Number(input.max_portfolio_heat_pct)))
      : account.max_portfolio_heat_pct;
  const nextDd =
    input.max_drawdown_halt_pct != null
      ? Math.max(2, Math.min(60, Number(input.max_drawdown_halt_pct)))
      : account.max_drawdown_halt_pct;

  db.prepare(
    'UPDATE paper_account SET max_portfolio_heat_pct = ?, max_drawdown_halt_pct = ?, updated_at = ? WHERE id = 1'
  ).run(nextHeat, nextDd, new Date().toISOString());

  return getPortfolioSummary(false);
}

export async function resetPaperAccount(startingCash?: number): Promise<PortfolioSummary> {
  const db = getDb();
  const cfg = loadConfig();
  const cash = Math.max(100, Number(startingCash ?? cfg.risk.default_account_equity));
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare('DELETE FROM paper_positions').run();
    db.prepare('DELETE FROM paper_equity_snapshots').run();
    db.prepare(
      `INSERT INTO paper_account (id, starting_cash, cash, max_portfolio_heat_pct, max_drawdown_halt_pct, peak_equity, updated_at)
       VALUES (1, ?, ?, 6.0, 15.0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         starting_cash = excluded.starting_cash,
         cash = excluded.cash,
         peak_equity = excluded.peak_equity,
         updated_at = excluded.updated_at`
    ).run(cash, cash, cash, now);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
  return getPortfolioSummary(false);
}

export async function evaluateOpenPaperAlerts(): Promise<PaperAlert[]> {
  const summary = await getPortfolioSummary(true);
  return summary.alerts.filter((a) => a.severity === 'critical' || a.severity === 'warning');
}
