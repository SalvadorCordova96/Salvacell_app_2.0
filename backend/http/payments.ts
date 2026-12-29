import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";

type Database = ReturnType<typeof getDatabase>;
type Action = Record<string, unknown>;
type Method = string;

export class PaymentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "PaymentError";
  }
}

function id(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new PaymentError("Identificador inválido.");
  return parsed;
}

function amountCents(value: unknown): number {
  const input = String(value ?? "");
  if (!/^\d+(\.\d{1,2})?$/.test(input)) throw new PaymentError("Pago: usa un importe positivo con hasta dos decimales.");
  const cents = Math.round(Number(input) * 100);
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 100_000_000) {
    throw new PaymentError("El pago debe ser mayor que cero y estar dentro del rango permitido.");
  }
  return cents;
}

function operationKey(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 100 || !/^[a-zA-Z0-9-]{8,100}$/.test(value.trim())) {
    throw new PaymentError("Operación inválida.");
  }
  return value.trim();
}

function method(value: unknown): Method {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw new PaymentError("Método de pago inválido.");
  return value;
}

function text(value: unknown, label: string, maximum: number, required = false): string {
  if (typeof value !== "string") {
    if (required) throw new PaymentError(`Falta ${label}.`);
    return "";
  }
  const result = value.trim();
  if (required && !result) throw new PaymentError(`Falta ${label}.`);
  if (result.length > maximum) throw new PaymentError(`${label}: máximo ${maximum} caracteres.`);
  return result;
}

type PaymentIntent = { orderId: number; amountCents: number; method: Method; notes: string };
type ExistingPayment = { order_id: number; amount_cents: number; kind: string; method: string; notes: string };

function matchesIntent(row: ExistingPayment | undefined, intent: PaymentIntent): boolean {
  return !!row
    && Number(row.order_id) === intent.orderId
    && Number(row.amount_cents) === intent.amountCents
    && row.kind === "pago"
    && row.method === intent.method
    && row.notes === intent.notes;
}

async function findPayment(client: PoolClient, requestKey: string): Promise<ExistingPayment | undefined> {
  const result = await client.query<ExistingPayment>(
    "SELECT order_id,amount_cents,kind,method,notes FROM payments WHERE request_key=$1",
    [requestKey],
  );
  return result.rows[0];
}

async function recordPayment(database: Database, action: Action, now: string): Promise<number> {
  const intent: PaymentIntent = {
    orderId: id(action.id),
    amountCents: amountCents(action.amount),
    method: method(action.method),
    notes: text(action.notes, "nota del pago", 1_000),
  };
  const requestKey = operationKey(action.requestKey);

  return database.transaction(async (client: PoolClient) => {
    const prior = await findPayment(client, requestKey);
    if (prior) {
      if (!matchesIntent(prior, intent)) throw new PaymentError("El identificador de operación ya se usó con otros datos.", 409);
      return intent.orderId;
    }

    const order = await client.query<{ id: number; service_cents: number; parts_cents: number; review_cents: number; customer_total_cents: number | null }>(
      "SELECT id,service_cents,parts_cents,review_cents,customer_total_cents FROM orders WHERE id=$1 FOR UPDATE",
      [intent.orderId],
    );
    if (!order.rowCount) throw new PaymentError("El pago supera el adeudo actual o la orden no existe. Actualiza la lista.", 409);

    const afterLock = await findPayment(client, requestKey);
    if (afterLock) {
      if (!matchesIntent(afterLock, intent)) throw new PaymentError("El identificador de operación ya se usó con otros datos.", 409);
      return intent.orderId;
    }

    const paid = await client.query<{ paid_cents: number }>(
      "SELECT COALESCE(SUM(amount_cents),0)::integer AS paid_cents FROM payments WHERE order_id=$1 AND voided_at IS NULL",
      [intent.orderId],
    );
    const row = order.rows[0];
    const allowedMethod = await client.query("SELECT 1 FROM payment_methods WHERE key=$1 AND active=1", [intent.method]);
    if (!allowedMethod.rowCount) throw new PaymentError("Ese método de pago ya no está disponible.", 409);
    const agreedTotal = row.customer_total_cents === null ? Number(row.service_cents) + Number(row.parts_cents) + Number(row.review_cents) : Number(row.customer_total_cents);
    const due = agreedTotal - Number(paid.rows[0]?.paid_cents ?? 0);
    if (intent.amountCents > due) throw new PaymentError("El pago supera el adeudo actual o la orden no existe. Actualiza la lista.", 409);

    const inserted = await client.query(
      `INSERT INTO payments (request_key,order_id,amount_cents,kind,method,notes,created_at)
       VALUES ($1,$2,$3,'pago',$4,$5,$6) ON CONFLICT(request_key) DO NOTHING RETURNING id`,
      [requestKey, intent.orderId, intent.amountCents, intent.method, intent.notes, now],
    );
    if (!inserted.rowCount) {
      const raced = await findPayment(client, requestKey);
      if (!matchesIntent(raced, intent)) throw new PaymentError("El identificador de operación ya se usó con otros datos.", 409);
    }
    return intent.orderId;
  });
}

async function voidPayment(database: Database, action: Action, now: string, actorId: number | null): Promise<number> {
  const paymentId = id(action.id);
  const reason = text(action.reason, "motivo de anulación", 500, true);

  return database.transaction(async (client: PoolClient) => {
    const current = await client.query<{ id: number; kind: string; voided_at: string | null }>(
      "SELECT id,kind,voided_at FROM payments WHERE id=$1 FOR UPDATE",
      [paymentId],
    );
    if (!current.rowCount) throw new PaymentError("El pago no existe.", 404);
    if (current.rows[0].kind === "ajuste_historico") throw new PaymentError("Las liquidaciones históricas no se pueden anular.");
    if (current.rows[0].voided_at) throw new PaymentError("El pago ya está anulado.", 409);

    const updated = await client.query(
      "UPDATE payments SET voided_at=$1,void_reason=$2 WHERE id=$3 AND voided_at IS NULL RETURNING id",
      [now, reason, paymentId],
    );
    if (!updated.rowCount) throw new PaymentError("El pago cambió. Actualiza antes de continuar.", 409);
    await client.query(
      `INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
       VALUES ('payment',$1,'void',$2,$3,$4)`,
      [paymentId, reason, now, actorId],
    );
    return paymentId;
  });
}

export async function runPaymentAction(database: Database, action: Action, now: string, actorId: number | null): Promise<number> {
  if (action.action === "payment") return recordPayment(database, action, now);
  if (action.action === "voidPayment") return voidPayment(database, action, now, actorId);
  throw new PaymentError("Operación de cobro inválida.");
}
