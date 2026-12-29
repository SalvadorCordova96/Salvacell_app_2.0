import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import {
  customerHistoryCursorSchema,
  customerHistoryPageSchema,
  customerHistoryQuerySchema,
  type CustomerHistoryQuery,
} from "@/shared/contracts/customer-history";

type Database = ReturnType<typeof getDatabase>;

export class CustomerHistoryError extends Error {
  constructor(message: string) { super(message); this.name = "CustomerHistoryError"; }
}

function filterHash(customerId: number, query: CustomerHistoryQuery) {
  return createHash("sha256").update(JSON.stringify([customerId, query.kind])).digest("hex");
}

function decodeCursor(raw: string | undefined, customerId: number, query: CustomerHistoryQuery) {
  if (!raw) return null;
  try {
    const parsed = customerHistoryCursorSchema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    if (!parsed.success || parsed.data.filterHash !== filterHash(customerId, query)) throw new Error();
    return parsed.data;
  } catch { throw new CustomerHistoryError("El marcador del historial no es válido; actualiza la lista."); }
}

export async function listCustomerHistory(database: Database, customerId: number, params: URLSearchParams) {
  const parsed = customerHistoryQuerySchema.safeParse(Object.fromEntries(params.entries()));
  if (!parsed.success) throw new CustomerHistoryError("Los filtros del historial no son válidos.");
  const input = parsed.data;
  const cursor = decodeCursor(input.cursor, customerId, input);
  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const customer = await client.query(`SELECT id FROM customers WHERE id=$1`, [customerId]);
    if (!customer.rowCount) return null;
    const table = input.kind === "orders" ? "orders" : "sales";
    const count = await client.query<{ count: string }>(`SELECT COUNT(*)::integer AS count FROM ${table} WHERE customer_id=$1`, [customerId]);
    const values: unknown[] = [customerId];
    const cursorWhere = cursor ? (values.push(cursor.createdAt, cursor.id), ` AND (created_at,id)<($2::text,$3::integer)`) : "";
    values.push(input.limit + 1);
    const result = input.kind === "orders"
      ? await client.query<Record<string, unknown>>(
        `SELECT o.id,o.created_at,o.first_name,o.last_name,o.phone,o.customer_id,o.brand,o.model,o.problem,o.repair_type,o.currency,
          o.service_cents,o.parts_cents,o.review_cents,o.revision,o.status,o.legacy_order_number,o.promised_date,
          COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)::integer AS total_cents,
          COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id=o.id AND p.voided_at IS NULL),0)::integer AS paid_cents,
          COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id=o.id AND p.kind='anticipo' AND p.voided_at IS NULL),0)::integer AS deposit_cents,
          (COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)-COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id=o.id AND p.voided_at IS NULL),0))::integer AS due_cents,
          COALESCE((SELECT json_agg(r.repair_type ORDER BY r.position,r.id) FROM order_repairs r WHERE r.order_id=o.id), '[]'::json) AS repair_types
         FROM orders o WHERE o.customer_id=$1${cursorWhere} ORDER BY o.created_at DESC,o.id DESC LIMIT $${values.length}`,
        values,
      )
      : await client.query<Record<string, unknown>>(
        `SELECT s.id,s.created_at,s.customer_id,s.total_cents,s.currency,s.voided_at,
          COALESCE((SELECT json_agg(json_build_object('productName',si.product_name,'quantity',si.quantity) ORDER BY si.id) FROM sale_items si WHERE si.sale_id=s.id), '[]'::json) AS items
         FROM sales s WHERE s.customer_id=$1${cursorWhere} ORDER BY s.created_at DESC,s.id DESC LIMIT $${values.length}`,
        values,
      );
    const hasMore = result.rows.length > input.limit;
    const selected = result.rows.slice(0, input.limit);
    const items = selected.map(row => input.kind === "orders" ? ({
      id: Number(row.id), createdAt: String(row.created_at), firstName: String(row.first_name ?? ""), lastName: String(row.last_name ?? ""), phone: String(row.phone ?? ""),
      customerId: Number(row.customer_id), brand: String(row.brand ?? ""), model: String(row.model ?? ""), problem: String(row.problem ?? ""), repairType: String(row.repair_type ?? ""),
      currency: row.currency, serviceCents: Number(row.service_cents), partsCents: Number(row.parts_cents), reviewCents: Number(row.review_cents), revision: Number(row.revision),
      totalCents: Number(row.total_cents), paidCents: Number(row.paid_cents), depositCents: Number(row.deposit_cents), dueCents: Number(row.due_cents), status: row.status,
      legacyOrderNumber: row.legacy_order_number == null ? null : String(row.legacy_order_number), promisedDate: row.promised_date == null ? null : String(row.promised_date),
      repairTypes: Array.isArray(row.repair_types) ? row.repair_types.map(String) : [],
    }) : ({
      id: Number(row.id), customerId: Number(row.customer_id), createdAt: String(row.created_at), totalCents: Number(row.total_cents), currency: row.currency,
      voidedAt: row.voided_at == null ? null : String(row.voided_at), items: Array.isArray(row.items) ? row.items.map((item: Record<string, unknown>) => ({ productName: String(item.productName ?? ""), quantity: Number(item.quantity) })) : [],
    }));
    const last = selected.at(-1);
    const nextCursor = hasMore && last
      ? Buffer.from(JSON.stringify({ createdAt: String(last.created_at), id: Number(last.id), filterHash: filterHash(customerId, input) })).toString("base64url")
      : null;
    return customerHistoryPageSchema.parse({ kind: input.kind, items, total: Number(count.rows[0]?.count ?? 0), nextCursor });
  });
}
