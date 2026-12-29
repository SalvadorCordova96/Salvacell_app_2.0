import type { PoolClient } from "pg";

type Scope = "business" | "personal";
type Currency = "MXN" | "USD";

const currencies = new Set<Currency>(["MXN", "USD"]);
const scopes = new Set<Scope>(["business", "personal"]);
export const frequencies = new Set(["daily", "weekly", "every_n_weeks", "every_15_days", "twice_monthly", "monthly", "bimonthly", "quarterly", "annual", "custom"]);

export class FinanceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "FinanceError"; }
}


export function text(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== "string") throw new FinanceError(`${label} no es válido.`);
  const result = value.trim();
  if ((required && !result) || result.length > max) throw new FinanceError(`${label} no es válido.`);
  return result;
}

export function positiveId(value: unknown, label: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new FinanceError(`${label} no es válido.`);
  return result;
}

export function amountCents(value: unknown, label = "Importe", allowZero = false): number {
  const input = String(value ?? "").trim();
  if (allowZero && input === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(input)) throw new FinanceError(`${label}: escribe un importe con hasta dos decimales.`);
  const cents = Math.round(Number(input) * 100);
  if (!Number.isSafeInteger(cents) || cents > 2_000_000_000 || (allowZero ? cents < 0 : cents <= 0)) {
    throw new FinanceError(`${label} fuera de rango.`);
  }
  return cents;
}

export function financialDebtInitialBalanceCents(initialBalance: unknown, principal: unknown): number {
  const value = initialBalance === undefined || initialBalance === "" ? principal : initialBalance;
  return amountCents(value, "Saldo inicial", true);
}

export function date(value: unknown, label: string): string {
  const result = text(value, label, 10, true);
  const parsed = new Date(`${result}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    throw new FinanceError(`${label}: usa una fecha válida.`);
  }
  return result;
}

export function requestKey(value: unknown): string {
  const result = text(value, "Clave de operación", 100, true);
  if (!/^[A-Za-z0-9-]{8,100}$/.test(result)) throw new FinanceError("La clave de operación no es válida.");
  return result;
}

export function scope(value: unknown): Scope {
  if (!scopes.has(value as Scope)) throw new FinanceError("Selecciona el área del negocio o personal.");
  return value as Scope;
}

export function currency(value: unknown): Currency {
  if (!currencies.has(value as Currency)) throw new FinanceError("Selecciona una moneda válida.");
  return value as Currency;
}


export async function audit(client: PoolClient, actorId: number, entity: string, entityId: number, action: string, detail: unknown, now: string) {
  await client.query(`INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)`,
    [`finance_${entity}`, entityId, action, JSON.stringify(detail), now, actorId]);
}

export async function existingRequest(client: PoolClient, key: string, expected: { accountId?: number; kind?: string; signedAmountCents?: number; debtId?: number }) {
  const result = await client.query<{ id: number; account_id: number; kind: string; signed_amount_cents: number; debt_id: number | null }>(
    "SELECT id,account_id,kind,signed_amount_cents,debt_id FROM financial_movements WHERE request_key=$1", [key]);
  const row = result.rows[0];
  if (!row) return null;
  if ((expected.accountId !== undefined && Number(row.account_id) !== expected.accountId)
      || (expected.kind !== undefined && row.kind !== expected.kind)
      || (expected.signedAmountCents !== undefined && Number(row.signed_amount_cents) !== expected.signedAmountCents)
      || (expected.debtId !== undefined && Number(row.debt_id) !== expected.debtId)) {
    throw new FinanceError("La clave de operación ya se usó con otros datos.", 409);
  }
  return Number(row.id);
}

export function nowString() { return new Date().toISOString(); }
