import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";

type Database = ReturnType<typeof getDatabase>;
type Currency = "MXN" | "USD";
type Method = string;

const currencies: Currency[] = ["MXN", "USD"];

export class CashSummaryError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "CashSummaryError";
  }
}

function validDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new CashSummaryError("Selecciona una fecha válida para Caja.");
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new CashSummaryError("Selecciona una fecha válida para Caja.");
  }
  return value;
}

export async function getCashSummary(database: Database, requestedDate: unknown, requestedOffset: unknown = 0) {
  const businessDate = validDate(requestedDate);
  const parsedOffset = Number(requestedOffset);
  if (!Number.isSafeInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > 1_000_000) {
    throw new CashSummaryError("La página del historial no es válida.");
  }

  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const settings = await client.query<{ timezone: string }>("SELECT timezone FROM settings WHERE id=1");
    const timezone = settings.rows[0]?.timezone || "America/Tijuana";
    const today = await client.query<{ today: string }>(
      "SELECT (now() AT TIME ZONE $1)::date::text AS today", [timezone],
    );
    if (businessDate > today.rows[0].today) throw new CashSummaryError("No puedes consultar una fecha futura.", 422);

    const totals = await client.query<{
      currency: Currency;
      method: Method;
      incoming: number;
      outgoing: number;
      count: number;
    }>(
      `WITH movements AS (
         SELECT p.amount_cents AS signed_cents,o.currency,p.method,p.created_at FROM payments p
           JOIN orders o ON o.id=p.order_id WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico'
         UNION ALL
         SELECT GREATEST(s.total_cents-s.order_payment_cents,0),s.currency,s.method,s.created_at
           FROM sales s WHERE s.voided_at IS NULL
         UNION ALL
         SELECT -r.amount_cents,r.currency,r.method,r.created_at
           FROM order_resolutions r WHERE r.kind='refund' AND r.method IS NOT NULL
         UNION ALL
         SELECT -sp.amount_cents,po.currency,sp.method,sp.created_at
           FROM supplier_payments sp JOIN purchase_orders po ON po.id=sp.purchase_order_id WHERE sp.voided_at IS NULL
         UNION ALL
         SELECT -co.amount_cents,co.currency,co.method,co.created_at
           FROM cash_outflows co WHERE co.voided_at IS NULL
       )
       SELECT currency,method,
         COALESCE(SUM(signed_cents) FILTER (WHERE signed_cents>0),0)::integer AS incoming,
         COALESCE(-SUM(signed_cents) FILTER (WHERE signed_cents<0),0)::integer AS outgoing,
         COUNT(*)::integer AS count
       FROM movements
       WHERE (created_at::timestamptz AT TIME ZONE $1)::date=$2::date
       GROUP BY currency,method`, [timezone, businessDate],
    );

    const rows = currencies.map(currency => {
      const byMethod = totals.rows.filter(row => row.currency === currency)
        .map(value => ({ method: value.method, incoming: Number(value.incoming), outgoing: Number(value.outgoing), net: Number(value.incoming) - Number(value.outgoing), count: Number(value.count) }));
      const incoming = byMethod.reduce((sum, item) => sum + item.incoming, 0);
      const outgoing = byMethod.reduce((sum, item) => sum + item.outgoing, 0);
      return { currency, methods: byMethod, total: incoming - outgoing, incoming, outgoing, count: byMethod.reduce((sum, item) => sum + item.count, 0) };
    });

    const details = await client.query<{
      movement_id: string;
      created_at: string;
      label: string;
      method: Method;
      currency: Currency;
      amount_cents: number;
      total_count: number;
    }>(
      `WITH movements AS (
         SELECT 'refund:'||r.id::text AS movement_id,r.created_at,'Devolución de orden'::text AS label,r.method,r.currency,r.amount_cents
           FROM order_resolutions r WHERE r.kind='refund' AND r.method IS NOT NULL
         UNION ALL
         SELECT 'supplier_payment:'||sp.id::text,sp.created_at,'Pago a proveedor',sp.method,po.currency,sp.amount_cents
           FROM supplier_payments sp JOIN purchase_orders po ON po.id=sp.purchase_order_id
           WHERE sp.voided_at IS NULL
         UNION ALL
         SELECT 'cash_outflow:'||co.id::text,co.created_at,
           CASE WHEN co.kind='retiro_propietario' THEN 'Retiro: '||co.label ELSE 'Gasto: '||co.label END,
           co.method,co.currency,co.amount_cents FROM cash_outflows co WHERE co.voided_at IS NULL
       ), dated AS (
         SELECT movement_id,created_at,label,method,currency,amount_cents,COUNT(*) OVER() AS total_count
         FROM movements WHERE (created_at::timestamptz AT TIME ZONE $1)::date=$2::date
       )
       SELECT * FROM dated ORDER BY created_at DESC,movement_id DESC LIMIT 100 OFFSET $3`,
      [timezone, businessDate, parsedOffset],
    );
    const totalCount = Number(details.rows[0]?.total_count ?? parsedOffset);
    return {
      businessDate,
      timezone,
      rows,
      movements: details.rows.map(row => ({
        id: row.movement_id,
        createdAt: row.created_at,
        label: row.label,
        method: row.method,
        currency: row.currency,
        amount: Number(row.amount_cents),
      })),
      nextOffset: parsedOffset + details.rows.length < totalCount ? parsedOffset + details.rows.length : null,
    };
  });
}
