import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import { readFinancialDebts } from "@/backend/http/finance-debts";

type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Currency = "MXN" | "USD";
type Action = Record<string, unknown>;
type Row = Record<string, unknown>;
type DebtAlertRow = Row & { status?: unknown; currency?: unknown; next_due_on?: unknown; id?: unknown; current_balance_cents?: unknown; projection?: { available?: boolean; installments?: Array<{ due_on?: unknown; amount_cents?: unknown; principal_cents?: unknown }> } };

export type FinancialAlert = {
  id: string;
  scope: Scope;
  kind: "obligation_due" | "budget_warning" | "budget_exceeded" | "fund_goal" | "low_cash" | "cash_shortfall" | "debt_nearly_paid";
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  currency: Currency;
  amount_cents?: number;
  due_on?: string;
  source_id?: number;
  reason?: string;
};

export type FinancialAlertThreshold = {
  scope: Scope;
  currency: Currency;
  threshold_cents: number | null;
  revision: number;
};

export class FinanceAlertsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "FinanceAlertsError"; }
}

const currencies: Currency[] = ["MXN", "USD"];

function permissionFor(scope: Scope, write: boolean) {
  if (scope === "personal") return write ? "finance.personal.write" : "finance.personal.read";
  return write ? "finance.write" : "finance.read";
}

function requirePermission(actor: WorkshopActor, scope: Scope, write: boolean) {
  const permission = permissionFor(scope, write);
  if (!actor.permissions.includes("*") && !actor.permissions.includes(permission)) {
    throw new FinanceAlertsError("Tu cuenta no tiene permiso para esta área financiera.", 403);
  }
}

function selectedScope(value: unknown): Scope {
  if (value !== "business" && value !== "personal") throw new FinanceAlertsError("Selecciona el área del negocio o personal.");
  return value;
}

function selectedCurrency(value: unknown): Currency {
  if (value !== "MXN" && value !== "USD") throw new FinanceAlertsError("Selecciona una moneda válida.");
  return value;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new FinanceAlertsError(`${label} no es válido.`);
  return result;
}

function requestKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(value)) throw new FinanceAlertsError("La clave de operación no es válida.");
  return value;
}

function todayTijuana(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Tijuana", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (key: string) => parts.find(item => item.type === key)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function addDays(date: string, count: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + count);
  return result.toISOString().slice(0, 10);
}

function asDate(value: unknown): string | null {
  const result = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === "string" ? value.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) return null;
  const parsed = new Date(`${result}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === result ? result : null;
}

function stableId(scope: Scope, kind: FinancialAlert["kind"], currency: Currency, sourceId?: number, dueOn?: string) {
  return [scope, kind, currency, sourceId ?? "scope", dueOn ?? ""].join(":");
}

function money(cents: number, currency: Currency) {
  return new Intl.NumberFormat("es-MX", { style: "currency", currency }).format(cents / 100);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

async function readOpenObligations(client: PoolClient, scope: Scope, today: string, weekEnd: string, horizonEnd: string) {
  const rows = await client.query<Row>(`SELECT o.id AS occurrence_id,o.obligation_id,o.due_on::text AS due_on,o.currency,
      GREATEST(o.amount_cents-COALESCE(p.paid_cents,0),0)::integer AS outstanding_cents,
      b.priority
    FROM financial_obligation_occurrences o
    JOIN financial_obligations b ON b.id=o.obligation_id
    LEFT JOIN (SELECT occurrence_id,SUM(amount_cents)::integer AS paid_cents FROM financial_obligation_payments GROUP BY occurrence_id) p ON p.occurrence_id=o.id
    WHERE b.scope=$1 AND b.active=1 AND o.status IN ('pending','partially_paid') AND o.due_on<=$2
      AND o.amount_cents>COALESCE(p.paid_cents,0)
    ORDER BY b.priority,o.due_on,o.id`, [scope, horizonEnd]);
  const alerts: FinancialAlert[] = [];
  const horizonItems: Array<{ currency: Currency; dueOn: string; amountCents: number }> = [];
  for (const row of rows.rows) {
    const dueOn = asDate(row.due_on);
    if (!dueOn) continue;
    const currency = String(row.currency) as Currency;
    const amount = Number(row.outstanding_cents);
    horizonItems.push({ currency, dueOn, amountCents: amount });
    if (dueOn > weekEnd) continue;
    const days = Math.round((Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    const overdue = days < 0;
    alerts.push({
      id: stableId(scope, "obligation_due", currency, Number(row.occurrence_id), dueOn), scope, kind: "obligation_due",
      severity: overdue ? "critical" : days <= 2 ? "warning" : "info",
      title: overdue ? "Vencimiento pendiente" : "Próximo vencimiento",
      message: overdue ? `Quedan ${money(amount, currency)} pendientes de un vencimiento del ${dueOn}.` : `Quedan ${money(amount, currency)} pendientes para el ${dueOn}.`,
      currency, amount_cents: amount, due_on: dueOn, source_id: Number(row.occurrence_id),
    });
  }
  return { alerts, horizonItems };
}

export async function readFinancialAlerts(database: Database, selected: Scope, actor: WorkshopActor) {
  requirePermission(actor, selected, false);
  const today = todayTijuana(), weekEnd = addDays(today, 7), horizonEnd = addDays(today, 30);
  const debts = await readFinancialDebts(database, selected) as DebtAlertRow[];
  return database.transaction(async client => {
    const obligations = await readOpenObligations(client, selected, today, weekEnd, horizonEnd);
    const budgets = await client.query<Row>(`SELECT b.id,b.currency,b.limit_cents,b.period_start::text AS period_start,
          COALESCE(SUM(CASE WHEN m.kind='expense' THEN -m.signed_amount_cents ELSE 0 END),0)::integer AS spent_cents
        FROM financial_budgets b
        LEFT JOIN financial_movements m ON m.scope=b.scope AND (b.category_id IS NULL OR m.category_id=b.category_id)
          AND m.currency=b.currency AND m.business_date>=b.period_start AND m.business_date<(b.period_start+interval '1 month')
        WHERE b.scope=$1 AND b.active=1 AND b.period_start=date_trunc('month',$2::date)::date
        GROUP BY b.id ORDER BY b.id`, [selected, today]);
    const funds = await client.query<Row>(`SELECT f.id,f.currency,f.target_cents,f.target_date::text AS target_date,f.active,
          COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents
        FROM financial_funds f LEFT JOIN financial_fund_movements m ON m.fund_id=f.id
        WHERE f.scope=$1 AND (f.active=1 OR m.id IS NOT NULL) GROUP BY f.id ORDER BY f.id`, [selected]);
    const cashRows = await client.query<Row>(`SELECT a.currency,COALESCE(SUM(m.signed_amount_cents),0)::integer AS cash_cents
        FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id
        WHERE a.scope=$1 AND a.active=1 GROUP BY a.currency`, [selected]);
    const thresholdRows = await client.query<Row>("SELECT currency,threshold_cents,revision FROM financial_alert_thresholds WHERE scope=$1 ORDER BY currency", [selected]);
    const alerts: FinancialAlert[] = [...obligations.alerts];
    const thresholdByCurrency = new Map<Currency, { amount: number; revision: number }>(thresholdRows.rows.map(row => [String(row.currency) as Currency, { amount: Number(row.threshold_cents), revision: Number(row.revision) }]));
    const fundsByCurrency = new Map<Currency, { reserved: number; funds: Array<{ id: number; target: number; date: string; balance: number }> }>();
    for (const row of funds.rows) {
      const currency = String(row.currency) as Currency, group = fundsByCurrency.get(currency) ?? { reserved: 0, funds: [] };
      const balance = Number(row.balance_cents);
      group.reserved += balance;
      const targetDate = asDate(row.target_date);
      if (Number(row.active) === 1 && row.target_cents !== null && targetDate && targetDate <= weekEnd && balance < Number(row.target_cents)) {
        const shortfall = Number(row.target_cents) - balance;
        alerts.push({ id: stableId(selected, "fund_goal", currency, Number(row.id), targetDate), scope: selected, kind: "fund_goal", severity: targetDate < today ? "critical" : "warning", title: "Meta de fondo pendiente", message: `Faltan ${money(shortfall, currency)} para la meta comprometida del ${targetDate}.`, currency, amount_cents: shortfall, due_on: targetDate, source_id: Number(row.id) });
      }
      group.funds.push({ id: Number(row.id), target: row.target_cents == null ? 0 : Number(row.target_cents), date: targetDate ?? "", balance });
      fundsByCurrency.set(currency, group);
    }
    const cashByCurrency = new Map<Currency, number>(cashRows.rows.map(row => [String(row.currency) as Currency, Number(row.cash_cents)]));
    const debtRows = debts.filter(debt => debt.status === "active");
    for (const currency of currencies) {
      const cash = cashByCurrency.get(currency) ?? 0;
      const fundData = fundsByCurrency.get(currency) ?? { reserved: 0, funds: [] };
      const freeCash = cash - fundData.reserved;
      const threshold = thresholdByCurrency.get(currency);
      if (threshold && freeCash <= threshold.amount) {
        alerts.push({ id: stableId(selected, "low_cash", currency), scope: selected, kind: "low_cash", severity: freeCash <= 0 ? "critical" : "warning", title: "Efectivo libre bajo", message: threshold.amount === 0 ? `El efectivo libre es ${money(freeCash, currency)}; el umbral configurado es cero.` : `El efectivo libre es ${money(freeCash, currency)}, igual o menor al umbral de ${money(threshold.amount, currency)}.`, currency, amount_cents: freeCash });
      }
      const obligationCommitments = obligations.horizonItems.filter(item => item.currency === currency).reduce((sum, item) => sum + item.amountCents, 0);
      let debtCommitments = 0, unavailableProjection = false;
      for (const debt of debtRows.filter(item => item.currency === currency)) {
        const nextDue = asDate(debt.next_due_on);
        if (!debt.projection?.available || !Array.isArray(debt.projection.installments)) {
          if (!nextDue || nextDue <= horizonEnd) unavailableProjection = true;
        }
        if (!debt.projection?.available || !Array.isArray(debt.projection.installments)) continue;
        for (const installment of debt.projection.installments) {
          const dueOn = asDate(installment.due_on);
          if (dueOn && dueOn >= today && dueOn <= horizonEnd) debtCommitments += Number(installment.amount_cents);
        }
        const first = debt.projection.installments[0];
        const firstDue = first ? asDate(first.due_on) : null;
        if (first && firstDue && firstDue >= today && firstDue <= weekEnd && Number(debt.current_balance_cents) <= Number(first.principal_cents)) {
          alerts.push({ id: stableId(selected, "debt_nearly_paid", currency, Number(debt.id), firstDue), scope: selected, kind: "debt_nearly_paid", severity: "info", title: "Deuda próxima a liquidarse", message: `El saldo de capital de ${money(Number(debt.current_balance_cents), currency)} cabe en el componente de capital proyectado para el ${firstDue}.`, currency, amount_cents: Number(debt.current_balance_cents), due_on: firstDue, source_id: Number(debt.id) });
        }
      }
      const commitments = fundData.reserved + obligationCommitments + debtCommitments;
      if (commitments > cash) {
        alerts.push({ id: stableId(selected, "cash_shortfall", currency), scope: selected, kind: "cash_shortfall", severity: "critical", title: "Compromisos mayores al efectivo", message: `Reservas y compromisos próximos suman ${money(commitments, currency)} frente a ${money(cash, currency)} de efectivo.`, currency, amount_cents: commitments - cash, reason: unavailableProjection ? "No se sumaron cuotas de deudas cuya proyección no es confiable; el faltante podría ser mayor." : undefined });
      }
    }
    for (const row of budgets.rows) {
      const currency = String(row.currency) as Currency, spent = Number(row.spent_cents), limit = Number(row.limit_cents), percent = spent / limit;
      if (percent > 1) alerts.push({ id: stableId(selected, "budget_exceeded", currency, Number(row.id)), scope: selected, kind: "budget_exceeded", severity: "critical", title: "Presupuesto excedido", message: `El gasto alcanzó ${Math.round(percent * 100)}% del límite (${money(spent, currency)} de ${money(limit, currency)}).`, currency, amount_cents: spent, source_id: Number(row.id) });
      else if (percent >= 0.8) alerts.push({ id: stableId(selected, "budget_warning", currency, Number(row.id)), scope: selected, kind: "budget_warning", severity: "warning", title: "Presupuesto cerca del límite", message: `El gasto alcanzó ${Math.round(percent * 100)}% del límite (${money(spent, currency)} de ${money(limit, currency)}).`, currency, amount_cents: spent, source_id: Number(row.id) });
    }
    const severityRank = { critical: 0, warning: 1, info: 2 };
    alerts.sort((left, right) => severityRank[left.severity] - severityRank[right.severity] || (left.due_on ?? "9999-12-31").localeCompare(right.due_on ?? "9999-12-31") || left.id.localeCompare(right.id));
    const thresholds: FinancialAlertThreshold[] = currencies.map(currency => {
      const value = thresholdByCurrency.get(currency);
      return { scope: selected, currency, threshold_cents: value?.amount ?? null, revision: value?.revision ?? 0 };
    });
    return { scope: selected, as_of_date: today, alerts, thresholds };
  });
}

async function audit(client: PoolClient, actor: WorkshopActor, entityId: number, detail: unknown, now: string) {
  await client.query("INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id) VALUES('finance_alert_threshold',$1,'saved',$2,$3,$4)", [entityId, JSON.stringify(detail), now, actor.id]);
}

async function saveThreshold(database: Database, action: Action, actor: WorkshopActor) {
  const scope = selectedScope(action.scope), currency = selectedCurrency(action.currency);
  requirePermission(actor, scope, true);
  const thresholdCents = integer(action.thresholdCents, "Umbral", 0, 2_000_000_000);
  const expected = integer(action.expectedRevision, "Revisión", 0, 2_000_000_000);
  const key = requestKey(action.requestKey), payload = { scope, currency, thresholdCents, expectedRevision: expected }, now = new Date().toISOString();
  return database.transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`financial-alert-request:${key}`]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`financial-alert-threshold:${scope}:${currency}`]);
    const prior = await client.query<Row>("SELECT scope,currency,expected_revision,payload,result FROM financial_alert_threshold_requests WHERE request_key=$1", [key]);
    if (prior.rows.length) {
      const row = prior.rows[0];
      const recorded = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
      if (row.scope !== scope || row.currency !== currency || Number(row.expected_revision) !== expected || canonicalJson(recorded) !== canonicalJson(payload)) throw new FinanceAlertsError("La clave de operación ya se usó con otros datos.", 409);
      return { ...(typeof row.result === "string" ? JSON.parse(row.result) as object : row.result as object), repeated: true };
    }
    const current = await client.query<Row>("SELECT id,threshold_cents,revision FROM financial_alert_thresholds WHERE scope=$1 AND currency=$2 FOR UPDATE", [scope, currency]);
    const existing = current.rows[0];
    const revision = existing ? Number(existing.revision) : 0;
    if (revision !== expected) throw new FinanceAlertsError("El umbral cambió en otra sesión. Actualiza y vuelve a intentar.", 409);
    let id: number, nextRevision: number;
    if (existing) {
      nextRevision = revision + 1;
      await client.query("UPDATE financial_alert_thresholds SET threshold_cents=$1,revision=$2,updated_at=$3,updated_by_user_id=$4 WHERE id=$5", [thresholdCents, nextRevision, now, actor.id, Number(existing.id)]);
      id = Number(existing.id);
      await audit(client, actor, id, { scope, currency, before: { threshold_cents: Number(existing.threshold_cents), revision }, after: { threshold_cents: thresholdCents, revision: nextRevision } }, now);
    } else {
      nextRevision = 1;
      const inserted = await client.query<{ id: number }>(`INSERT INTO financial_alert_thresholds(scope,currency,threshold_cents,revision,created_at,updated_at,created_by_user_id,updated_by_user_id)
        VALUES($1,$2,$3,1,$4,$4,$5,$5) RETURNING id`, [scope, currency, thresholdCents, now, actor.id]);
      id = Number(inserted.rows[0].id);
      await audit(client, actor, id, { scope, currency, before: null, after: { threshold_cents: thresholdCents, revision: nextRevision } }, now);
    }
    const result = { id, scope, currency, threshold_cents: thresholdCents, revision: nextRevision, repeated: false };
    await client.query(`INSERT INTO financial_alert_threshold_requests(request_key,scope,currency,expected_revision,payload,result,created_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [key, scope, currency, expected, JSON.stringify(payload), JSON.stringify(result), now, actor.id]);
    return result;
  });
}

export async function runFinancialAlertsAction(database: Database, action: Action, actor: WorkshopActor) {
  if (action.action !== "saveFinancialAlertThreshold") throw new FinanceAlertsError("La acción de alertas no es válida.");
  return saveThreshold(database, action, actor);
}
