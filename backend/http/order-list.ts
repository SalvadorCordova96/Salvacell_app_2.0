import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import { orderCursorSchema, orderListQuerySchema, orderPageSchema, type OrderCursor, type OrderListQuery, type OrderStatus } from "@/shared/contracts/orders";

type Database = ReturnType<typeof getDatabase>;
const statuses: OrderStatus[] = ["nueva", "proceso", "esperando_refaccion", "terminada", "entregada", "cancelada"];
const totalSql = "COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)";
const paidSql = "COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id=o.id AND p.voided_at IS NULL),0)";

export class OrderListError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "OrderListError"; }
}

function filterHash(query: OrderListQuery): string {
  return createHash("sha256").update(JSON.stringify([query.query, query.status ?? null, query.dueOnly, query.sort, query.direction])).digest("hex");
}

function decodeCursor(raw: string | undefined, query: OrderListQuery): OrderCursor | null {
  if (!raw) return null;
  try {
    const parsed = orderCursorSchema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    if (!parsed.success || parsed.data.sort !== query.sort || parsed.data.direction !== query.direction || parsed.data.filterHash !== filterHash(query)) throw new Error();
    return parsed.data;
  } catch { throw new OrderListError("El marcador de página no es válido; actualiza la lista."); }
}

function encodeCursor(cursor: OrderCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export async function listOrders(database: Database, params: URLSearchParams) {
  const parsed = orderListQuerySchema.safeParse(Object.fromEntries(params.entries()));
  if (!parsed.success) throw new OrderListError("Los filtros de órdenes no son válidos.");
  const input = parsed.data;
  const cursor = decodeCursor(input.cursor, input);
  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const values: unknown[] = [];
    const search = input.query.replace(/[!%_]/g, (char) => `!${char}`);
    const searchParam = search ? `%${search}%` : null;
    const folioIdMatch = input.query.match(/(?:^|[^\d])(\d{1,9})$/);
    const folioId = folioIdMatch ? Number(folioIdMatch[1]) : null;
    if (searchParam) values.push(searchParam, folioId);
    const searchSql = searchParam
      ? ` AND (first_name ILIKE $1 ESCAPE '!' OR last_name ILIKE $1 ESCAPE '!' OR phone ILIKE $1 ESCAPE '!' OR brand ILIKE $1 ESCAPE '!' OR model ILIKE $1 ESCAPE '!' OR problem ILIKE $1 ESCAPE '!' OR repair_type ILIKE $1 ESCAPE '!' OR COALESCE(legacy_order_number,'') ILIKE $1 ESCAPE '!' OR id::text ILIKE $1 ESCAPE '!' OR ($2::integer IS NOT NULL AND id=$2))`
      : "";
    const base = `SELECT o.id,o.created_at,o.updated_at,o.first_name,o.last_name,o.phone,o.customer_id,o.brand,o.model,o.problem,o.repair_type,o.currency,
        o.service_cents,o.parts_cents,o.review_cents,o.revision,o.status,o.legacy_order_number,o.promised_date,
        ${totalSql} AS total_cents,${paidSql} AS paid_cents,
        COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id=o.id AND p.kind='anticipo' AND p.voided_at IS NULL),0) AS deposit_cents
      FROM orders o`;
    const filtered = `WITH base AS (
      ${base}
    ), searched AS (SELECT *,total_cents-paid_cents AS due_cents FROM base WHERE TRUE${searchSql})`;
    const counts = await client.query<{ status: OrderStatus; count: number }>(
      `${filtered} SELECT status,COUNT(*)::integer AS count FROM searched WHERE NOT $${values.length + 1}::boolean OR due_cents>0 GROUP BY status`, [...values, input.dueOnly],
    );
    const pageValues = [...values];
    const cursorSql = cursor ? (() => {
      const direction = input.direction === "asc" ? ">" : "<";
      if (input.sort === "client") {
        pageValues.push(cursor.value, cursor.secondValue ?? "", cursor.id);
        const start = pageValues.length - 2;
        return ` AND (LOWER(last_name),LOWER(first_name),id) ${direction} ($${start},$${start + 1},$${start + 2})`;
      }
      const expression = input.sort === "date" ? "created_at" : input.sort === "due" ? "due_cents" : "status";
      pageValues.push(cursor.value, cursor.id);
      const start = pageValues.length - 1;
      return ` AND (${expression},id) ${direction} ($${start},$${start + 1})`;
    })() : "";
    const actualStatus = input.status ? (pageValues.push(input.status), ` AND status=$${pageValues.length}`) : "";
    const orderBy = input.sort === "client"
      ? `LOWER(last_name) ${input.direction},LOWER(first_name) ${input.direction},id ${input.direction}`
      : `${input.sort === "date" ? "created_at" : input.sort === "due" ? "due_cents" : "status"} ${input.direction},id ${input.direction}`;
    pageValues.push(input.limit + 1);
    const rows = await client.query<Record<string, unknown>>(
      `${filtered} SELECT * FROM searched WHERE (NOT $${pageValues.length}::boolean OR due_cents>0)${cursorSql}${actualStatus} ORDER BY ${orderBy} LIMIT $${pageValues.length + 1}`,
      [...pageValues.slice(0, -1), input.dueOnly, pageValues.at(-1)],
    );
    const hasMore = rows.rows.length > input.limit;
    const selected = rows.rows.slice(0, input.limit);
    const countMap = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<OrderStatus, number>;
    for (const row of counts.rows) countMap[row.status] = Number(row.count);
    const items = selected.map((row) => ({
      id: Number(row.id), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
      firstName: String(row.first_name ?? ""), lastName: String(row.last_name ?? ""), phone: String(row.phone ?? ""),
      customerId: row.customer_id == null ? null : Number(row.customer_id), brand: String(row.brand ?? ""), model: String(row.model ?? ""),
      problem: String(row.problem ?? ""), repairType: String(row.repair_type ?? ""), currency: row.currency, serviceCents: Number(row.service_cents),
      partsCents: Number(row.parts_cents), reviewCents: Number(row.review_cents), revision: Number(row.revision), totalCents: Number(row.total_cents),
      paidCents: Number(row.paid_cents), depositCents: Number(row.deposit_cents), dueCents: Number(row.due_cents), status: row.status,
      legacyOrderNumber: row.legacy_order_number == null ? null : String(row.legacy_order_number), promisedDate: row.promised_date == null ? null : String(row.promised_date),
    }));
    const last = selected.at(-1);
    const next = hasMore && last ? input.sort === "client"
      ? { sort: input.sort, direction: input.direction, filterHash: filterHash(input), id: Number(last.id), value: String(last.last_name ?? "").toLocaleLowerCase(), secondValue: String(last.first_name ?? "").toLocaleLowerCase() }
      : { sort: input.sort, direction: input.direction, filterHash: filterHash(input), id: Number(last.id), value: input.sort === "due" ? Number(last.due_cents) : input.sort === "date" ? String(last.created_at) : String(last.status) }
      : null;
    return orderPageSchema.parse({ items, total: input.status ? countMap[input.status] : statuses.reduce((sum, status) => sum + countMap[status], 0), statusCounts: countMap, nextCursor: next ? encodeCursor(next) : null });
  });
}

export async function getOrderDueSummary(database: Database) {
  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await client.query<{ currency: "MXN" | "USD"; amount_cents: number; order_count: number }>(
      `WITH balances AS (
        SELECT o.currency,(COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)-COALESCE(SUM(p.amount_cents) FILTER (WHERE p.voided_at IS NULL),0))::integer AS due_cents
        FROM orders o LEFT JOIN payments p ON p.order_id=o.id GROUP BY o.id
      )
      SELECT currency,COALESCE(SUM(due_cents),0)::integer AS amount_cents,COUNT(*) FILTER (WHERE due_cents>0)::integer AS order_count
      FROM balances GROUP BY currency`,
    );
    const summary = { MXN: { amountCents: 0, orderCount: 0 }, USD: { amountCents: 0, orderCount: 0 } };
    for (const row of result.rows) summary[row.currency] = { amountCents: Number(row.amount_cents), orderCount: Number(row.order_count) };
    return summary;
  });
}
