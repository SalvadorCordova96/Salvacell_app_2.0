import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import { paymentCursorSchema, paymentListQuerySchema, paymentPageSchema, type PaymentCursor, type PaymentListQuery } from "@/shared/contracts/payments";

type Database = ReturnType<typeof getDatabase>;

export class PaymentListError extends Error {
  constructor(message: string) { super(message); this.name = "PaymentListError"; }
}

function filterHash(query: PaymentListQuery): string {
  return createHash("sha256").update(JSON.stringify([query.query, query.orderId ?? null])).digest("hex");
}

function decodeCursor(raw: string | undefined, query: PaymentListQuery): PaymentCursor | null {
  if (!raw) return null;
  try {
    const parsed = paymentCursorSchema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    if (!parsed.success || parsed.data.filterHash !== filterHash(query)) throw new Error();
    return parsed.data;
  } catch { throw new PaymentListError("El marcador del historial no es válido; actualiza la lista."); }
}

export async function listPayments(database: Database, params: URLSearchParams) {
  const parsed = paymentListQuerySchema.safeParse(Object.fromEntries(params.entries()));
  if (!parsed.success) throw new PaymentListError("Los filtros de cobros no son válidos.");
  const input = parsed.data;
  const cursor = decodeCursor(input.cursor, input);
  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const values: unknown[] = [];
    const search = input.query.replace(/[!%_]/g, char => `!${char}`);
    const searchParam = search ? `%${search}%` : null;
    const folioIdMatch = input.query.match(/(?:^|[^\d])(\d{1,9})$/);
    const folioId = folioIdMatch ? Number(folioIdMatch[1]) : null;
    const searchSql = searchParam
      ? ` AND (p.id::text ILIKE $1 ESCAPE '!' OR p.notes ILIKE $1 ESCAPE '!' OR p.kind ILIKE $1 ESCAPE '!' OR p.method ILIKE $1 ESCAPE '!' OR o.first_name ILIKE $1 ESCAPE '!' OR o.last_name ILIKE $1 ESCAPE '!' OR o.phone ILIKE $1 ESCAPE '!' OR o.brand ILIKE $1 ESCAPE '!' OR o.model ILIKE $1 ESCAPE '!' OR ($2::integer IS NOT NULL AND o.id=$2))`
      : "";
    if (searchParam) values.push(searchParam, folioId);
    const orderFilter = input.orderId ? (values.push(input.orderId), ` AND o.id=$${values.length}`) : "";
    const filter = `FROM payments p JOIN orders o ON o.id=p.order_id WHERE TRUE${searchSql}${orderFilter}`;
    const total = await client.query<{ count: number }>(`SELECT COUNT(*)::integer AS count ${filter}`, values);
    const pageValues = [...values];
    const cursorFilter = cursor ? (pageValues.push(cursor.id), ` AND p.id<$${pageValues.length}`) : "";
    pageValues.push(input.limit + 1);
    const result = await client.query<Record<string, unknown>>(
      `SELECT p.id,p.order_id,p.amount_cents,p.kind,p.method,p.notes,p.created_at,p.voided_at,p.void_reason,o.currency,o.first_name,o.last_name,o.brand,o.model
       ${filter}${cursorFilter} ORDER BY p.id DESC LIMIT $${pageValues.length}`,
      [...pageValues.slice(0, -1), pageValues.at(-1)],
    );
    const hasMore = result.rows.length > input.limit;
    const selected = result.rows.slice(0, input.limit);
    const items = selected.map(row => ({
      id: Number(row.id), orderId: Number(row.order_id), amountCents: Number(row.amount_cents), kind: String(row.kind), method: String(row.method), notes: String(row.notes ?? ""), createdAt: String(row.created_at), currency: row.currency,
      firstName: String(row.first_name ?? ""), lastName: String(row.last_name ?? ""), brand: String(row.brand ?? ""), model: String(row.model ?? ""), voidedAt: row.voided_at == null ? null : String(row.voided_at), voidReason: String(row.void_reason ?? ""),
    }));
    const last = selected.at(-1);
    const next = hasMore && last ? Buffer.from(JSON.stringify({ id: Number(last.id), filterHash: filterHash(input) })).toString("base64url") : null;
    return paymentPageSchema.parse({ items, total: Number(total.rows[0]?.count ?? 0), nextCursor: next });
  });
}
