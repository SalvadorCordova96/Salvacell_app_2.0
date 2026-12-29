import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";
import { homeSummarySchema } from "@/shared/contracts/home";

type Database = ReturnType<typeof getDatabase>;
type Permissions = readonly string[];
type Currency = "MXN" | "USD";

export async function getHomeSummary(database: Database, permissions: Permissions) {
  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const settingsResult = await client.query<{ timezone: string; overdue_days: number; low_stock_threshold: number }>(
      "SELECT timezone,overdue_days,low_stock_threshold FROM settings WHERE id=1",
    );
    const settings = settingsResult.rows[0] ?? { timezone: "America/Tijuana", overdue_days: 15, low_stock_threshold: 3 };
    const timezone = settings.timezone;
    const canOrders = canReadData("orders", permissions);
    const canParts = canReadData("parts", permissions);
    const canInventory = canReadData("inventory", permissions);
    const canPayments = canReadData("payments", permissions);
    const canPos = canReadData("pos", permissions);

    const orders = { readyCount: 0, readyDueMxn: 0, readyDueUsd: 0, overdueCount: 0, agedDebtCount: 0, todayCount: 0, urgent: [] as Array<{ id: number; createdAt: string; firstName: string; lastName: string; phone: string; brand: string; model: string; currency: Currency; dueCents: number; status: string; promisedDate: string | null }> };
    if (canOrders) {
      const totals = await client.query<{ ready_count: number; ready_due_mxn: number; ready_due_usd: number; overdue_count: number; aged_debt_count: number; today_count: number }>(
        `WITH order_balances AS (
          SELECT o.id,o.created_at,o.currency,o.status,o.promised_date,
            (COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)-COALESCE(SUM(p.amount_cents) FILTER (WHERE p.voided_at IS NULL),0))::integer AS due_cents
          FROM orders o LEFT JOIN payments p ON p.order_id=o.id GROUP BY o.id
        )
        SELECT
          COUNT(*) FILTER (WHERE status='terminada')::integer AS ready_count,
          COALESCE(SUM(due_cents) FILTER (WHERE status='terminada' AND currency='MXN'),0)::integer AS ready_due_mxn,
          COALESCE(SUM(due_cents) FILTER (WHERE status='terminada' AND currency='USD'),0)::integer AS ready_due_usd,
          COUNT(*) FILTER (WHERE promised_date IS NOT NULL AND promised_date::date<(now() AT TIME ZONE $1)::date AND status NOT IN ('entregada','cancelada'))::integer AS overdue_count,
          COUNT(*) FILTER (WHERE due_cents>0 AND created_at::timestamptz < now()-make_interval(days => $2))::integer AS aged_debt_count,
          COUNT(*) FILTER (WHERE (created_at::timestamptz AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date)::integer AS today_count
        FROM order_balances`, [timezone, settings.overdue_days],
      );
      const row = totals.rows[0];
      if (row) Object.assign(orders, { readyCount: Number(row.ready_count), readyDueMxn: Number(row.ready_due_mxn), readyDueUsd: Number(row.ready_due_usd), overdueCount: Number(row.overdue_count), agedDebtCount: Number(row.aged_debt_count), todayCount: Number(row.today_count) });
      const urgent = await client.query<Record<string, unknown>>(
        `SELECT o.id,o.created_at,o.first_name,o.last_name,o.phone,o.brand,o.model,o.currency,
          (COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)-COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id=o.id AND p.voided_at IS NULL),0))::integer AS due_cents,
          o.status,o.promised_date,
          (o.promised_date IS NOT NULL AND o.promised_date::date<(now() AT TIME ZONE $1)::date) AS is_overdue
         FROM orders o WHERE o.status NOT IN ('entregada','cancelada')
         ORDER BY is_overdue DESC,o.promised_date ASC NULLS LAST,o.created_at ASC,o.id ASC LIMIT 8`, [timezone],
      );
      orders.urgent = urgent.rows.map(row => ({ id: Number(row.id), createdAt: String(row.created_at), firstName: String(row.first_name ?? ""), lastName: String(row.last_name ?? ""), phone: String(row.phone ?? ""), brand: String(row.brand ?? ""), model: String(row.model ?? ""), currency: row.currency as Currency, dueCents: Number(row.due_cents), status: String(row.status), promisedDate: row.promised_date == null ? null : String(row.promised_date) }));
    }

    const pendingParts = canParts ? Number((await client.query<{ count: number }>("SELECT COUNT(*)::integer AS count FROM part_requests WHERE status IN ('por_verificar','no_disponible')")).rows[0]?.count ?? 0) : 0;
    const lowStock = canInventory ? Number((await client.query<{ count: number }>("SELECT COUNT(*)::integer AS count FROM products WHERE active=1 AND stock IS NOT NULL AND stock<= $1", [settings.low_stock_threshold])).rows[0]?.count ?? 0) : 0;
    const todayPayments = { MXN: { amountCents: 0, count: 0 }, USD: { amountCents: 0, count: 0 } };
    if (canPayments) {
      const result = await client.query<{ currency: Currency; amount: number; count: number }>(
        `SELECT o.currency,COALESCE(SUM(p.amount_cents),0)::integer AS amount,COUNT(*)::integer AS count
         FROM payments p JOIN orders o ON o.id=p.order_id
         WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico' AND (p.created_at::timestamptz AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date
         GROUP BY o.currency`, [timezone],
      );
      for (const row of result.rows) todayPayments[row.currency] = { amountCents: Number(row.amount), count: Number(row.count) };
    }
    const todaySales = { MXN: { amountCents: 0, count: 0 }, USD: { amountCents: 0, count: 0 } };
    if (canPos) {
      const result = await client.query<{ currency: Currency; amount: number; count: number }>(
        `SELECT currency,COALESCE(SUM(GREATEST(total_cents-order_payment_cents,0)),0)::integer AS amount,COUNT(*)::integer AS count
         FROM sales WHERE voided_at IS NULL AND (created_at::timestamptz AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date GROUP BY currency`, [timezone],
      );
      for (const row of result.rows) todaySales[row.currency] = { amountCents: Number(row.amount), count: Number(row.count) };
    }
    return homeSummarySchema.parse({ settings: { timezone, overdueDays: Number(settings.overdue_days), lowStockThreshold: Number(settings.low_stock_threshold) }, orders, pendingParts, lowStock, todayPayments, todaySales });
  });
}
