import type { PoolClient } from "pg";

export type FinanceAnalysisPeriod = "month" | "year" | "all";

function periodStart(period: FinanceAnalysisPeriod, today: string): string | null {
  if (period === "all") return null;
  if (period === "year") return `${today.slice(0, 4)}-01-01`;
  return `${today.slice(0, 7)}-01`;
}

export async function readFinanceAnalysis(client: PoolClient, period: FinanceAnalysisPeriod, today: string) {
  const start = periodStart(period, today);
  const movementRows = await client.query(
    `SELECT m.currency,
       COALESCE(SUM(m.signed_amount_cents) FILTER (
         WHERE (CASE WHEN m.reverses_movement_id IS NULL THEN m.signed_amount_cents ELSE -m.signed_amount_cents END)>0
           AND COALESCE(original.kind,m.kind) NOT IN ('financing_received','transfer_in','reserve_release','opening_balance','adjustment','owner_withdrawal')
       ),0)::integer AS operating_in_cents,
       (COALESCE(-SUM(m.signed_amount_cents) FILTER (
         WHERE (CASE WHEN m.reverses_movement_id IS NULL THEN m.signed_amount_cents ELSE -m.signed_amount_cents END)<0
           AND COALESCE(original.kind,m.kind) NOT IN ('transfer_out','reserve','inventory_purchase','debt_principal_payment','opening_balance','adjustment','owner_withdrawal')
       ),0)
         + COALESCE(SUM(dp.interest_cents) FILTER (WHERE m.kind='debt_principal_payment'),0)
         + COALESCE(SUM(dp.fee_cents) FILTER (WHERE m.kind='debt_principal_payment'),0))::integer AS operating_out_cents,
       COALESCE(SUM(dp.interest_cents) FILTER (WHERE m.kind='debt_principal_payment'),0)::integer AS debt_interest_out_cents,
       COALESCE(SUM(dp.fee_cents) FILTER (WHERE m.kind='debt_principal_payment'),0)::integer AS debt_fee_out_cents,
       COUNT(*)::integer AS movement_count
     FROM financial_movements m
     LEFT JOIN financial_movements original ON original.id=m.reverses_movement_id
     LEFT JOIN financial_debt_payments dp ON dp.movement_id=m.id
     WHERE m.scope='business' AND ($1::date IS NULL OR m.business_date >= $1::date) AND m.business_date <= $2::date
     GROUP BY m.currency ORDER BY m.currency`, [start, today]);
  const repairRows = await client.query(
    `WITH repair_cash_events AS (
       SELECT o.currency,p.order_id,p.created_at,p.amount_cents::bigint AS signed_amount_cents
       FROM payments p JOIN orders o ON o.id=p.order_id
       WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico'
       UNION ALL
       SELECT o.currency,r.order_id,r.created_at,-r.amount_cents::bigint AS signed_amount_cents
       FROM order_resolutions r JOIN orders o ON o.id=r.order_id
       WHERE r.kind='refund'
     ), period_collected AS (
       SELECT currency,COALESCE(SUM(signed_amount_cents),0)::integer AS collected_cents
       FROM repair_cash_events
       WHERE ($1::date IS NULL OR (created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date >= $1::date)
         AND (created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date <= $2::date
       GROUP BY currency
     ), lifetime_collected AS (
       SELECT order_id,COALESCE(SUM(signed_amount_cents),0)::integer AS net_collected_cents
       FROM repair_cash_events GROUP BY order_id
     ), repair_costs AS (
       SELECT r.order_id, COUNT(*)::integer AS line_count,
         COUNT(*) FILTER (WHERE r.part_cost_cents IS NOT NULL AND r.customer_total_cents IS NOT NULL)::integer AS known_cost_lines,
         COALESCE(SUM(r.part_cost_cents),0)::integer AS known_cost_cents,
         COALESCE(SUM(r.customer_total_cents) FILTER (WHERE r.part_cost_cents IS NOT NULL AND r.customer_total_cents IS NOT NULL),0)::integer AS known_agreed_cents
       FROM order_repairs r GROUP BY r.order_id
     ), repair_cohort AS (
       SELECT o.id,o.currency,COALESCE(rc.line_count,0)::integer AS line_count,
         COALESCE(rc.known_cost_lines,0)::integer AS known_cost_lines,
         COALESCE(rc.known_cost_cents,0)::integer AS known_cost_cents,
         COALESCE(rc.known_agreed_cents,0)::integer AS known_agreed_cents,
         COALESCE(l.net_collected_cents,0)::integer AS net_collected_cents
       FROM orders o LEFT JOIN repair_costs rc ON rc.order_id=o.id
       LEFT JOIN lifetime_collected l ON l.order_id=o.id
       WHERE o.status<>'cancelada'
         AND ($1::date IS NULL OR (o.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date >= $1::date)
         AND (o.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date <= $2::date
     ), cohort_summary AS (
       SELECT currency,COUNT(*)::integer AS order_count,
         COALESCE(SUM(known_cost_cents),0)::integer AS known_cost_cents,
         COALESCE(SUM(known_agreed_cents-known_cost_cents) FILTER (WHERE line_count>0 AND known_cost_lines=line_count),0)::integer AS gross_profit_fully_costed_cents,
         COUNT(*) FILTER (WHERE line_count>0 AND known_cost_lines<line_count)::integer AS orders_with_unknown_cost,
         COUNT(*) FILTER (WHERE line_count>0 AND known_cost_lines=line_count)::integer AS orders_with_known_cost
       FROM repair_cohort GROUP BY currency
     )
     SELECT COALESCE(pc.currency,cs.currency) AS currency,
       COALESCE(cs.order_count,0)::integer AS order_count,
       COALESCE(pc.collected_cents,0)::integer AS collected_cents,
       COALESCE(cs.known_cost_cents,0)::integer AS known_cost_cents,
       COALESCE(cs.gross_profit_fully_costed_cents,0)::integer AS gross_profit_fully_costed_cents,
       COALESCE(cs.orders_with_unknown_cost,0)::integer AS orders_with_unknown_cost,
       COALESCE(cs.orders_with_known_cost,0)::integer AS orders_with_known_cost
     FROM period_collected pc FULL OUTER JOIN cohort_summary cs USING(currency)
     ORDER BY currency`, [start, today]);
  const repairDetailRows = await client.query(
    `WITH lifetime_collected AS (
       SELECT order_id,COALESCE(SUM(signed_amount_cents),0)::integer AS net_collected_cents
       FROM (
         SELECT p.order_id,p.amount_cents::bigint AS signed_amount_cents
         FROM payments p
         WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico'
         UNION ALL
         SELECT r.order_id,-r.amount_cents::bigint AS signed_amount_cents
         FROM order_resolutions r WHERE r.kind='refund'
       ) cash GROUP BY order_id
     )
     SELECT o.id AS order_id,
       (o.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date::text AS created_on,
       o.currency,
       o.customer_total_cents AS order_agreed_amount_cents,
       COALESCE(lc.net_collected_cents,0)::integer AS lifetime_net_collected_cents,
       r.id AS repair_id,r.repair_type,
       r.customer_total_cents AS agreed_amount_cents,
       r.part_cost_cents AS known_part_cost_cents,
       CASE WHEN r.customer_total_cents IS NOT NULL AND r.part_cost_cents IS NOT NULL
         THEN (r.customer_total_cents-r.part_cost_cents)::integer ELSE NULL END AS estimated_margin_cents
     FROM orders o
     LEFT JOIN lifetime_collected lc ON lc.order_id=o.id
     LEFT JOIN order_repairs r ON r.order_id=o.id
     WHERE o.status<>'cancelada'
       AND ($1::date IS NULL OR (o.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date >= $1::date)
       AND (o.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date <= $2::date
     ORDER BY o.created_at DESC,o.id DESC,r.position,r.id`, [start, today]);
  const repairDetailsByOrder = new Map<number, {
    order_id: number; created_on: string; currency: string; order_agreed_amount_cents: number | null;
    lifetime_net_collected_cents: number; repairs: Array<{
      repair_id: number; repair_type: string; agreed_amount_cents: number | null;
      known_part_cost_cents: number | null; estimated_margin_cents: number | null;
    }>;
  }>();
  for (const row of repairDetailRows.rows) {
    let order = repairDetailsByOrder.get(row.order_id);
    if (!order) {
      order = {
        order_id: row.order_id,
        created_on: row.created_on,
        currency: row.currency,
        order_agreed_amount_cents: row.order_agreed_amount_cents,
        lifetime_net_collected_cents: row.lifetime_net_collected_cents,
        repairs: [],
      };
      repairDetailsByOrder.set(row.order_id, order);
    }
    if (row.repair_id !== null) {
      order.repairs.push({
        repair_id: row.repair_id,
        repair_type: row.repair_type,
        agreed_amount_cents: row.agreed_amount_cents,
        known_part_cost_cents: row.known_part_cost_cents,
        estimated_margin_cents: row.estimated_margin_cents,
      });
    }
  }
  const accessoryRows = await client.query(
    `WITH lines AS (
       SELECT s.currency,si.quantity,si.unit_cost_cents,si.cost_currency,
         CASE WHEN s.total_cents>s.order_payment_cents
           THEN ROUND((s.total_cents-s.order_payment_cents)::numeric * si.subtotal_cents / NULLIF(SUM(si.subtotal_cents) OVER (PARTITION BY s.id),0))::integer
           ELSE 0 END AS revenue_cents
       FROM sales s JOIN sale_items si ON si.sale_id=s.id
       WHERE s.voided_at IS NULL AND ($1::date IS NULL OR (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date >= $1::date) AND (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date <= $2::date
     )
     SELECT currency,COALESCE(SUM(revenue_cents),0)::integer AS revenue_cents,
       COALESCE(SUM(quantity),0)::integer AS units_sold,
       COALESCE(SUM(quantity*unit_cost_cents) FILTER (WHERE unit_cost_cents IS NOT NULL AND cost_currency=currency),0)::integer AS known_cost_cents,
       COALESCE(SUM(revenue_cents) FILTER (WHERE unit_cost_cents IS NOT NULL AND cost_currency=currency),0)::integer AS revenue_with_known_cost_cents,
       COUNT(*) FILTER (WHERE unit_cost_cents IS NULL OR cost_currency IS DISTINCT FROM currency)::integer AS items_without_known_cost,
       COUNT(*)::integer AS item_lines
     FROM lines GROUP BY currency ORDER BY currency`, [start, today]);
  const accessoryDetailRows = await client.query(
    `SELECT s.id AS sale_id,
       (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date::text AS sold_on,
       s.currency,si.product_name,si.sku,si.quantity,si.unit_cost_cents,si.cost_currency,
       COALESCE(CASE WHEN s.total_cents>s.order_payment_cents
         THEN ROUND((s.total_cents-s.order_payment_cents)::numeric * si.subtotal_cents
           / NULLIF(SUM(si.subtotal_cents) OVER (PARTITION BY s.id),0))::integer
         ELSE 0 END,0)::integer AS revenue_cents,
       CASE WHEN si.unit_cost_cents IS NOT NULL AND si.cost_currency=s.currency
         THEN (si.quantity*si.unit_cost_cents)::integer ELSE NULL END AS known_cost_cents,
       CASE WHEN si.unit_cost_cents IS NOT NULL AND si.cost_currency=s.currency
         THEN (COALESCE(CASE WHEN s.total_cents>s.order_payment_cents
           THEN ROUND((s.total_cents-s.order_payment_cents)::numeric * si.subtotal_cents
             / NULLIF(SUM(si.subtotal_cents) OVER (PARTITION BY s.id),0))::integer
           ELSE 0 END,0) - si.quantity*si.unit_cost_cents)::integer ELSE NULL END AS margin_cents
     FROM sales s JOIN sale_items si ON si.sale_id=s.id
     WHERE s.voided_at IS NULL
       AND ($1::date IS NULL OR (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date >= $1::date)
       AND (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date <= $2::date
     ORDER BY s.created_at DESC,s.id DESC,si.id`, [start, today]);
  const inventoryDetailRows = await client.query(
    `WITH recent_sales AS (
       SELECT si.product_id,SUM(si.quantity)::integer AS units_sold_30d,
         MAX((s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date) AS last_sold_on
       FROM sales s JOIN sale_items si ON si.sale_id=s.id
       WHERE s.voided_at IS NULL AND si.product_id IS NOT NULL
         AND (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date BETWEEN ($1::date-29) AND $1::date
       GROUP BY si.product_id
     ), open_purchase AS (
       SELECT i.product_id,SUM(i.quantity-i.received_quantity)::integer AS open_purchase_quantity
       FROM purchase_order_items i JOIN purchase_orders po ON po.id=i.purchase_order_id
       WHERE i.destination='inventory' AND i.product_id IS NOT NULL AND po.status IN ('solicitada','parcial')
       GROUP BY i.product_id
     ), inventory AS (
       SELECT p.id AS product_id,p.name AS product_name,p.sku,p.currency,p.stock,p.minimum_stock,p.cost_cents,
         COALESCE(rs.units_sold_30d,0)::integer AS units_sold_30d,
         CASE WHEN rs.last_sold_on IS NOT NULL THEN ($1::date-rs.last_sold_on)::integer ELSE NULL END AS days_since_last_sale,
         COALESCE(op.open_purchase_quantity,0)::integer AS open_purchase_quantity,
         CASE WHEN p.minimum_stock IS NOT NULL AND p.stock IS NOT NULL
           THEN GREATEST(p.minimum_stock-p.stock-COALESCE(op.open_purchase_quantity,0),0)::integer
           ELSE NULL END AS suggested_restock_quantity
       FROM products p
       LEFT JOIN recent_sales rs ON rs.product_id=p.id
       LEFT JOIN open_purchase op ON op.product_id=p.id
       WHERE p.active=1
     )
     SELECT product_id,product_name,sku,currency,stock,minimum_stock,cost_cents,units_sold_30d,
       days_since_last_sale,open_purchase_quantity,suggested_restock_quantity,
       CASE WHEN suggested_restock_quantity IS NOT NULL AND cost_cents IS NOT NULL AND currency IN ('MXN','USD')
         THEN (suggested_restock_quantity*cost_cents)::integer ELSE NULL END AS indicative_restock_cost_cents,
       NULL::integer AS lead_time_days
     FROM inventory ORDER BY currency,product_name,product_id`, [today]);
  const inventoryRows = await client.query(
    `SELECT currency, COALESCE(SUM(stock),0)::integer AS units_on_hand,
       COUNT(*) FILTER (WHERE stock>0 AND cost_cents IS NOT NULL)::integer AS products_with_known_cost,
       COUNT(*) FILTER (WHERE stock>0 AND cost_cents IS NULL)::integer AS products_with_unknown_cost,
       COALESCE(SUM(stock*cost_cents) FILTER (WHERE stock>0 AND cost_cents IS NOT NULL),0)::integer AS known_stock_value_cents,
       COALESCE(SUM(stock*price_cents) FILTER (WHERE stock>0 AND price_cents>0),0)::integer AS potential_revenue_cents,
       COALESCE(SUM(stock*(price_cents-cost_cents)) FILTER (WHERE stock>0 AND price_cents>0 AND cost_cents IS NOT NULL),0)::integer AS known_potential_profit_cents
     FROM products WHERE active=1 GROUP BY currency ORDER BY currency`);
  return {
    period,
    startDate: start,
    endDate: today,
    movements: movementRows.rows,
    repairs: repairRows.rows,
    repair_details: Array.from(repairDetailsByOrder.values()),
    accessories: accessoryRows.rows,
    accessory_details: accessoryDetailRows.rows,
    inventory_details: inventoryDetailRows.rows,
    inventory: inventoryRows.rows,
  };
}
