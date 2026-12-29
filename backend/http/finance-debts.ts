import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import {
  FinanceError, amountCents, audit, currency, date, financialDebtInitialBalanceCents, frequencies, nowString,
  positiveId, requestKey, scope, text,
} from "@/backend/http/finance-common";


type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Currency = "MXN" | "USD";
type Row = Record<string, unknown>;
type Action = Record<string, unknown>;
type DebtInstallment = { due_on: string; amount_cents: number; principal_cents: number; interest_cents: number };
type DebtProjection = { available: boolean; reasons: string[]; installment_count: number | null; installments: DebtInstallment[]; truncated: boolean; remaining_balance_cents?: number };

const debtKinds = new Set(["loan", "credit", "financed_purchase", "informal", "interest_free", "interest_bearing", "other"]);
const debtInterestMethods = new Set(["simple_actual_365", "simple_actual_360", "manual"]);
const maxProjectedDebtInstallments = 520;

function validDateOnly(value: unknown): string | null {
  const result = value instanceof Date ? value.toISOString().slice(0, 10)
    : typeof value === "string" ? value.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) return null;
  const parsed = new Date(`${result}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === result ? result : null;
}

function dateDaysBetween(start: string, end: string): number {
  return (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000;
}

function simpleInterestNumerator(balance: number, rateBps: number, days: number): bigint {
  return BigInt(balance) * BigInt(rateBps) * BigInt(days);
}

function roundedInterestCents(numerator: bigint, denominator: number): number {
  const divisor = BigInt(10_000 * denominator);
  const result = (numerator + divisor / BigInt(2)) / divisor;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("interest overflow");
  return Number(result);
}



function nextDebtProjectionDate(current: string, frequency: string, intervalDays: number | null, intervalWeeks: number | null, secondMonthlyDay: number | null, firstMonthlyDay: number): string {
  const currentDate = new Date(`${current}T00:00:00.000Z`);
  if (frequency === "daily" || frequency === "weekly" || frequency === "every_15_days" || frequency === "every_n_weeks" || frequency === "custom") {
    const dayCount = frequency === "every_15_days" ? 15 : frequency === "weekly" ? 7 : frequency === "every_n_weeks" ? Number(intervalWeeks) * 7 : frequency === "custom" ? Number(intervalDays) : 1;
    currentDate.setUTCDate(currentDate.getUTCDate() + dayCount);
    return currentDate.toISOString().slice(0, 10);
  }
  const monthInterval = frequency === "monthly" ? 1
    : frequency === "bimonthly" ? 2
      : frequency === "quarterly" ? 3
        : frequency === "annual" ? 12 : null;
  if (monthInterval !== null) {
    const month = currentDate.getUTCMonth() + monthInterval;
    const targetYear = currentDate.getUTCFullYear() + Math.floor(month / 12), targetMonth = month % 12;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const day = Math.min(firstMonthlyDay, lastDay);
    return `${targetYear}-${String(targetMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  for (let monthOffset = 0; monthOffset <= 1; monthOffset += 1) {
    const year = currentDate.getUTCFullYear(), month = currentDate.getUTCMonth() + monthOffset;
    const targetYear = year + Math.floor(month / 12), targetMonth = month % 12;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const candidates = [...new Set([Math.min(firstMonthlyDay, lastDay), Math.min(secondMonthlyDay!, lastDay)])].sort((left, right) => left - right);
    for (const day of candidates) {
      const candidate = `${targetYear}-${String(targetMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (candidate > current) return candidate;
    }
  }
  throw new FinanceError("No se pudo calcular el siguiente vencimiento mensual.", 500);
}

function advanceDebtProjectionDate(debt: Row, start: string, count: number): string {
  let current = start;
  const firstMonthlyDay = Number(start.slice(8, 10));
  const intervalDays = debt.custom_interval_days === null || debt.custom_interval_days === undefined ? null : Number(debt.custom_interval_days);
  const intervalWeeks = debt.interval_weeks === null || debt.interval_weeks === undefined ? null : Number(debt.interval_weeks);
  const secondMonthlyDay = debt.second_monthly_day === null || debt.second_monthly_day === undefined ? null : Number(debt.second_monthly_day);
  for (let index = 0; index < count; index += 1) current = nextDebtProjectionDate(current, String(debt.frequency), intervalDays, intervalWeeks, secondMonthlyDay, firstMonthlyDay);
  return current;
}

function debtProjection(debt: Row, paymentHistory: Row[] = [], advancedInstallments = 0): DebtProjection {
  const reasons: string[] = [];
  if (debt.status !== "active") reasons.push("La deuda no está activa.");
  const interestType = String(debt.interest_type ?? "none");
  const method = debt.interest_method === null || debt.interest_method === undefined ? null : String(debt.interest_method);
  if (interestType === "rate" && !method) reasons.push("Falta configurar el método de tasa anual; no se infiere del historial.");
  if (interestType === "rate" && method === "manual") reasons.push("El método manual requiere calcular intereses fuera de esta proyección.");
  if (interestType === "rate" && method !== null && method !== "manual" && method !== "simple_actual_365" && method !== "simple_actual_360") reasons.push("El método de tasa anual no es válido.");
  if (interestType !== "none" && interestType !== "fixed" && interestType !== "rate") reasons.push("El tipo de interés no es válido.");
  if (debt.frequency !== "daily" && debt.frequency !== "weekly" && debt.frequency !== "every_n_weeks" && debt.frequency !== "every_15_days" && debt.frequency !== "custom" && debt.frequency !== "twice_monthly"
    && debt.frequency !== "monthly" && debt.frequency !== "bimonthly" && debt.frequency !== "quarterly" && debt.frequency !== "annual") reasons.push("La frecuencia no tiene una proyección habilitada.");
  const targetPayment = Number(debt.target_payment_cents);
  if (!Number.isSafeInteger(targetPayment) || targetPayment <= 0) reasons.push("Falta una cuota objetivo positiva.");
  const nextDueOn = validDateOnly(debt.next_due_on) ?? "";
  if (!nextDueOn) reasons.push(debt.next_due_on === null || debt.next_due_on === undefined || debt.next_due_on === "" ? "Falta configurar el próximo vencimiento." : "El próximo vencimiento no es una fecha válida.");
  let firstProjectedDueOn = nextDueOn;
  try { if (nextDueOn && advancedInstallments > 0) firstProjectedDueOn = advanceDebtProjectionDate(debt, nextDueOn, advancedInstallments); }
  catch { reasons.push("No se pudieron calcular las fechas posteriores a las cuotas adelantadas."); }
  const secondMonthlyDay = debt.second_monthly_day === null || debt.second_monthly_day === undefined ? null : Number(debt.second_monthly_day);
  const intervalWeeks = debt.interval_weeks === null || debt.interval_weeks === undefined ? null : Number(debt.interval_weeks);
  if (debt.frequency === "every_n_weeks" && (intervalWeeks === null || !Number.isSafeInteger(intervalWeeks) || intervalWeeks < 1 || intervalWeeks > 520)) reasons.push("Falta configurar cada cuántas semanas vence; no se infiere de los pagos históricos.");
  const intervalDays = debt.custom_interval_days === null || debt.custom_interval_days === undefined ? null : Number(debt.custom_interval_days);
  if (debt.frequency === "custom" && (intervalDays === null || !Number.isSafeInteger(intervalDays) || intervalDays < 1 || intervalDays > 3650)) reasons.push("Falta configurar cuántos días hay entre vencimientos; no se infiere de los pagos históricos.");
  if (debt.frequency === "twice_monthly" && (secondMonthlyDay === null || !Number.isSafeInteger(secondMonthlyDay) || secondMonthlyDay < 1 || secondMonthlyDay > 31)) reasons.push("Falta configurar la segunda fecha del mes.");
  else if (debt.frequency === "twice_monthly" && nextDueOn && Number(nextDueOn.slice(8, 10)) === secondMonthlyDay!) reasons.push("Los dos días mensuales deben ser distintos.");
  const balance = Number(debt.current_balance_cents);
  if (!Number.isSafeInteger(balance) || balance <= 0) reasons.push("No hay saldo pendiente para proyectar.");
  const rateBps = Number(debt.interest_rate_bps);
  const fixedInterest = Number(debt.interest_fixed_cents);
  const accrualStart = validDateOnly(debt.interest_accrual_start_on);
  if (interestType === "rate" && method !== "manual") {
    if (method && (debt.interest_rate_bps === null || debt.interest_rate_bps === undefined || !Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 100_000)) reasons.push("La tasa anual guardada no es válida para proyectar.");
    if (method && !accrualStart) reasons.push("Falta una fecha válida de inicio de devengo.");
    if (accrualStart && nextDueOn && accrualStart > nextDueOn) reasons.push("El inicio de devengo es posterior al próximo vencimiento.");
    const startedOn = validDateOnly(debt.started_on);
    if (accrualStart && startedOn && accrualStart < startedOn) reasons.push("El inicio de devengo es anterior al registro de la deuda; no se conoce el saldo histórico para reconstruirlo.");
    if (nextDueOn) {
      for (const payment of paymentHistory) {
        const paidAt = validDateOnly(payment.paid_at);
        if (!paidAt) { reasons.push("Hay un abono con fecha inválida; no se puede reconstruir el devengo."); break; }
        if (paidAt > nextDueOn) { reasons.push("Hay abonos posteriores al próximo vencimiento; revisa la fecha antes de proyectar intereses."); break; }
        if (paidAt === nextDueOn) { reasons.push("Hay un abono en el próximo vencimiento; no se puede saber si corresponde a esa cuota o a otro abono flexible."); break; }
        if (Number(payment.interest_cents) > 0) { reasons.push("Hay intereses históricos pagados antes del próximo vencimiento; no se puede reconstruir con certeza el interés pendiente."); break; }
      }
    }
  }
  if (interestType === "fixed" && (debt.interest_fixed_cents === null || debt.interest_fixed_cents === undefined || !Number.isSafeInteger(fixedInterest) || fixedInterest < 0 || fixedInterest > 2_000_000_000)) reasons.push("El importe fijo de interés por periodo no es válido.");
  if (interestType === "fixed" && Number.isSafeInteger(targetPayment) && targetPayment > 0 && fixedInterest >= targetPayment) reasons.push("El interés por periodo es igual o mayor que la cuota; no amortiza capital.");
  if (interestType === "fixed" && nextDueOn) {
    for (const payment of paymentHistory) {
      const paidAt = validDateOnly(payment.paid_at);
      if (!paidAt) { reasons.push("Hay un abono con fecha inválida; no se puede determinar el próximo periodo fijo."); break; }
      if (paidAt > nextDueOn) { reasons.push("Hay abonos posteriores al próximo vencimiento; revisa la fecha antes de proyectar el interés fijo."); break; }
      if (paidAt === nextDueOn) { reasons.push("Hay un abono en el próximo vencimiento; no se puede saber si corresponde a esa cuota o a otro abono flexible."); break; }
      if (Number(payment.interest_cents) > 0) { reasons.push("Hay intereses históricos pagados sin asignación por periodo; no se puede determinar si el interés fijo del próximo vencimiento ya fue cubierto."); break; }
    }
  }
  if (reasons.length) return { available: false, reasons, installment_count: 0, installments: [], truncated: false };

  const firstMonthlyDay = Number(nextDueOn.slice(8, 10));
  const installments: Array<{ due_on: string; amount_cents: number; principal_cents: number; interest_cents: number }> = [];
  if (interestType === "none") {
    const count = Math.ceil(balance / targetPayment);
    const visibleCount = Math.min(count, maxProjectedDebtInstallments);
    for (let index = 0; index < visibleCount; index += 1) {
      const dueOn = index === 0 ? firstProjectedDueOn : nextDebtProjectionDate(installments[index - 1]!.due_on, debt.frequency as string, intervalDays, intervalWeeks, secondMonthlyDay, firstMonthlyDay);
      const amount = Math.min(targetPayment, balance - index * targetPayment);
      installments.push({ due_on: dueOn, amount_cents: amount, principal_cents: amount, interest_cents: 0 });
    }
    return { available: true, reasons: [], installment_count: count, installments, truncated: count > visibleCount, remaining_balance_cents: Math.max(balance - installments.reduce((sum, item) => sum + item.principal_cents, 0), 0) };
  }

  const history = paymentHistory.map(payment => ({
    paid_at: validDateOnly(payment.paid_at)!,
    principal: Number(payment.principal_cents),
    interest: Number(payment.interest_cents),
  })).sort((left, right) => left.paid_at.localeCompare(right.paid_at));
  let principal = balance;
  let previousDue = nextDueOn;
  let pendingPayments = history.filter(payment => payment.paid_at >= (accrualStart ?? nextDueOn));
  let count: number | null = null;
  try {
    if (interestType === "rate") {
      const initialBalance = Number(debt.initial_balance_cents);
      if (!Number.isSafeInteger(initialBalance) || initialBalance <= 0) throw new RangeError("balance");
      principal = initialBalance;
      for (const payment of history.filter(item => item.paid_at < (accrualStart ?? nextDueOn))) principal -= payment.principal;
      if (!Number.isSafeInteger(principal) || principal <= 0) throw new RangeError("history");
      previousDue = accrualStart ?? nextDueOn;
    }
    for (let index = 0; index < maxProjectedDebtInstallments; index += 1) {
      const dueOn = index === 0 ? firstProjectedDueOn : nextDebtProjectionDate(installments[index - 1]!.due_on, debt.frequency as string, intervalDays, intervalWeeks, secondMonthlyDay, firstMonthlyDay);
      let interest = interestType === "fixed" ? fixedInterest : 0;
      if (interestType === "rate") {
        let cursor = previousDue;
        const duePayments = pendingPayments.filter(payment => payment.paid_at <= dueOn);
        let interestNumerator = BigInt(0);
        const denominator = method === "simple_actual_360" ? 360 : 365;
        for (const payment of duePayments) {
          if (payment.paid_at < cursor || !Number.isSafeInteger(payment.principal) || payment.principal < 0 || payment.principal > principal) throw new RangeError("history");
          interestNumerator += simpleInterestNumerator(principal, rateBps, dateDaysBetween(cursor, payment.paid_at));
          principal -= payment.principal;
          cursor = payment.paid_at;
        }
        interestNumerator += simpleInterestNumerator(principal, rateBps, dateDaysBetween(cursor, dueOn));
        interest = roundedInterestCents(interestNumerator, denominator);
        pendingPayments = pendingPayments.filter(payment => payment.paid_at > dueOn);
      }
      if (!Number.isSafeInteger(interest) || interest < 0 || interest >= targetPayment) return { available: false, reasons: ["El interés de un periodo es igual o mayor que la cuota; no amortiza capital."], installment_count: 0, installments: [], truncated: false };
      const amount = Math.min(targetPayment, principal + interest);
      const principalPaid = amount - interest;
      if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(principalPaid) || principalPaid <= 0) throw new RangeError("overflow");
      installments.push({ due_on: dueOn, amount_cents: amount, principal_cents: principalPaid, interest_cents: interest });
      principal -= principalPaid;
      previousDue = dueOn;
      if (principal === 0) { count = installments.length; break; }
      if (!Number.isSafeInteger(principal) || principal < 0) throw new RangeError("overflow");
    }
  } catch {
    return { available: false, reasons: ["Los datos o importes exceden el rango seguro; no se puede estimar la proyección."], installment_count: 0, installments: [], truncated: false };
  }
  const truncated = count === null;
  return { available: true, reasons: [], installment_count: count, installments, truncated, remaining_balance_cents: principal };
}




export async function readFinancialDebts(database: Database, selected: Scope) {
  const debtRows = await database.prepare(`SELECT d.id,d.name,d.creditor,d.scope,d.kind,d.currency,d.principal_cents,d.initial_balance_cents,
      d.interest_type,d.interest_rate_bps,d.interest_fixed_cents,d.interest_method,d.interest_accrual_start_on,d.target_payment_cents,d.frequency,d.custom_interval_days,d.interval_weeks,d.second_monthly_day,d.started_on,d.next_due_on,d.status,d.notes,d.revision,
      COALESCE(SUM(p.principal_cents),0)::integer AS principal_paid_cents,
      COALESCE(SUM(p.interest_cents),0)::integer AS interest_paid_cents,
      COALESCE(SUM(p.fee_cents),0)::integer AS fee_paid_cents,
      GREATEST(d.initial_balance_cents-COALESCE(SUM(p.principal_cents),0),0)::integer AS current_balance_cents
    FROM financial_debts d LEFT JOIN financial_debt_payments p ON p.debt_id=d.id
    WHERE d.scope=? GROUP BY d.id ORDER BY d.status,d.next_due_on NULLS LAST,d.id DESC`).bind(selected).all();
  const debtPaymentRows = await database.prepare(`SELECT p.id,p.debt_id,p.principal_cents,p.interest_cents,p.fee_cents,p.application_mode,p.installments_advanced,p.paid_at
    FROM financial_debt_payments p JOIN financial_debts d ON d.id=p.debt_id
    WHERE d.scope=? ORDER BY p.debt_id,p.paid_at,p.id`).bind(selected).all();
  const debtPaymentsByDebt = new Map<number, Row[]>();
  for (const payment of debtPaymentRows.results) {
    const id = Number(payment.debt_id), items = debtPaymentsByDebt.get(id) ?? [];
    items.push(payment);
    debtPaymentsByDebt.set(id, items);
  }
  const debtScheduleHistory = await database.prepare(`SELECT h.id,h.debt_id,h.previous_next_due_on,h.new_next_due_on,h.change_type,h.reason,h.actor_name,h.changed_by_user_id,h.changed_at
    FROM financial_debt_schedule_changes h
    JOIN financial_debts d ON d.id=h.debt_id WHERE d.scope=? ORDER BY h.id`).bind(selected).all();
  const debtScheduleHistoryByDebt = new Map<number, Row[]>();
  for (const change of debtScheduleHistory.results) {
    const debtId = Number(change.debt_id), history = debtScheduleHistoryByDebt.get(debtId) ?? [];
    history.push(change);
    debtScheduleHistoryByDebt.set(debtId, history);
  }
  return debtRows.results.map(row => {
    const payments = debtPaymentsByDebt.get(Number(row.id)) ?? [];
    const advancedInstallments = payments.reduce((total, payment) => total + Number(payment.installments_advanced ?? 0), 0);
    return {
      ...row,
      schedule_history: debtScheduleHistoryByDebt.get(Number(row.id)) ?? [],
      payment_history: payments.map(payment => ({ id: Number(payment.id), application_mode: String(payment.application_mode ?? "principal_reduction"), installments_advanced: Number(payment.installments_advanced ?? 0), principal_cents: Number(payment.principal_cents), interest_cents: Number(payment.interest_cents), fee_cents: Number(payment.fee_cents), paid_at: payment.paid_at })),
      projection: debtProjection(row, payments, advancedInstallments),
    };
  });
}

export async function createDebt(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), name = text(action.name, "Nombre de deuda", 160, true);
  const creditor = text(action.creditor ?? "", "Acreedor", 160);
  const kind = text(action.kind, "Tipo de deuda", 30, true), code = currency(action.currency);
  if (!debtKinds.has(kind)) throw new FinanceError("Tipo de deuda no válido.");
  const principal = amountCents(action.principal, "Importe original");
  const initial = financialDebtInitialBalanceCents(action.initialBalance, action.principal);
  if (initial > principal) throw new FinanceError("El saldo inicial no puede superar el importe original.");
  const interestType = text(action.interestType ?? "unknown", "Tipo de interés", 16, true);
  if (!["unknown", "none", "fixed", "rate"].includes(interestType)) throw new FinanceError("Tipo de interés no válido.");
  const rateBps = action.interestRatePercent === undefined || action.interestRatePercent === "" ? null : Math.round(Number(action.interestRatePercent) * 100);
  if (rateBps !== null && (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 100_000)) throw new FinanceError("El interés no es válido.");
  const fixedInterest = action.interestFixedAmount === undefined || action.interestFixedAmount === "" ? null : amountCents(action.interestFixedAmount, "Interés fijo", true);
  const interestMethod = action.interestMethod === undefined || action.interestMethod === "" ? null : text(action.interestMethod, "Método de interés", 32, true);
  const interestAccrualStartOn = action.interestAccrualStartOn ? date(action.interestAccrualStartOn, "Fecha de inicio de devengo") : null;
  if (interestType === "rate") {
    if (!interestMethod || !debtInterestMethods.has(interestMethod)) throw new FinanceError("Elige explícitamente un método para la tasa anual.");
    if ((interestMethod === "simple_actual_365" || interestMethod === "simple_actual_360") && !interestAccrualStartOn) throw new FinanceError("Indica la fecha de inicio de devengo para el método elegido.");
    if (interestMethod === "manual" && interestAccrualStartOn) throw new FinanceError("El método manual no lleva fecha de inicio de devengo.");
  } else if (interestMethod || interestAccrualStartOn) throw new FinanceError("El método y la fecha de devengo solo corresponden a deudas con tasa anual.");
  if (interestType === "rate" && rateBps === null) throw new FinanceError("Indica la tasa anual acordada.");
  if (interestType === "fixed" && fixedInterest === null) throw new FinanceError("Indica el importe de interés por periodo.");
  const targetPayment = action.targetPayment === undefined || action.targetPayment === "" ? null : amountCents(action.targetPayment, "Cuota objetivo");
  const frequency = text(action.frequency ?? "custom", "Frecuencia", 30, true);
  if (!frequencies.has(frequency)) throw new FinanceError("La frecuencia no es válida.");
  let intervalWeeks: number | null = null;
  if (frequency === "every_n_weeks") {
    intervalWeeks = Number(action.intervalWeeks);
    if (!Number.isSafeInteger(intervalWeeks) || intervalWeeks < 1 || intervalWeeks > 520) throw new FinanceError("Indica un intervalo de entre 1 y 520 semanas.");
  } else if (action.intervalWeeks !== undefined && action.intervalWeeks !== "") {
    throw new FinanceError("El número de semanas solo corresponde a la frecuencia cada N semanas.");
  }
  let customIntervalDays: number | null = null;
  if (frequency === "custom") {
    customIntervalDays = Number(action.customIntervalDays);
    if (!Number.isSafeInteger(customIntervalDays) || customIntervalDays < 1 || customIntervalDays > 3650) throw new FinanceError("Indica un intervalo personalizado de entre 1 y 3650 días.");
  } else if (action.customIntervalDays !== undefined && action.customIntervalDays !== "") {
    throw new FinanceError("El intervalo en días solo corresponde a la frecuencia personalizada.");
  }
  const startedOn = date(action.startedOn, "Fecha de inicio");
  const nextDueOn = action.nextDueOn ? date(action.nextDueOn, "Próximo vencimiento") : null;
  if (interestAccrualStartOn && nextDueOn && interestAccrualStartOn > nextDueOn) throw new FinanceError("El inicio de devengo no puede ser posterior al próximo vencimiento.");
  let secondMonthlyDay: number | null = null;
  if (frequency === "twice_monthly") {
    secondMonthlyDay = Number(action.secondMonthlyDay);
    if (!Number.isSafeInteger(secondMonthlyDay) || secondMonthlyDay < 1 || secondMonthlyDay > 31) throw new FinanceError("Indica la segunda fecha del mes, entre 1 y 31.");
    if (!nextDueOn) throw new FinanceError("Indica el próximo vencimiento para configurar las dos fechas mensuales.");
    if (Number(nextDueOn.slice(8, 10)) === secondMonthlyDay) throw new FinanceError("Los dos días mensuales deben ser distintos.");
  } else if (action.secondMonthlyDay !== undefined && action.secondMonthlyDay !== "") {
    throw new FinanceError("La segunda fecha del mes solo corresponde a la frecuencia de dos fechas al mes.");
  }
  const notes = text(action.notes ?? "", "Notas", 1000);
  const now = nowString();
  return database.transaction(async (client) => {
    const result = await client.query<{ id: number }>(`INSERT INTO financial_debts(name,creditor,scope,kind,currency,principal_cents,initial_balance_cents,interest_type,interest_rate_bps,interest_fixed_cents,interest_method,interest_accrual_start_on,target_payment_cents,frequency,custom_interval_days,interval_weeks,second_monthly_day,started_on,next_due_on,notes,created_at,updated_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21,$22) RETURNING id`,
      [name, creditor, selected, kind, code, principal, initial, interestType, rateBps, fixedInterest, interestMethod, interestAccrualStartOn, targetPayment, frequency, customIntervalDays, intervalWeeks, secondMonthlyDay, startedOn, nextDueOn, notes, now, actor.id]);
    const id = Number(result.rows[0].id);
    await audit(client, actor.id, "debt", id, "created", { name, scope: selected, principalCents: principal, initialBalanceCents: initial, currency: code, frequency, nextDueOn, customIntervalDays, intervalWeeks, secondMonthlyDay, interestType, interestRateBps: rateBps, interestMethod, interestAccrualStartOn }, now);
    return { id };
  });
}

export async function configureDebtInterestMethod(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), debtId = positiveId(action.id, "Deuda");
  const method = text(action.interestMethod, "Método de interés", 32, true);
  if (!debtInterestMethods.has(method)) throw new FinanceError("Método de interés no válido.");
  const accrualStartOn = action.interestAccrualStartOn ? date(action.interestAccrualStartOn, "Fecha de inicio de devengo") : null;
  const reason = text(action.reason, "Motivo", 500, true);
  if ((method === "simple_actual_365" || method === "simple_actual_360") && !accrualStartOn) throw new FinanceError("Indica la fecha de inicio de devengo para el método elegido.");
  const now = nowString();
  if (method === "manual" && accrualStartOn) throw new FinanceError("El método manual no lleva fecha de inicio de devengo.");
  return database.transaction(async client => {
    const result = await client.query<{ interest_type: string; interest_method: string | null; status: string; next_due_on: string | null }>(
      "SELECT interest_type,interest_method,status,next_due_on::text AS next_due_on FROM financial_debts WHERE id=$1 AND scope=$2 FOR UPDATE", [debtId, selected]);
    if (!result.rowCount) throw new FinanceError("La deuda no existe en esta área.", 404);
    const debt = result.rows[0];
    if (debt.status !== "active") throw new FinanceError("Solo se puede configurar una deuda activa.", 409);
    if (debt.interest_type !== "rate") throw new FinanceError("El método solo corresponde a deudas con tasa anual.", 409);
    if (debt.interest_method !== null) throw new FinanceError("El método ya fue configurado y no se puede reemplazar desde esta acción.", 409);
    if (accrualStartOn && debt.next_due_on && accrualStartOn > debt.next_due_on) throw new FinanceError("El inicio de devengo no puede ser posterior al próximo vencimiento.");
    await client.query("UPDATE financial_debts SET interest_method=$1,interest_accrual_start_on=$2,revision=revision+1,updated_at=$3 WHERE id=$4", [method, accrualStartOn, now, debtId]);
    await audit(client, actor.id, "debt", debtId, "interest_method_configured", { scope: selected, method, accrualStartOn, reason }, now);
    return { id: debtId, interestMethod: method, interestAccrualStartOn: accrualStartOn };
  });
}

export async function configureDebtWeekInterval(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), debtId = positiveId(action.id, "Deuda"), intervalWeeks = Number(action.intervalWeeks);
  if (!Number.isSafeInteger(intervalWeeks) || intervalWeeks < 1 || intervalWeeks > 520) throw new FinanceError("Indica un intervalo de entre 1 y 520 semanas.");
  const now = nowString();
  return database.transaction(async (client) => {
    const result = await client.query<{ frequency: string; interval_weeks: number | null; status: string }>(
      "SELECT frequency,interval_weeks,status FROM financial_debts WHERE id=$1 AND scope=$2 FOR UPDATE", [debtId, selected]);
    if (!result.rowCount) throw new FinanceError("La deuda no existe en esta área.", 404);
    const debt = result.rows[0];
    if (debt.status !== "active") throw new FinanceError("Solo se puede configurar el calendario de una deuda activa.", 409);
    if (debt.frequency !== "every_n_weeks") throw new FinanceError("Esta deuda no está configurada cada N semanas.", 409);
    if (debt.interval_weeks !== null) throw new FinanceError("El intervalo semanal ya está configurado.", 409);
    await client.query("UPDATE financial_debts SET interval_weeks=$1,revision=revision+1,updated_at=$2 WHERE id=$3", [intervalWeeks, now, debtId]);
    await audit(client, actor.id, "debt", debtId, "schedule_configured", { intervalWeeks }, now);
    return { id: debtId, intervalWeeks };
  });
}

export async function configureDebtCustomIntervalDays(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), debtId = positiveId(action.id, "Deuda"), customIntervalDays = Number(action.customIntervalDays);
  if (!Number.isSafeInteger(customIntervalDays) || customIntervalDays < 1 || customIntervalDays > 3650) throw new FinanceError("Indica un intervalo personalizado de entre 1 y 3650 días.");
  const now = nowString();
  return database.transaction(async (client) => {
    const result = await client.query<{ frequency: string; custom_interval_days: number | null; status: string }>(
      "SELECT frequency,custom_interval_days,status FROM financial_debts WHERE id=$1 AND scope=$2 FOR UPDATE", [debtId, selected]);
    if (!result.rowCount) throw new FinanceError("La deuda no existe en esta área.", 404);
    const debt = result.rows[0];
    if (debt.status !== "active") throw new FinanceError("Solo se puede configurar el calendario de una deuda activa.", 409);
    if (debt.frequency !== "custom") throw new FinanceError("Esta deuda no tiene frecuencia personalizada.", 409);
    if (debt.custom_interval_days !== null) throw new FinanceError("El intervalo personalizado ya está configurado.", 409);
    await client.query("UPDATE financial_debts SET custom_interval_days=$1,revision=revision+1,updated_at=$2 WHERE id=$3", [customIntervalDays, now, debtId]);
    await audit(client, actor.id, "debt", debtId, "schedule_configured", { customIntervalDays }, now);
    return { id: debtId, customIntervalDays };
  });
}

export async function configureDebtSecondMonthlyDay(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), debtId = positiveId(action.id, "Deuda"), secondMonthlyDay = Number(action.secondMonthlyDay);
  if (!Number.isSafeInteger(secondMonthlyDay) || secondMonthlyDay < 1 || secondMonthlyDay > 31) throw new FinanceError("Indica la segunda fecha del mes, entre 1 y 31.");
  const now = nowString();
  return database.transaction(async (client) => {
    const result = await client.query<{ frequency: string; next_due_on: string | null; second_monthly_day: number | null; status: string }>(
      "SELECT frequency,next_due_on::text AS next_due_on,second_monthly_day,status FROM financial_debts WHERE id=$1 AND scope=$2 FOR UPDATE", [debtId, selected]);
    if (!result.rowCount) throw new FinanceError("La deuda no existe en esta área.", 404);
    const debt = result.rows[0];
    if (debt.status !== "active") throw new FinanceError("Solo se puede configurar el calendario de una deuda activa.", 409);
    if (debt.frequency !== "twice_monthly") throw new FinanceError("Esta deuda no está configurada con dos fechas al mes.", 409);
    if (debt.second_monthly_day !== null) throw new FinanceError("La segunda fecha mensual ya está configurada.", 409);
    if (debt.next_due_on && Number(debt.next_due_on.slice(8, 10)) === secondMonthlyDay) throw new FinanceError("Los dos días mensuales deben ser distintos.");
    await client.query("UPDATE financial_debts SET second_monthly_day=$1,revision=revision+1,updated_at=$2 WHERE id=$3", [secondMonthlyDay, now, debtId]);
    await audit(client, actor.id, "debt", debtId, "schedule_configured", { secondMonthlyDay, nextDueOn: debt.next_due_on }, now);
    return { id: debtId, secondMonthlyDay };
  });
}


export async function recordDebtPayment(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), key = requestKey(action.requestKey), debtId = positiveId(action.debtId, "Deuda");
  const accountId = positiveId(action.accountId, "Cuenta"), principal = amountCents(action.principal, "Abono a capital", true);
  const interest = amountCents(action.interest ?? "0", "Intereses", true), fee = amountCents(action.fee ?? "0", "Comisiones o penalizaciones", true);
  const applicationMode = action.applicationMode === undefined || action.applicationMode === "" ? "principal_reduction" : text(action.applicationMode, "Modo de aplicación", 32, true);
  if (applicationMode !== "principal_reduction" && applicationMode !== "advance_installments") throw new FinanceError("El modo de aplicación del pago no es válido.");
  const installmentsAdvanced = action.installmentsAdvanced === undefined || action.installmentsAdvanced === "" ? 0 : Number(action.installmentsAdvanced);
  if (!Number.isSafeInteger(installmentsAdvanced) || installmentsAdvanced < 0 || (applicationMode === "advance_installments" ? installmentsAdvanced < 1 || installmentsAdvanced > maxProjectedDebtInstallments : installmentsAdvanced !== 0)) throw new FinanceError("Indica un número válido de cuotas adelantadas para el modo elegido.");
  const expectedRevision = applicationMode === "advance_installments" ? Number(action.expectedRevision) : null;
  if (applicationMode === "advance_installments" && (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 1)) throw new FinanceError("La revisión de la deuda no es válida.");
  if (applicationMode === "advance_installments" && action.advanceInstallmentsConfirmed !== true) throw new FinanceError("Confirma que el acreedor aplicó el pago a las cuotas adelantadas indicadas.");
  if (principal + interest + fee <= 0) throw new FinanceError("El pago debe ser mayor que cero.");
  const paidAt = date(action.paidAt, "Fecha del pago"), notes = text(action.notes ?? "", "Notas", 1000), total = principal + interest + fee;
  if (!Number.isSafeInteger(total) || total > 2_147_483_647) throw new FinanceError("El importe total del abono excede el límite permitido.");
  const now = nowString();
  return database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
    const prior = await client.query<{ id: number; debt_id: number; principal_cents: number; interest_cents: number; fee_cents: number; application_mode: string; installments_advanced: number; account_id: number; paid_at: string; notes: string; current_revision: number }>(
      `SELECT dp.id,dp.debt_id,dp.principal_cents,dp.interest_cents,dp.fee_cents,dp.application_mode,dp.installments_advanced,m.account_id,dp.paid_at,dp.notes,d.revision AS current_revision
       FROM financial_debt_payments dp JOIN financial_movements m ON m.id=dp.movement_id JOIN financial_debts d ON d.id=dp.debt_id WHERE dp.request_key=$1`, [key]);
    if (prior.rowCount) {
      const row = prior.rows[0];
      if (Number(row.debt_id) !== debtId || Number(row.principal_cents) !== principal || Number(row.interest_cents) !== interest || Number(row.fee_cents) !== fee || String(row.application_mode ?? "principal_reduction") !== applicationMode || Number(row.installments_advanced ?? 0) !== installmentsAdvanced || Number(row.account_id) !== accountId || String(row.paid_at).slice(0, 10) !== paidAt || row.notes !== notes) throw new FinanceError("La clave de operación ya se usó con otros datos.", 409);
      return { id: Number(row.id), applicationMode, installmentsAdvanced, revision: Number(row.current_revision), repeated: true };
    }
    const debt = await client.query<{ currency: Currency; initial_balance_cents: number; interest_type: string; revision: number }>("SELECT currency,initial_balance_cents,interest_type,revision FROM financial_debts WHERE id=$1 AND scope=$2 AND status='active' FOR UPDATE", [debtId, selected]);
    if (!debt.rowCount) throw new FinanceError("La deuda no existe o ya está cerrada.", 409);
    if (applicationMode === "advance_installments" && Number(debt.rows[0].revision) !== Number(expectedRevision)) throw new FinanceError("La deuda cambió desde que abriste el abono. Actualiza la pantalla e inténtalo de nuevo.", 409);
    if (debt.rows[0].interest_type === "none" && interest > 0) throw new FinanceError("Esta deuda está configurada sin intereses; registra cero en intereses.", 409);
    const account = await client.query<{ currency: Currency }>("SELECT currency FROM financial_accounts WHERE id=$1 AND scope=$2 AND active=1 FOR UPDATE", [accountId, selected]);
    if (!account.rowCount || account.rows[0].currency !== debt.rows[0].currency) throw new FinanceError("La cuenta debe estar activa y usar la misma moneda que la deuda.", 409);
    const paid = await client.query<{ principal_paid: number }>("SELECT COALESCE(SUM(principal_cents),0)::integer AS principal_paid FROM financial_debt_payments WHERE debt_id=$1", [debtId]);
    const balance = Number(debt.rows[0].initial_balance_cents) - Number(paid.rows[0].principal_paid);
    if (principal > balance) throw new FinanceError("El abono supera el capital pendiente.", 409);
    if (applicationMode === "advance_installments") {
      const debtProjectionRow = await client.query<Row>(`SELECT d.id,d.name,d.creditor,d.scope,d.kind,d.currency,d.principal_cents,d.initial_balance_cents,
          d.interest_type,d.interest_rate_bps,d.interest_fixed_cents,d.interest_method,d.interest_accrual_start_on,d.target_payment_cents,d.frequency,d.custom_interval_days,d.interval_weeks,d.second_monthly_day,d.started_on,d.next_due_on,d.status,d.notes,d.revision,
          COALESCE(SUM(p.principal_cents),0)::integer AS principal_paid_cents,
          GREATEST(d.initial_balance_cents-COALESCE(SUM(p.principal_cents),0),0)::integer AS current_balance_cents
        FROM financial_debts d LEFT JOIN financial_debt_payments p ON p.debt_id=d.id WHERE d.id=$1 GROUP BY d.id`, [debtId]);
      const history = await client.query<Row>("SELECT p.principal_cents,p.interest_cents,p.fee_cents,p.paid_at,p.application_mode,p.installments_advanced FROM financial_debt_payments p WHERE p.debt_id=$1 ORDER BY p.paid_at,p.id", [debtId]);
      const advancedBefore = history.rows.reduce((total, payment) => total + Number(payment.installments_advanced ?? 0), 0);
      const projection = debtProjection(debtProjectionRow.rows[0], history.rows, advancedBefore);
      if (!projection.available || projection.installment_count === null || installmentsAdvanced > projection.installment_count || installmentsAdvanced > projection.installments.length) {
        throw new FinanceError("Solo puedes adelantar cuotas cuando la proyección disponible conoce esas fechas y cuotas.", 409);
      }
    }
    const movement = await client.query<{ id: number }>(`INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,business_date,occurred_at,description,reference,debt_id,created_at,created_by_user_id)
      VALUES($1,$2,$3,'debt_principal_payment',$4,$5,$6,$7,$8,'',$9,$7,$10) RETURNING id`,
      [key, selected, accountId, -total, debt.rows[0].currency, paidAt, now, `Abono a deuda ${debtId}`, debtId, actor.id]);
    const payment = await client.query<{ id: number }>(`INSERT INTO financial_debt_payments(request_key,debt_id,movement_id,principal_cents,interest_cents,fee_cents,application_mode,installments_advanced,paid_at,notes,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [key, debtId, movement.rows[0].id, principal, interest, fee, applicationMode, installmentsAdvanced, `${paidAt}T12:00:00.000Z`, notes, actor.id]);
    const updatedDebt = await client.query<{ revision: number }>("UPDATE financial_debts SET revision=revision+1,updated_at=$1 WHERE id=$2 AND scope=$3 AND revision=$4 RETURNING revision", [now, debtId, selected, debt.rows[0].revision]);
    if (!updatedDebt.rowCount) throw new FinanceError("La deuda cambió durante el registro del abono; inténtalo de nuevo.", 409);
    await audit(client, actor.id, "debt_payment", Number(payment.rows[0].id), "created", { debtId, accountId, principalCents: principal, interestCents: interest, feeCents: fee, totalCents: total, applicationMode, installmentsAdvanced, expectedRevision, revision: Number(updatedDebt.rows[0].revision) }, now);
    return { id: Number(payment.rows[0].id), movementId: Number(movement.rows[0].id), applicationMode, installmentsAdvanced, revision: Number(updatedDebt.rows[0].revision), repeated: false };
  });
}

export async function settleDebt(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), debtId = positiveId(action.id, "Deuda");
  if (action.confirmation !== "LIQUIDAR") throw new FinanceError("Escribe LIQUIDAR para confirmar.");
  const now = nowString();
  return database.transaction(async (client) => {
    const debt = await client.query<{ id: number; status: string; interest_type: string; initial_balance_cents: number; revision: number }>(
      "SELECT id,status,interest_type,initial_balance_cents,revision FROM financial_debts WHERE id=$1 AND scope=$2 FOR UPDATE", [debtId, selected]);
    if (!debt.rowCount) throw new FinanceError("No se encontró la deuda.", 404);
    if (debt.rows[0].status === "paid") return { id: debtId, repeated: true };
    if (debt.rows[0].status !== "active") throw new FinanceError("La deuda está archivada.", 409);
    const interested = debt.rows[0].interest_type !== "none";
    const reason = interested ? text(action.reason, "Motivo de conciliación", 500, true) : "";
    if (interested && action.interestReconciled !== true) throw new FinanceError("Confirma explícitamente que conciliaste todos los intereses, comisiones y penalidades con el acreedor.");
    const expectedRevision = interested ? Number(action.expectedRevision) : Number(debt.rows[0].revision);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new FinanceError("La revisión de la deuda no es válida.");
    if (Number(debt.rows[0].revision) !== expectedRevision) throw new FinanceError("La deuda cambió desde que abriste la confirmación. Actualiza la pantalla e inténtalo de nuevo.", 409);
    const paid = await client.query<{ principal_paid: number }>("SELECT COALESCE(SUM(principal_cents),0)::integer AS principal_paid FROM financial_debt_payments WHERE debt_id=$1", [debtId]);
    if (Number(debt.rows[0].initial_balance_cents) !== Number(paid.rows[0].principal_paid)) throw new FinanceError("Primero registra el abono que liquide todo el capital.", 409);
    const paidComponents = await client.query<{ interest_paid: number; fee_paid: number }>("SELECT COALESCE(SUM(interest_cents),0)::integer AS interest_paid,COALESCE(SUM(fee_cents),0)::integer AS fee_paid FROM financial_debt_payments WHERE debt_id=$1", [debtId]);
    const updated = await client.query<{ revision: number }>("UPDATE financial_debts SET status='paid',revision=revision+1,updated_at=$1 WHERE id=$2 AND scope=$3 AND status='active' AND revision=$4 RETURNING revision", [now, debtId, selected, expectedRevision]);
    if (!updated.rowCount) throw new FinanceError("La deuda cambió desde que abriste la confirmación. Actualiza la pantalla e inténtalo de nuevo.", 409);
    await audit(client, actor.id, "debt", debtId, "settled", { scope: selected, reason, interestType: debt.rows[0].interest_type, principalPaidCents: Number(paid.rows[0].principal_paid), interestPaidCents: Number(paidComponents.rows[0].interest_paid), feePaidCents: Number(paidComponents.rows[0].fee_paid), expectedRevision, revision: Number(updated.rows[0].revision) }, now);
    return { id: debtId, revision: Number(updated.rows[0].revision), repeated: false };
  });
}

export async function changeDebtNextDueDate(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), debtId = positiveId(action.id, "Deuda");
  const nextDueOn = date(action.nextDueOn, "Nuevo próximo vencimiento");
  const reason = text(action.reason, "Motivo", 500, true);
  const changeType = action.changeType;
  if (changeType !== "suspension" && changeType !== "reschedule") throw new FinanceError("El tipo de cambio de vencimiento no es válido.");
  const expectedRevision = Number(action.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new FinanceError("La revisión de la deuda no es válida.");
  const now = nowString();
  return database.transaction(async client => {
    const debt = await client.query<{ id:number; scope:string; status:string; next_due_on:string|null; interest_accrual_start_on:string|null; revision:number }>(
      "SELECT id,scope,status,next_due_on::text AS next_due_on,interest_accrual_start_on::text AS interest_accrual_start_on,revision FROM financial_debts WHERE id=$1 AND scope=$2 FOR UPDATE", [debtId, selected]);
    if (!debt.rowCount) throw new FinanceError("No se encontró la deuda en esta área.", 404);
    const current = debt.rows[0];
    if (current.status !== "active") throw new FinanceError("Solo se puede cambiar el vencimiento de una deuda activa.", 409);
    if (Number(current.revision) !== expectedRevision) throw new FinanceError("La deuda cambió desde que abriste el formulario. Actualiza la pantalla e inténtalo de nuevo.", 409);
    if (!current.next_due_on) throw new FinanceError("La deuda no tiene próximo vencimiento registrado.", 409);
    if (current.next_due_on === nextDueOn) throw new FinanceError("El nuevo vencimiento debe ser distinto del actual.");
    if (changeType === "suspension" && nextDueOn <= current.next_due_on) throw new FinanceError("La suspensión debe aplazar el vencimiento a una fecha posterior.");
    if (current.interest_accrual_start_on && nextDueOn < current.interest_accrual_start_on) throw new FinanceError("El próximo vencimiento no puede quedar antes del inicio de devengo configurado.");
    const updated = await client.query<{ revision:number }>("UPDATE financial_debts SET next_due_on=$1,revision=revision+1,updated_at=$2 WHERE id=$3 AND scope=$4 AND revision=$5 RETURNING revision", [nextDueOn, now, debtId, selected, expectedRevision]);
    if (!updated.rowCount) throw new FinanceError("La deuda cambió desde que abriste el formulario. Actualiza la pantalla e inténtalo de nuevo.", 409);
    const actorName = text(actor.displayName || actor.username, "Nombre del actor", 160, true);
    const inserted = await client.query<{id:number}>(`INSERT INTO financial_debt_schedule_changes(debt_id,previous_next_due_on,new_next_due_on,change_type,reason,actor_name,changed_by_user_id,changed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [debtId, current.next_due_on, nextDueOn, changeType, reason, actorName, actor.id, now]);
    await audit(client, actor.id, "debt_schedule", Number(inserted.rows[0].id), changeType, { debtId, scope:selected, previousNextDueOn:current.next_due_on, newNextDueOn:nextDueOn, reason }, now);
    return { id:Number(inserted.rows[0].id), debtId, nextDueOn, revision:Number(updated.rows[0].revision), repeated:false };
  });
}

