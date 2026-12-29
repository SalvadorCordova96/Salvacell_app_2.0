import type { PoolClient } from "pg";
import type { WorkshopActor } from "@/backend/http/auth";

export type FinanceDashboardPeriod = "today" | "yesterday" | "week" | "fortnight" | "month" | "year" | "custom";
export type FinanceDashboardScope = "business" | "personal";
export type FinanceDashboardCurrency = "MXN" | "USD";

export class FinanceDashboardError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "FinanceDashboardError"; }
}

export type FinanceDashboardMetric = {
  key: string;
  label: string;
  value_cents: number | null;
  status: "real" | "proyectado" | "unavailable";
  basis: string | null;
  reason: string | null;
};

export type FinanceDashboard = {
  period: FinanceDashboardPeriod;
  startDate: string;
  endDate: string;
  asOfDate: string;
  currencies: Array<{ currency: FinanceDashboardCurrency; indicators: FinanceDashboardMetric[] }>;
};

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): number {
  return (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000;
}

export function financeDashboardDateRange(period: FinanceDashboardPeriod, asOfDate: string, requestedStart?: unknown, requestedEnd?: unknown) {
  if (!validDate(asOfDate)) throw new FinanceDashboardError("La fecha de referencia del panel no es válida.", 500);
  let startDate = asOfDate;
  let endDate = asOfDate;
  if (period === "yesterday") startDate = endDate = addDays(asOfDate, -1);
  else if (period === "week") {
    const weekday = new Date(`${asOfDate}T00:00:00.000Z`).getUTCDay();
    startDate = addDays(asOfDate, -(weekday + 6) % 7);
  } else if (period === "fortnight") {
    const day = Number(asOfDate.slice(8, 10));
    startDate = `${asOfDate.slice(0, 7)}-${day <= 15 ? "01" : "16"}`;
  } else if (period === "month") startDate = `${asOfDate.slice(0, 7)}-01`;
  else if (period === "year") startDate = `${asOfDate.slice(0, 4)}-01-01`;
  else if (period === "custom") {
    if (!validDate(requestedStart) || !validDate(requestedEnd)) throw new FinanceDashboardError("El rango personalizado requiere fechas válidas.");
    startDate = requestedStart;
    endDate = requestedEnd;
    if (startDate > endDate) throw new FinanceDashboardError("La fecha inicial no puede ser posterior a la fecha final.");
    if (daysBetween(startDate, endDate) + 1 > 366) throw new FinanceDashboardError("El rango personalizado no puede superar 366 días.");
  }
  return { period, startDate, endDate };
}

function requireRead(actor: WorkshopActor, selected: FinanceDashboardScope) {
  const permission = selected === "personal" ? "finance.personal.read" : "finance.read";
  const writePermission = selected === "personal" ? "finance.personal.write" : "finance.write";
  if (!actor.permissions.includes("*") && !actor.permissions.includes(permission) && !actor.permissions.includes(writePermission)) {
    throw new FinanceDashboardError("Tu cuenta no tiene permiso para consultar estas finanzas.", 403);
  }
}

function metric(key: string, label: string, value: number | null, status: FinanceDashboardMetric["status"], basis: string | null = null, reason: string | null = null): FinanceDashboardMetric {
  if (value === null) return { key, label, value_cents: null, status: "unavailable", basis: null, reason: reason ?? "La fuente necesaria no está disponible." };
  return { key, label, value_cents: Number(value), status, basis, reason };
}

type CurrencyRow = { currency: FinanceDashboardCurrency; value_cents: number };
function valueFor(rows: CurrencyRow[], currency: FinanceDashboardCurrency): number { return Number(rows.find((row) => row.currency === currency)?.value_cents ?? 0); }

async function querySequentially<T extends readonly unknown[]>(...queries: { [Index in keyof T]: () => Promise<T[Index]> }): Promise<T> {
  const results: unknown[] = [];
  for (const query of queries) results.push(await query());
  return results as unknown as T;
}

/** Read-only financial summary. The caller supplies the Tijuana business date and validated range. */
export async function readFinanceDashboard(
  client: PoolClient,
  actor: WorkshopActor,
  selected: FinanceDashboardScope,
  period: FinanceDashboardPeriod,
  asOfDate: string,
  requestedStart?: unknown,
  requestedEnd?: unknown,
): Promise<FinanceDashboard> {
  requireRead(actor, selected);
  if (!["today", "yesterday", "week", "fortnight", "month", "year", "custom"].includes(period)) throw new FinanceDashboardError("El periodo del panel no es válido.");
  const range = financeDashboardDateRange(period, asOfDate, requestedStart, requestedEnd);
  const scopeCurrencies = await client.query<{ currency: FinanceDashboardCurrency }>(
    `SELECT currency FROM financial_accounts WHERE scope=$1 AND active=1
     UNION SELECT currency FROM financial_funds WHERE scope=$1
     UNION SELECT currency FROM financial_debts WHERE scope=$1 AND status='active'
     UNION SELECT currency FROM financial_obligations WHERE scope=$1 AND active=1
     ${selected === "business" ? "UNION SELECT currency FROM products WHERE active=1" : ""}
     ORDER BY currency`, [selected]);
  const currencies = scopeCurrencies.rows.map((row) => row.currency).filter((value): value is FinanceDashboardCurrency => value === "MXN" || value === "USD");
  const [movementTotals, cashRows, reserveRows, obligationRows, debtRows, inventoryRows, potentialInventoryRows, profitabilityRows, netCollectionRows] = await querySequentially(
    () => client.query<{ currency: FinanceDashboardCurrency; income_cents: number; expense_cents: number }>(
      `SELECT m.currency,
         COALESCE(SUM(CASE WHEN effective.signed_cents>0 AND COALESCE(original.kind,m.kind) NOT IN ('financing_received','transfer_in','reserve_release','opening_balance','adjustment','owner_withdrawal') THEN effective.signed_cents ELSE 0 END),0)::integer AS income_cents,
         COALESCE(-SUM(CASE WHEN effective.signed_cents<0 AND COALESCE(original.kind,m.kind) NOT IN ('transfer_out','reserve','inventory_purchase','debt_principal_payment','opening_balance','adjustment','owner_withdrawal') THEN effective.signed_cents ELSE 0 END),0)::integer AS expense_cents
       FROM financial_movements m
       LEFT JOIN financial_movements original ON original.id=m.reverses_movement_id
       CROSS JOIN LATERAL (SELECT CASE WHEN m.reverses_movement_id IS NULL THEN m.signed_amount_cents ELSE -m.signed_amount_cents END AS signed_cents) effective
       WHERE m.scope=$1 AND m.business_date BETWEEN $2::date AND $3::date GROUP BY m.currency`, [selected, range.startDate, range.endDate]),
    () => client.query<CurrencyRow>(`SELECT a.currency,COALESCE(SUM(m.signed_amount_cents),0)::integer AS value_cents FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.scope=$1 AND a.active=1 GROUP BY a.currency`, [selected]),
    () => client.query<CurrencyRow>(`SELECT f.currency,COALESCE(SUM(m.signed_amount_cents),0)::integer AS value_cents FROM financial_funds f LEFT JOIN financial_fund_movements m ON m.fund_id=f.id WHERE f.scope=$1 GROUP BY f.currency`, [selected]),
    () => client.query<CurrencyRow>(
      `SELECT x.currency,COALESCE(SUM(x.amount_cents-COALESCE(p.paid_cents,0)),0)::integer AS value_cents
       FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id
       LEFT JOIN (SELECT occurrence_id,SUM(amount_cents)::integer AS paid_cents FROM financial_obligation_payments GROUP BY occurrence_id) p ON p.occurrence_id=x.id
       WHERE o.scope=$1 AND x.status IN ('pending','partially_paid') AND x.due_on<=($2::date+30) GROUP BY x.currency`, [selected, asOfDate]),
    () => client.query<CurrencyRow>(
      `SELECT d.currency,GREATEST(d.initial_balance_cents-COALESCE(SUM(p.principal_cents),0),0)::integer AS value_cents
       FROM financial_debts d LEFT JOIN financial_debt_payments p ON p.debt_id=d.id
       WHERE d.scope=$1 AND d.status='active' GROUP BY d.id,d.currency,d.initial_balance_cents`, [selected]).then((result) => {
        const totals = new Map<FinanceDashboardCurrency, number>();
        for (const row of result.rows) totals.set(row.currency, (totals.get(row.currency) ?? 0) + Number(row.value_cents));
        return { rows: [...totals].map(([currency, value_cents]) => ({ currency, value_cents })) };
      }),
    selected === "business" ? () => client.query<CurrencyRow & { unknown_cost_products: number }>(
      `SELECT currency,COALESCE(SUM(stock*cost_cents) FILTER (WHERE stock>0 AND cost_cents IS NOT NULL),0)::integer AS value_cents,
         COUNT(*) FILTER (WHERE stock>0 AND cost_cents IS NULL)::integer AS unknown_cost_products
       FROM products WHERE active=1 GROUP BY currency`) : async () => ({ rows: [] as Array<CurrencyRow & { unknown_cost_products: number }> }),
    selected === "business" ? () => client.query<{ currency: FinanceDashboardCurrency; known_profit_cents: number; unknown_cost_items: number }>(
      `SELECT currency,COALESCE(SUM(stock*(price_cents-cost_cents)) FILTER (WHERE stock>0 AND price_cents>0 AND cost_cents IS NOT NULL),0)::integer AS known_profit_cents,
         COUNT(*) FILTER (WHERE stock>0 AND price_cents>0 AND cost_cents IS NULL)::integer AS unknown_cost_items
       FROM products WHERE active=1 GROUP BY currency`) : async () => ({ rows: [] as Array<{ currency: FinanceDashboardCurrency; known_profit_cents: number; unknown_cost_items: number }> }),
    selected === "business" ? () => client.query<{ currency: FinanceDashboardCurrency; known_margin_cents: number; unknown_cost_sources: number }>(
      `WITH lifetime_collected AS (
         SELECT order_id,COALESCE(SUM(signed_amount_cents),0)::integer AS net_collected_cents FROM (
           SELECT order_id,amount_cents::bigint AS signed_amount_cents FROM payments WHERE voided_at IS NULL AND kind<>'ajuste_historico'
           UNION ALL SELECT order_id,-amount_cents::bigint FROM order_resolutions WHERE kind='refund'
         ) cash GROUP BY order_id
       ), repair_costs AS (
         SELECT order_id,COUNT(*)::integer AS line_count,COUNT(part_cost_cents)::integer AS known_lines,
           COALESCE(SUM(part_cost_cents),0)::integer AS cost_cents
         FROM order_repairs GROUP BY order_id
       ), repair_cohort AS (
         SELECT o.id,o.currency,COALESCE(rc.line_count,0)::integer AS line_count,
           COALESCE(rc.known_lines,0)::integer AS known_lines,COALESCE(rc.cost_cents,0)::integer AS cost_cents,
           COALESCE(lc.net_collected_cents,0)::integer AS net_collected_cents
         FROM orders o LEFT JOIN repair_costs rc ON rc.order_id=o.id LEFT JOIN lifetime_collected lc ON lc.order_id=o.id
         WHERE o.status<>'cancelada' AND (o.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date BETWEEN $1::date AND $2::date
       ), repair_margin AS (
         SELECT currency,COALESCE(SUM(net_collected_cents-cost_cents) FILTER (WHERE line_count>0 AND known_lines=line_count),0)::integer AS margin_cents,
           COUNT(*) FILTER (WHERE line_count>0 AND known_lines<line_count)::integer AS unknown_sources
         FROM repair_cohort GROUP BY currency
       ), accessory_lines AS (
         SELECT s.currency,
           COALESCE(CASE WHEN s.total_cents>s.order_payment_cents THEN ROUND((s.total_cents-s.order_payment_cents)::numeric*si.subtotal_cents/NULLIF(SUM(si.subtotal_cents) OVER(PARTITION BY s.id),0))::integer ELSE 0 END,0)::integer AS revenue_cents,
           CASE WHEN si.unit_cost_cents IS NOT NULL AND si.cost_currency=s.currency THEN (si.quantity*si.unit_cost_cents)::integer ELSE NULL END AS cost_cents
         FROM sales s JOIN sale_items si ON si.sale_id=s.id
         WHERE s.voided_at IS NULL AND (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date BETWEEN $1::date AND $2::date
       ), accessory_margin AS (
         SELECT currency,COALESCE(SUM(revenue_cents-cost_cents) FILTER (WHERE cost_cents IS NOT NULL),0)::integer AS margin_cents,
           COUNT(*) FILTER (WHERE cost_cents IS NULL)::integer AS unknown_sources
         FROM accessory_lines GROUP BY currency
       )
       SELECT COALESCE(r.currency,a.currency) AS currency,
         (COALESCE(r.margin_cents,0)+COALESCE(a.margin_cents,0))::integer AS known_margin_cents,
         (COALESCE(r.unknown_sources,0)+COALESCE(a.unknown_sources,0))::integer AS unknown_cost_sources
       FROM repair_margin r FULL OUTER JOIN accessory_margin a USING(currency)`, [range.startDate, range.endDate]) : async () => ({ rows: [] as Array<{ currency: FinanceDashboardCurrency; known_margin_cents: number; unknown_cost_sources: number }> }),
    selected === "business" ? () => client.query<CurrencyRow>(
      `WITH events AS (
         SELECT o.currency,(p.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date AS event_date,p.amount_cents::bigint AS amount_cents
         FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico'
         UNION ALL
         SELECT o.currency,(r.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date,-r.amount_cents::bigint
         FROM order_resolutions r JOIN orders o ON o.id=r.order_id WHERE r.kind='refund'
         UNION ALL
         SELECT currency,(created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date,GREATEST(total_cents-order_payment_cents,0)::bigint
         FROM sales WHERE voided_at IS NULL
       ) SELECT currency,COALESCE(SUM(amount_cents),0)::integer AS value_cents FROM events WHERE event_date BETWEEN $1::date AND $2::date GROUP BY currency`, [range.startDate, range.endDate]) : async () => ({ rows: [] as CurrencyRow[] }),
  );

  const indicators = (currency: FinanceDashboardCurrency): FinanceDashboardMetric[] => {
    const cash = valueFor(cashRows.rows, currency);
    const reserved = valueFor(reserveRows.rows, currency);
    const obligations = valueFor(obligationRows.rows, currency);
    const debt = valueFor(debtRows.rows, currency);
    const movement = movementTotals.rows.find((row) => row.currency === currency);
    const netCollections = netCollectionRows.rows.find((row) => row.currency === currency);
    const knownMargin = profitabilityRows.rows.find((row) => row.currency === currency);
    const unknownMarginSources = Number(knownMargin?.unknown_cost_sources ?? 0);
    const inventory = inventoryRows.rows.find((row) => row.currency === currency);
    const potentialInventory = potentialInventoryRows.rows.find((row) => row.currency === currency);
    if (selected === "personal") return [
      metric("personal_free_money", "Dinero libre", cash - reserved, "real", "Saldo actual de cuentas personales activas menos fondos personales reservados."),
      metric("personal_obligations", "Obligaciones próximos 30 días", obligations, "proyectado", "Vencimientos personales abiertos entre hoy y los próximos 30 días; pagos parciales descontados."),
    ];
    return [
      metric("cash_total", "Efectivo total", cash, "real", "Saldo actual de cuentas activas en esta moneda."),
      metric("cash_reserved", "Reservado", reserved, "real", "Saldo actual de fondos en esta moneda."),
      metric("cash_free_after_commitments", "Libre tras compromisos", null, "unavailable", null, "No se incluyeron proyecciones confiables de cuotas de deuda para completar los compromisos."),
      metric("income_collected", "Ingresos cobrados", movement ? Number(movement.income_cents) : 0, "real", "Movimientos del libro por fecha de negocio; excluye transferencias, financiamiento y saldos iniciales."),
      metric("upcoming_obligations", "Obligaciones próximas", obligations, "proyectado", "Vencimientos abiertos dentro de los próximos 30 días, incluidos atrasos; pagos parciales descontados."),
      metric("gross_profit", "Utilidad bruta", unknownMarginSources === 0 ? Number(knownMargin?.known_margin_cents ?? 0) : null, "proyectado", unknownMarginSources === 0 ? "Cohorte de órdenes abiertas creadas en el rango, cobros netos de toda su vida y costo conocido de reparaciones y ventas; no es utilidad reconocida por fecha de cobro." : null, unknownMarginSources > 0 ? `Hay ${unknownMarginSources} fuentes con costo desconocido; el total de utilidad bruta no es completo.` : null),
      metric("operating_profit", "Utilidad operativa", null, "unavailable", null, "No hay un resultado de rentabilidad operativo confiable integrado para este rango."),
      metric("estimated_net_result", "Resultado neto estimado", null, "unavailable", null, "No hay cobertura completa de costos y gastos para estimar el resultado neto."),
      metric("net_collections", "Cobros y devoluciones netos", netCollections ? Number(netCollections.value_cents) : 0, "real", "Pagos y devoluciones de reparaciones y venta neta de accesorios por fecha de cobro en hora de Tijuana."),
      metric("upcoming_payments", "Pagos próximos", null, "unavailable", null, "Obligaciones próximas se muestran por separado; no hay una proyección confiable de cuotas de deuda para completar el total."),
      metric("upcoming_debt_payments", "Cuotas de deuda próximas", null, "unavailable", null, "La proyección de cuotas de deuda no está integrada a este módulo."),
      metric("debt_balance", "Saldo de deudas", debt, "real", "Saldo activo calculado con saldo inicial menos capital efectivamente pagado."),
      metric("salary_accrued", "Sueldo acumulado", null, "unavailable", null, "La configuración de sueldo y sus pagos no declaran una moneda; no se asignan a MXN o USD por suposición."),
      metric("salary_pending", "Sueldo pendiente", null, "unavailable", null, "La configuración de sueldo y sus pagos no declaran una moneda; no se asignan a MXN o USD por suposición."),
      metric("withdrawable_today", "Retirable hoy", null, "unavailable", null, "El saldo libre no prueba que el importe pueda retirarse sin afectar compromisos o necesidades operativas."),
      metric("inventory_value", "Valor de inventario", valueFor(inventoryRows.rows, currency), "real", "Existencias actuales multiplicadas por su costo conocido en la misma moneda.", inventory && Number(inventory.unknown_cost_products) > 0 ? `Se omiten ${inventory.unknown_cost_products} productos con existencias y costo desconocido.` : null),
      metric("inventory_potential_gain", "Ganancia potencial de inventario", potentialInventory ? Number(potentialInventory.known_profit_cents) : 0, "proyectado", "Stock actual por precio menos costo conocido; es una oportunidad teórica, no una venta comprometida.", potentialInventory && Number(potentialInventory.unknown_cost_items) > 0 ? `Se omiten ${potentialInventory.unknown_cost_items} productos con costo desconocido.` : null),
      metric("preliminary_known_margin", "Margen preliminar conocido", Number(knownMargin?.known_margin_cents ?? 0), "proyectado", "Margen de cohorte para reparaciones completamente costeadas y ventas con costo conocido; cobros de órdenes acumulados hasta hoy.", unknownMarginSources > 0 ? `Es parcial: ${unknownMarginSources} fuentes tienen costo desconocido.` : null),
    ];
  };
  return {
    ...range,
    asOfDate,
    currencies: currencies.map((currency) => ({ currency, indicators: indicators(currency) })),
  };
}
