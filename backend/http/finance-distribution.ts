import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import { materializeRecurringObligations } from "@/backend/http/finance-obligations";

type Database = ReturnType<typeof getDatabase>;
type Currency = "MXN" | "USD";
type Row = Record<string, unknown>;
type Destination = { fundId: number; percentBps: number; priority: number; capCents: number | null; targetCents: number | null; paused: boolean; condition: null | { kind: "minimum_surplus_cents"; valueCents: number } };
type Rules = { id: number; name: string; active: boolean; revision: number; horizonDays: number; reserveCents: number; remainderPolicy: "unassigned" | "fund"; remainderFundId: number | null; destinations: Destination[] };

const currencies: Currency[] = ["MXN", "USD"];
const preset = [
  { name: "Sueldo", percentBps: 4000 }, { name: "Crecimiento", percentBps: 2500 },
  { name: "Emergencias", percentBps: 2000 }, { name: "Abonos extraordinarios", percentBps: 1500 },
];

export class FinanceDistributionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "FinanceDistributionError"; }
}

function requirePermission(actor: WorkshopActor, write: boolean) {
  const allowed = actor.permissions.includes("*") || actor.permissions.includes("finance.write") || (!write && actor.permissions.includes("finance.read"));
  if (!allowed) {
    throw new FinanceDistributionError("Tu cuenta no tiene permiso para las finanzas del negocio.", 403);
  }
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new FinanceDistributionError(`${label} no es válido.`);
  return value.trim();
}
function integer(value: unknown, label: string, min: number, max: number): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new FinanceDistributionError(`${label} no es válido.`);
  return result;
}
function currency(value: unknown): Currency {
  if (value !== "MXN" && value !== "USD") throw new FinanceDistributionError("Selecciona una moneda válida.");
  return value;
}
function requestKey(value: unknown): string {
  const result = text(value, "Clave de operación", 89);
  if (!/^[A-Za-z0-9-]{8,89}$/.test(result)) throw new FinanceDistributionError("La clave de operación no es válida.");
  return result;
}
function todayTijuana(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Tijuana", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (key: string) => parts.find(item => item.type === key)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function addDays(date: string, count: number): string {
  const value = new Date(`${date}T00:00:00.000Z`); value.setUTCDate(value.getUTCDate() + count); return value.toISOString().slice(0, 10);
}
function dateOnly(value: unknown): string | null {
  const result = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === "string" ? value.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) return null;
  const parsed = new Date(`${result}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === result ? result : null;
}
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
function nextDueDate(current: string, frequency: string, intervalDays: number | null, intervalWeeks: number | null, secondDay: number | null, firstDay: number): string | null {
  const date = new Date(`${current}T00:00:00.000Z`);
  if (["daily", "weekly", "every_15_days", "every_n_weeks", "custom"].includes(frequency)) {
    const days = frequency === "daily" ? 1 : frequency === "weekly" ? 7 : frequency === "every_15_days" ? 15 : frequency === "every_n_weeks" ? Number(intervalWeeks) * 7 : Number(intervalDays);
    if (!Number.isSafeInteger(days) || days < 1) return null;
    date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10);
  }
  const months = frequency === "monthly" ? 1 : frequency === "bimonthly" ? 2 : frequency === "quarterly" ? 3 : frequency === "annual" ? 12 : null;
  if (months !== null) {
    const index = date.getUTCMonth() + months, year = date.getUTCFullYear() + Math.floor(index / 12), month = index % 12;
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(firstDay, new Date(Date.UTC(year, month + 1, 0)).getUTCDate())).padStart(2, "0")}`;
  }
  if (frequency === "twice_monthly" && secondDay !== null) {
    for (let offset = 0; offset <= 1; offset += 1) {
      const index = date.getUTCMonth() + offset, year = date.getUTCFullYear() + Math.floor(index / 12), month = index % 12;
      const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      const days = [...new Set([Math.min(firstDay, last), Math.min(secondDay, last)])].sort((a, b) => a - b);
      const due = days.find(day => `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}` > current);
      if (due) return `${year}-${String(month + 1).padStart(2, "0")}-${String(due).padStart(2, "0")}`;
    }
  }
  return null;
}

function asRules(row: Row): Rules {
  const raw = typeof row.destinations === "string" ? JSON.parse(row.destinations) as unknown : row.destinations;
  return {
    id: Number(row.id), name: String(row.name), active: Boolean(row.active), revision: Number(row.revision),
    horizonDays: Number(row.horizon_days), reserveCents: Number(row.reserve_cents),
    remainderPolicy: row.remainder_policy === "fund" ? "fund" : "unassigned",
    remainderFundId: row.remainder_fund_id === null ? null : Number(row.remainder_fund_id),
    destinations: Array.isArray(raw) ? raw as Destination[] : [],
  };
}

function parseDestinations(value: unknown): Destination[] {
  if (!Array.isArray(value) || value.length > 40) throw new FinanceDistributionError("Agrega hasta 40 destinos.");
  const destinations = value.map((item, index) => {
    if (!item || typeof item !== "object") throw new FinanceDistributionError(`El destino ${index + 1} no es válido.`);
    const raw = item as Record<string, unknown>;
    const condition = raw.condition == null ? null : raw.condition as Record<string, unknown>;
    let validatedCondition: Destination["condition"] = null;
    if (condition) {
      if (condition.kind !== "minimum_surplus_cents") throw new FinanceDistributionError("La condición del destino no está permitida.");
      validatedCondition = { kind: "minimum_surplus_cents", valueCents: integer(condition.valueCents, "Umbral de condición", 0, 2_000_000_000) };
    }
    return {
      fundId: integer(raw.fundId, "Fondo", 1, 2_000_000_000), percentBps: integer(raw.percentBps, "Porcentaje", 0, 10_000),
      priority: integer(raw.priority, "Prioridad", 1, 100), capCents: raw.capCents == null ? null : integer(raw.capCents, "Tope", 0, 2_000_000_000),
      targetCents: raw.targetCents == null ? null : integer(raw.targetCents, "Meta", 0, 2_000_000_000),
      paused: raw.paused === true, condition: validatedCondition,
    };
  });
  if (new Set(destinations.map(item => item.fundId)).size !== destinations.length) throw new FinanceDistributionError("Cada fondo puede aparecer una sola vez en la regla.");
  if (destinations.reduce((sum, item) => sum + item.percentBps, 0) > 10_000) throw new FinanceDistributionError("Los porcentajes no pueden sumar más de 100%.");
  return destinations;
}

async function fundBalances(client: PoolClient, currencyCode: Currency): Promise<Map<number, number>> {
  const result = await client.query<{ fund_id: number; balance_cents: number }>(`SELECT f.id AS fund_id,COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents
    FROM financial_funds f LEFT JOIN financial_fund_movements m ON m.fund_id=f.id
    WHERE f.scope='business' AND f.currency=$1 GROUP BY f.id`, [currencyCode]);
  return new Map(result.rows.map(row => [Number(row.fund_id), Number(row.balance_cents)]));
}

async function debtCommitments(client: PoolClient, currencyCode: Currency, today: string, endDate: string): Promise<{ amountCents: number; reasons: string[]; items: Array<{ debtId: number; dueOn: string; amountCents: number }> }> {
  const result = await client.query<Row>(`SELECT d.id,d.currency,d.status,d.interest_type,d.target_payment_cents,d.frequency,d.custom_interval_days,d.interval_weeks,d.second_monthly_day,
      d.next_due_on::text AS next_due_on,d.initial_balance_cents,
      GREATEST(d.initial_balance_cents-COALESCE(SUM(p.principal_cents),0),0)::integer AS balance_cents,
      COALESCE(SUM(p.installments_advanced),0)::integer AS advanced_installments
    FROM financial_debts d LEFT JOIN financial_debt_payments p ON p.debt_id=d.id
    WHERE d.scope='business' AND d.currency=$1 AND d.status='active' GROUP BY d.id ORDER BY d.id`, [currencyCode]);
  let amountCents = 0; const reasons: string[] = [], items: Array<{ debtId: number; dueOn: string; amountCents: number }> = [];
  for (const debt of result.rows) {
    const balance = Number(debt.balance_cents), target = Number(debt.target_payment_cents);
    if (balance <= 0) continue;
    const storedDue = dateOnly(debt.next_due_on);
    if (!storedDue) { reasons.push(`La deuda ${Number(debt.id)} no tiene un próximo vencimiento confiable.`); continue; }
    let due = storedDue;
    const anchorDay = Number(storedDue.slice(8, 10));
    for (let i = 0; i < Number(debt.advanced_installments); i += 1) {
      const next = nextDueDate(due, String(debt.frequency), debt.custom_interval_days == null ? null : Number(debt.custom_interval_days), debt.interval_weeks == null ? null : Number(debt.interval_weeks), debt.second_monthly_day == null ? null : Number(debt.second_monthly_day), anchorDay);
      if (!next) { reasons.push(`No se puede proyectar el calendario de la deuda ${Number(debt.id)}.`); due = ""; break; } due = next;
    }
    if (!due || due > endDate) continue;
    if (due < today) { reasons.push(`El vencimiento de la deuda ${Number(debt.id)} está atrasado y requiere revisión.`); continue; }
    if (String(debt.interest_type) !== "none" || !Number.isSafeInteger(target) || target <= 0 || !["daily", "weekly", "every_15_days", "every_n_weeks", "custom", "monthly", "bimonthly", "quarterly", "annual", "twice_monthly"].includes(String(debt.frequency))) {
      reasons.push(`La proyección de la deuda ${Number(debt.id)} no es suficientemente confiable.`); continue;
    }
    let remaining = balance, nextDue = due, count = 0;
    while (nextDue <= endDate && remaining > 0 && count < 520) {
      const installment = Math.min(target, remaining);
      amountCents += installment; items.push({ debtId: Number(debt.id), dueOn: nextDue, amountCents: installment });
      remaining -= installment; count += 1;
      const next = nextDueDate(nextDue, String(debt.frequency), debt.custom_interval_days == null ? null : Number(debt.custom_interval_days), debt.interval_weeks == null ? null : Number(debt.interval_weeks), debt.second_monthly_day == null ? null : Number(debt.second_monthly_day), anchorDay);
      if (!next) { reasons.push(`No se puede continuar el calendario de la deuda ${Number(debt.id)}.`); break; } nextDue = next;
    }
    if (count === 520 && remaining > 0 && nextDue <= endDate) reasons.push(`La proyección de la deuda ${Number(debt.id)} excede el límite verificable.`);
  }
  return { amountCents, reasons, items };
}

async function snapshot(client: PoolClient, currencyCode: Currency, rules: Rules | null, today = todayTijuana()) {
  const horizonDays = rules?.horizonDays ?? 30, endDate = addDays(today, horizonDays);
  const totals = await client.query<{ cash_cents: number; reserved_cents: number; obligations_cents: number }>(`SELECT
      COALESCE((SELECT SUM(m.signed_amount_cents) FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.scope='business' AND a.active=1 AND a.currency=$1),0)::integer AS cash_cents,
      COALESCE((SELECT SUM(m.signed_amount_cents) FROM financial_funds f LEFT JOIN financial_fund_movements m ON m.fund_id=f.id WHERE f.scope='business' AND f.currency=$1),0)::integer AS reserved_cents,
      COALESCE((SELECT SUM(GREATEST(o.amount_cents-COALESCE(p.paid_cents,0),0)) FROM financial_obligation_occurrences o
        JOIN financial_obligations b ON b.id=o.obligation_id LEFT JOIN (SELECT occurrence_id,SUM(amount_cents)::integer AS paid_cents FROM financial_obligation_payments GROUP BY occurrence_id) p ON p.occurrence_id=o.id
        WHERE b.scope='business' AND o.currency=$1 AND o.status IN ('pending','partially_paid') AND o.due_on<=$2),0)::integer AS obligations_cents`, [currencyCode, endDate]);
  const debt = await debtCommitments(client, currencyCode, today, endDate);
  const row = totals.rows[0], cash = Number(row.cash_cents), reserved = Number(row.reserved_cents), obligations = Number(row.obligations_cents);
  const reserve = rules?.reserveCents ?? null;
  const rawFree = cash - reserved - obligations - debt.amountCents - (reserve ?? 0);
  const reasons = [...debt.reasons];
  if (reserve === null) reasons.unshift(`Configura el colchón requerido para ${currencyCode}.`);
  if (rawFree <= 0) reasons.push("No hay excedente positivo después de reservas, compromisos y colchón requerido.");
  return {
    today, horizon_days: horizonDays, end_date: endDate, currency: currencyCode, revision: rules?.revision ?? 0,
    reserve_cents: reserve, cash_cents: cash, reserved_cents: reserved, obligations_cents: obligations,
    debt_commitments_cents: debt.amountCents, debt_commitments: debt.items, free_cents: Math.max(0, rawFree),
    projected_free_cents: rawFree, ready: reasons.length === 0, reasons,
  };
}

function simulate(surplus: number, rules: Rules, balances: Map<number, number>) {
  const active = rules.destinations.filter(item => !item.paused && (!item.condition || surplus >= item.condition.valueCents)).sort((a, b) => a.priority - b.priority || a.fundId - b.fundId);
  let allocated = 0;
  const amounts = new Map<number, number>();
  for (const item of active) {
    const desired = Math.floor(surplus * item.percentBps / 10_000);
    const balance = balances.get(item.fundId) ?? 0;
    const byCap = item.capCents === null ? desired : Math.min(desired, item.capCents);
    const byTarget = item.targetCents === null ? byCap : Math.min(byCap, Math.max(0, item.targetCents - balance));
    const amount = Math.max(0, Math.min(byTarget, surplus - allocated));
    amounts.set(item.fundId, amount); allocated += amount;
  }
  let remainder = Math.max(0, surplus - allocated);
  if (rules.remainderPolicy === "fund" && rules.remainderFundId !== null) {
    const target = rules.destinations.find(item => item.fundId === rules.remainderFundId && !item.paused);
    if (target && (!target.condition || surplus >= target.condition.valueCents)) {
      const balance = balances.get(target.fundId) ?? 0;
      const capLeft = target.capCents === null ? remainder : Math.max(0, target.capCents - (amounts.get(target.fundId) ?? 0));
      const targetLeft = target.targetCents === null ? remainder : Math.max(0, target.targetCents - balance - (amounts.get(target.fundId) ?? 0));
      const extra = Math.min(remainder, capLeft, targetLeft);
      amounts.set(target.fundId, (amounts.get(target.fundId) ?? 0) + extra); allocated += extra; remainder -= extra;
    }
  }
  return { allocations: [...amounts].filter(([, amount]) => amount > 0).map(([fundId, amountCents]) => ({ fund_id: fundId, amount_cents: amountCents })), allocated_cents: allocated, unassigned_cents: remainder };
}

export async function readFinancialDistribution(database: Database, actor: WorkshopActor) {
  requirePermission(actor, false);
  return database.transaction(async client => {
    const result = await client.query<Row>(`SELECT r.id,r.currency,r.name,r.active,r.revision,r.horizon_days,r.reserve_cents,r.remainder_policy,r.remainder_fund_id,r.destinations
      FROM financial_distribution_rules r WHERE r.currency=ANY($1::text[]) ORDER BY r.currency,r.active DESC,r.name`, [currencies]);
    const balancesByCurrency = new Map<Currency, Map<number, number>>();
    const funds = await client.query<Row>(`SELECT f.id,f.name,f.currency,f.target_cents,f.active,COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents FROM financial_funds f
      LEFT JOIN financial_fund_movements m ON m.fund_id=f.id WHERE f.scope='business' GROUP BY f.id ORDER BY f.currency,f.name`);
    for (const code of currencies) balancesByCurrency.set(code, await fundBalances(client, code));
    const byCurrency: Array<Awaited<ReturnType<typeof snapshot>> & { rules: Rules | null; scenarios: Rules[]; simulation: ReturnType<typeof simulate>; preset: { applied: false; destinations: typeof preset } }> = [];
    for (const code of currencies) {
      const scenarios = result.rows.filter(row => row.currency === code).map(asRules);
      const activeRules = scenarios.find(item => item.active) ?? null;
      const projection = await snapshot(client, code, activeRules);
      const outcome = !projection.ready ? { allocations: [], allocated_cents: 0, unassigned_cents: 0 }
        : activeRules ? simulate(projection.free_cents, activeRules, balancesByCurrency.get(code)!)
          : { allocations: [], allocated_cents: 0, unassigned_cents: projection.free_cents };
      byCurrency.push({ ...projection, rules: activeRules, scenarios, simulation: outcome, preset: { applied: false as const, destinations: preset } });
    }
    return { scope: "business" as const, currencies: byCurrency, funds: funds.rows.map(row => ({ id: Number(row.id), name: String(row.name), currency: String(row.currency) as Currency, target_cents: row.target_cents == null ? null : Number(row.target_cents), active: Number(row.active), balance_cents: Number(row.balance_cents) })) };
  });
}

async function audit(client: PoolClient, actor: WorkshopActor, entityId: number, action: string, detail: unknown, now: string) {
  await client.query("INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id) VALUES('finance_distribution',$1,$2,$3,$4,$5)", [entityId, action, JSON.stringify(detail), now, actor.id]);
}

async function serializableTransaction<T>(database: Database, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await database.transaction(async client => {
        await client.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
        return operation(client);
      });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
      if (attempt >= 2 || (code !== "40001" && code !== "40P01")) throw error;
    }
  }
}

async function priorRequest(client: PoolClient, key: string, actionType: string, code: Currency, payload: unknown) {
  const prior = await client.query<{ action_type: string; currency: Currency; payload: unknown; result: unknown }>("SELECT action_type,currency,payload,result FROM financial_distribution_requests WHERE request_key=$1", [key]);
  if (!prior.rowCount) return null;
  const row = prior.rows[0], storedPayload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
  if (row.action_type !== actionType || row.currency !== code || canonicalJson(storedPayload) !== canonicalJson(payload)) throw new FinanceDistributionError("La clave ya se usó con otros datos.", 409);
  return typeof row.result === "string" ? JSON.parse(row.result) : row.result;
}

async function saveRules(database: Database, action: Record<string, unknown>, actor: WorkshopActor) {
  requirePermission(actor, true);
  if (action.scope !== "business") throw new FinanceDistributionError("La distribución solo se configura para el negocio.");
  const code = currency(action.currency), name = text(action.name ?? "Principal", "Nombre de alternativa", 80);
  const key = requestKey(action.requestKey), expectedRevision = integer(action.expectedRevision, "Revisión", 0, 2_000_000_000);
  const reserveCents = integer(action.reserveCents, "Colchón", 0, 2_000_000_000), horizonDays = integer(action.horizonDays, "Horizonte", 1, 365);
  const remainderPolicy = action.remainderPolicy;
  if (remainderPolicy !== "unassigned" && remainderPolicy !== "fund") throw new FinanceDistributionError("Elige qué hacer con el remanente.");
  const remainderFundId = remainderPolicy === "fund" ? integer(action.remainderFundId, "Fondo de remanente", 1, 2_000_000_000) : null;
  const destinations = parseDestinations(action.destinations);
  const payload = { scope: "business", currency: code, name, expectedRevision, reserveCents, horizonDays, remainderPolicy, remainderFundId, destinations };
  const now = new Date().toISOString();
  return serializableTransaction(database, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`financial-distribution-request-${key}`]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`financial-distribution-${code}`]);
    const repeated = await priorRequest(client, key, "save", code, payload); if (repeated) return { ...repeated as object, repeated: true };
    const existing = await client.query<Row>("SELECT id,currency,name,active,revision,horizon_days,reserve_cents,remainder_policy,remainder_fund_id,destinations FROM financial_distribution_rules WHERE currency=$1 AND name=$2 FOR UPDATE", [code, name]);
    const currentRevision = existing.rowCount ? Number(existing.rows[0].revision) : 0;
    if (currentRevision !== expectedRevision) throw new FinanceDistributionError("La regla cambió desde que la abriste. Recarga antes de guardar.", 409);
    const fundIds = [...new Set([...destinations.map(item => item.fundId), ...(remainderFundId ? [remainderFundId] : [])])];
    if (fundIds.length) {
      const rows = await client.query<{ id: number; currency: Currency; active: number; scope: string }>("SELECT id,currency,active,scope FROM financial_funds WHERE id=ANY($1::integer[]) ORDER BY id FOR UPDATE", [fundIds]);
      if (rows.rowCount !== fundIds.length || rows.rows.some(row => row.scope !== "business" || row.currency !== code || Number(row.active) !== 1)) throw new FinanceDistributionError("Todos los destinos deben ser fondos activos del negocio en la misma moneda.", 409);
    }
    if (remainderFundId !== null && !destinations.some(item => item.fundId === remainderFundId)) throw new FinanceDistributionError("El fondo de remanente debe estar en los destinos de esta alternativa.");
    const previousActive = await client.query<Row>(`SELECT id,currency,name,active,revision,horizon_days,reserve_cents,remainder_policy,remainder_fund_id,destinations
      FROM financial_distribution_rules WHERE currency=$1 AND active=TRUE AND name<>$2 ORDER BY id FOR UPDATE`, [code, name]);
    for (const row of previousActive.rows) {
      const before = asRules(row), nextRevision = before.revision + 1;
      await client.query("UPDATE financial_distribution_rules SET active=FALSE,revision=$2,updated_at=$3,updated_by_user_id=$4 WHERE id=$1", [before.id, nextRevision, now, actor.id]);
      await audit(client, actor, before.id, "rules_deactivated", { scope: "business", currency: code, before, after: { ...before, active: false, revision: nextRevision } }, now);
    }
    let id: number, revision: number;
    if (existing.rowCount) {
      id = Number(existing.rows[0].id); revision = currentRevision + 1;
      await client.query(`UPDATE financial_distribution_rules SET active=TRUE,revision=$2,horizon_days=$3,reserve_cents=$4,remainder_policy=$5,remainder_fund_id=$6,destinations=$7::jsonb,updated_at=$8,updated_by_user_id=$9 WHERE id=$1`, [id, revision, horizonDays, reserveCents, remainderPolicy, remainderFundId, JSON.stringify(destinations), now, actor.id]);
    } else {
      const inserted = await client.query<{ id: number; revision: number }>(`INSERT INTO financial_distribution_rules(currency,name,active,revision,horizon_days,reserve_cents,remainder_policy,remainder_fund_id,destinations,created_at,updated_at,created_by_user_id,updated_by_user_id)
        VALUES($1,$2,TRUE,1,$3,$4,$5,$6,$7::jsonb,$8,$8,$9,$9) RETURNING id,revision`, [code, name, horizonDays, reserveCents, remainderPolicy, remainderFundId, JSON.stringify(destinations), now, actor.id]);
      id = Number(inserted.rows[0].id); revision = Number(inserted.rows[0].revision);
    }
    const result = { id, name, currency: code, active: true, revision };
    const before = existing.rowCount ? asRules(existing.rows[0]) : null;
    const after = { id, currency: code, name, active: true, revision, horizonDays, reserveCents, remainderPolicy, remainderFundId, destinations };
    await audit(client, actor, id, "rules_saved", { scope: "business", currency: code, before, after }, now);
    await client.query("INSERT INTO financial_distribution_requests(request_key,action_type,currency,expected_revision,payload,result,created_at,created_by_user_id) VALUES($1,'save',$2,$3,$4::jsonb,$5::jsonb,$6,$7)", [key, code, expectedRevision, JSON.stringify(payload), JSON.stringify(result), now, actor.id]);
    return result;
  });
}

async function applyRules(database: Database, action: Record<string, unknown>, actor: WorkshopActor) {
  requirePermission(actor, true);
  if (action.scope !== "business") throw new FinanceDistributionError("La distribución solo se aplica al negocio.");
  if (action.confirmed !== true) throw new FinanceDistributionError("Confirma explícitamente la aplicación.");
  const code = currency(action.currency), key = requestKey(action.requestKey), expectedRevision = integer(action.expectedRevision, "Revisión", 1, 2_000_000_000);
  const payload = { scope: "business", currency: code, expectedRevision, confirmed: true };
  const now = new Date().toISOString();
  await materializeRecurringObligations(database, "business", todayTijuana());
  return serializableTransaction(database, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`financial-distribution-request-${key}`]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`financial-distribution-${code}`]);
    const repeated = await priorRequest(client, key, "apply", code, payload); if (repeated) return { ...repeated as object, repeated: true };
    await client.query("SELECT id FROM financial_debts WHERE scope='business' AND currency=$1 AND status='active' ORDER BY id FOR UPDATE", [code]);
    await client.query("LOCK TABLE financial_accounts IN SHARE MODE");
    await client.query("SELECT id FROM financial_accounts WHERE scope='business' AND active=1 ORDER BY id FOR UPDATE");
    await client.query("LOCK TABLE financial_funds IN SHARE MODE");
    await client.query("SELECT id FROM financial_funds WHERE scope='business' AND currency=$1 ORDER BY id FOR UPDATE", [code]);
    const result = await client.query<Row>("SELECT id,currency,name,active,revision,horizon_days,reserve_cents,remainder_policy,remainder_fund_id,destinations FROM financial_distribution_rules WHERE currency=$1 AND active=TRUE FOR UPDATE", [code]);
    if (!result.rowCount) throw new FinanceDistributionError("Guarda una regla activa antes de aplicar la distribución.", 409);
    const rules = asRules(result.rows[0]);
    if (rules.revision !== expectedRevision) throw new FinanceDistributionError("La regla cambió. Revisa la simulación antes de volver a aplicar.", 409);
    const projection = await snapshot(client, code, rules);
    if (!projection.ready) throw new FinanceDistributionError(`No se puede aplicar: ${projection.reasons.join(" ")}`, 409);
    const balances = await fundBalances(client, code), outcome = simulate(projection.free_cents, rules, balances);
    const funds = await client.query<Row>("SELECT id,name,scope,currency,target_cents,active FROM financial_funds WHERE id=ANY($1::integer[]) ORDER BY id FOR UPDATE", [outcome.allocations.map(item => item.fund_id)]);
    if (funds.rows.length !== outcome.allocations.length || funds.rows.some(row => row.scope !== "business" || row.currency !== code || Number(row.active) !== 1)) throw new FinanceDistributionError("Un destino dejó de estar activo en el negocio. Revisa la regla.", 409);
    const moved = [];
    for (const allocation of outcome.allocations) {
      const fund = funds.rows.find(row => Number(row.id) === allocation.fund_id);
      if (!fund) continue;
      const movement = await client.query<{ id: number }>(`INSERT INTO financial_fund_movements(request_key,fund_id,kind,signed_amount_cents,business_date,description,created_at,created_by_user_id)
        VALUES($1,$2,'contribution',$3,$4,$5,$6,$7) RETURNING id`, [`${key}-${allocation.fund_id}`, allocation.fund_id, allocation.amount_cents, projection.today, `Distribución ${rules.name}: ${String(fund.name)}`.slice(0, 240), now, actor.id]);
      moved.push({ fund_id: allocation.fund_id, movement_id: Number(movement.rows[0].id), amount_cents: allocation.amount_cents });
    }
    const applied = moved.reduce((sum, item) => sum + item.amount_cents, 0);
    const response = { currency: code, revision: rules.revision, applied_cents: applied, unassigned_cents: projection.free_cents - applied, allocations: moved, repeated: false };
    await audit(client, actor, rules.id, "distribution_applied", { ...payload, projection, response }, now);
    await client.query("INSERT INTO financial_distribution_requests(request_key,action_type,currency,expected_revision,payload,result,created_at,created_by_user_id) VALUES($1,'apply',$2,$3,$4::jsonb,$5::jsonb,$6,$7)", [key, code, expectedRevision, JSON.stringify(payload), JSON.stringify(response), now, actor.id]);
    return response;
  });
}

export async function runFinancialDistributionAction(database: Database, action: Record<string, unknown>, actor: WorkshopActor) {
  const selected = action.action;
  if (selected === "saveFinancialDistributionRules") return saveRules(database, action, actor);
  if (selected === "applyFinancialDistribution") return applyRules(database, action, actor);
  throw new FinanceDistributionError("Acción de distribución desconocida.");
}
