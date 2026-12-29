import { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";

type Database = ReturnType<typeof getDatabase>;
type PermissionList = readonly string[];

const total = "COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)";
const orderSelect = `SELECT o.*,${total} AS total_cents,
  COALESCE((SELECT SUM(amount_cents) FROM payments WHERE order_id=o.id AND voided_at IS NULL),0) AS paid_cents,
  COALESCE((SELECT SUM(amount_cents) FROM payments WHERE order_id=o.id AND kind='anticipo' AND voided_at IS NULL),0) AS deposit_cents,
  ${total}-COALESCE((SELECT SUM(amount_cents) FROM payments WHERE order_id=o.id AND voided_at IS NULL),0) AS due_cents
  FROM orders o ORDER BY o.id DESC`;

function camelize(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), value]));
}

function safeOrder(row: Record<string, unknown>) {
  const order = camelize(row);
  delete order.unlockCode;
  return order;
}

function safeSupplierMessage(row: Record<string, unknown>) {
  const message = camelize(row);
  delete message.agentProcessingLeaseToken;
  return message;
}

function scopedQuery(database: Database, query: string, allowed: boolean) {
  return database.prepare(allowed ? query : `SELECT * FROM (${query}) AS denied_scope WHERE FALSE`);
}

export async function getWorkshopData(database: Database, permissions: PermissionList, fallbackSettings: Record<string, unknown> | null = null) {
  const allowed = (scope: Parameters<typeof canReadData>[0]) => canReadData(scope, permissions);
  const canOrderData = allowed("orders");
  const canPaymentData = allowed("payments");
  const canPartData = allowed("parts");
  const canCustomerData = allowed("customers");
  const canInventoryData = allowed("inventory");
  const canPosData = allowed("pos");
  const canQuoteData = allowed("quotes");
  const canWarrantyData = canOrderData && allowed("warranties");

  const [result, productSupplierRows] = await Promise.all([
    database.batch([
      scopedQuery(database, orderSelect, canOrderData),
      scopedQuery(database, `SELECT q.*,(q.service_cents+q.parts_cents+q.review_cents) AS total_cents,o.id AS converted_order_id FROM quotes q LEFT JOIN orders o ON o.quote_id=q.id ORDER BY q.id DESC`, canQuoteData),
      scopedQuery(database, `SELECT p.*,o.currency,o.first_name,o.last_name,o.brand,o.model FROM payments p JOIN orders o ON o.id=p.order_id ORDER BY p.id DESC LIMIT 100`, canPaymentData),
      scopedQuery(database, `SELECT * FROM products ORDER BY active DESC,name COLLATE NOCASE`, canInventoryData),
      scopedQuery(database, `SELECT * FROM sales ORDER BY id DESC LIMIT 100`, canPosData),
      scopedQuery(database, `SELECT si.* FROM sale_items si JOIN sales s ON s.id=si.sale_id ORDER BY si.id`, canPosData),
      database.prepare(`SELECT * FROM settings WHERE id=1`),
      scopedQuery(database, `SELECT * FROM part_requests ORDER BY CASE WHEN status='por_verificar' THEN 0 ELSE 1 END,id DESC`, canPartData),
      scopedQuery(database, `SELECT * FROM suppliers ORDER BY active DESC,name COLLATE NOCASE`, allowed("suppliers")),
      scopedQuery(database, `SELECT q.*,s.name AS supplier_name FROM part_quotes q JOIN suppliers s ON s.id=q.supplier_id ORDER BY q.id DESC LIMIT 300`, canPartData),
      scopedQuery(database, `SELECT * FROM price_requests ORDER BY CASE WHEN status='pendiente' THEN 0 ELSE 1 END,id DESC LIMIT 300`, canPartData),
      database.prepare(`SELECT * FROM brands ORDER BY active DESC,sort,id`),
      database.prepare(`SELECT * FROM services ORDER BY active DESC,sort,id`),
      database.prepare(`SELECT * FROM payment_methods ORDER BY active DESC,sort,id`),
      scopedQuery(database, `SELECT c.*,(SELECT COUNT(*)::integer FROM orders o WHERE o.customer_id=c.id) AS order_count FROM customers c ORDER BY c.last_name COLLATE NOCASE,c.first_name COLLATE NOCASE,c.id`, canCustomerData),
      scopedQuery(database, `SELECT * FROM receptions ORDER BY id DESC LIMIT 1000`, canCustomerData),
      scopedQuery(database, `SELECT * FROM order_repairs ORDER BY order_id,position,id`, canOrderData),
      scopedQuery(database, `SELECT * FROM order_resolutions ORDER BY id DESC`, canPaymentData),
      scopedQuery(database, `SELECT * FROM warranty_claims ORDER BY created_at DESC,id DESC`, canWarrantyData),
      scopedQuery(database, `SELECT prs.*,s.name AS supplier_name FROM price_request_suppliers prs JOIN suppliers s ON s.id=prs.supplier_id ORDER BY prs.id DESC`, canPartData),
      scopedQuery(database, `SELECT sr.*,prs.price_request_id,prs.supplier_id,s.name AS supplier_name,pr.selected_response_id,pr.status AS request_status,pr.part_request_id,pr.repair_id,pr.quote_id,pr.brand,pr.model,COALESCE(o.currency,q.currency) AS currency,o.status AS repair_status FROM supplier_responses sr JOIN price_request_suppliers prs ON prs.id=sr.price_request_supplier_id JOIN suppliers s ON s.id=prs.supplier_id JOIN price_requests pr ON pr.id=prs.price_request_id LEFT JOIN order_repairs r ON r.id=pr.repair_id LEFT JOIN orders o ON o.id=r.order_id LEFT JOIN quotes q ON q.id=pr.quote_id ORDER BY sr.received_at DESC,sr.id DESC LIMIT 1000`, canPartData),
      scopedQuery(database, `SELECT im.*,s.name AS supplier_name,linked.supplier_id AS linked_supplier_id,linked_s.name AS linked_supplier_name,pr.id AS linked_price_request_id,pr.brand AS linked_brand,pr.model AS linked_model,pr.part_name AS linked_part_name FROM supplier_inbound_messages im LEFT JOIN suppliers s ON s.id=im.supplier_id LEFT JOIN price_request_suppliers linked ON linked.id=im.linked_price_request_supplier_id LEFT JOIN suppliers linked_s ON linked_s.id=linked.supplier_id LEFT JOIN price_requests pr ON pr.id=linked.price_request_id ORDER BY im.received_at DESC,im.id DESC LIMIT 500`, canPartData),
      scopedQuery(database, `SELECT po.*,s.name AS supplier_name,COALESCE((SELECT SUM(sp.amount_cents) FROM supplier_payments sp WHERE sp.purchase_order_id=po.id AND sp.voided_at IS NULL),0) AS paid_cents FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id ORDER BY po.id DESC LIMIT 500`, allowed("procurement")),
      scopedQuery(database, `SELECT * FROM purchase_order_items ORDER BY purchase_order_id,id`, allowed("procurement")),
      scopedQuery(database, `SELECT * FROM supplier_payments ORDER BY id DESC LIMIT 1000`, allowed("procurement")),
      scopedQuery(database, `SELECT * FROM purchase_receipts ORDER BY received_at DESC,id DESC LIMIT 1000`, allowed("procurement")),
      scopedQuery(database, `SELECT * FROM purchase_receipt_items ORDER BY id DESC LIMIT 2000`, allowed("procurement")),
      scopedQuery(database, `SELECT * FROM cash_outflows ORDER BY created_at DESC,id DESC LIMIT 2000`, allowed("cash")),
      scopedQuery(database, `SELECT * FROM recurring_expenses ORDER BY active DESC,next_due_on,id`, allowed("cash")),
      scopedQuery(database, `SELECT occurrence.*,expense.name AS expense_name FROM recurring_expense_occurrences occurrence JOIN recurring_expenses expense ON expense.id=occurrence.recurring_expense_id ORDER BY occurrence.due_on DESC,occurrence.id DESC LIMIT 2000`, allowed("cash")),
      scopedQuery(database, `SELECT * FROM cash_closings ORDER BY business_date DESC,currency,method LIMIT 500`, allowed("cash")),
      database.prepare(`SELECT dm.*,b.name AS brand_name FROM device_models dm JOIN brands b ON b.id=dm.brand_id ORDER BY dm.active DESC,b.sort,b.name,dm.sort,dm.name`),
    ]),
    canInventoryData
      ? database.prepare(`SELECT product_id,supplier_id FROM product_suppliers ORDER BY product_id,supplier_id`).all()
      : Promise.resolve({ results: [] as Record<string, unknown>[] }),
  ]);

  const saleItems = result[5].results.map((row) => camelize(row));
  const supplierIdsByProduct = new Map<number, number[]>();
  for (const row of productSupplierRows.results) {
    const productId = Number(row.product_id);
    const ids = supplierIdsByProduct.get(productId) || [];
    ids.push(Number(row.supplier_id));
    supplierIdsByProduct.set(productId, ids);
  }

  return {
    orders: result[0].results.map((row) => safeOrder(row)),
    quotes: result[1].results.map((row) => ({ ...camelize(row), paidCents: 0, dueCents: Number(row.total_cents), depositCents: 0 })),
    payments: result[2].results.map((row) => camelize(row)),
    products: result[3].results.map((row) => ({ ...camelize(row), supplierIds: supplierIdsByProduct.get(Number(row.id)) || [] })),
    sales: result[4].results.map((row) => {
      const sale = camelize(row);
      return { ...sale, items: saleItems.filter((item) => item.saleId === sale.id) };
    }),
    settings: result[6].results[0] ? camelize(result[6].results[0]) : fallbackSettings,
    partRequests: result[7].results.map((row) => camelize(row)),
    suppliers: result[8].results.map((row) => camelize(row)),
    partQuotes: result[9].results.map((row) => camelize(row)),
    priceRequests: result[10].results.map((row) => camelize(row)),
    brands: result[11].results.map((row) => camelize(row)),
    services: result[12].results.map((row) => camelize(row)),
    paymentMethods: result[13].results.map((row) => camelize(row)),
    customers: result[14].results.map((row) => camelize(row)),
    receptions: result[15].results.map((row) => camelize(row)),
    orderRepairs: result[16].results.map((row) => camelize(row)),
    orderResolutions: result[17].results.map((row) => camelize(row)),
    warrantyClaims: result[18].results.map((row) => camelize(row)),
    priceRequestSuppliers: result[19].results.map((row) => camelize(row)),
    supplierResponses: result[20].results.map((row) => camelize(row)),
    supplierInboxMessages: result[21].results.map((row) => safeSupplierMessage(row)),
    purchaseOrders: result[22].results.map((row) => camelize(row)),
    purchaseOrderItems: result[23].results.map((row) => camelize(row)),
    supplierPayments: result[24].results.map((row) => camelize(row)),
    purchaseReceipts: result[25].results.map((row) => camelize(row)),
    purchaseReceiptItems: result[26].results.map((row) => camelize(row)),
    cashOutflows: result[27].results.map((row) => camelize(row)),
    recurringExpenses: result[28].results.map((row) => camelize(row)),
    recurringExpenseOccurrences: result[29].results.map((row) => camelize(row)),
    cashClosings: result[30].results.map((row) => camelize(row)),
    deviceModels: result[31].results.map((row) => camelize(row)),
  };
}

export async function getOrderDetail(database: Database, orderId: number) {
  const row = await database.prepare(`SELECT o.id,o.created_at,o.updated_at,o.first_name,o.last_name,o.phone,o.customer_id,o.brand,o.model,o.problem,o.repair_type,o.notes,o.currency,
    o.service_cents,o.parts_cents,o.review_cents,o.customer_total_cents,o.review_usd_cents,o.apply_review,o.exchange_rate,o.revision,o.status,o.quote_id,
    o.legacy_order_number,o.legacy_order_date,o.legacy_status,o.imei,o.accessories_left,o.physical_condition,o.promised_date,o.technician,o.warranty_days,o.delivered_at,o.cancel_reason,
    ${total} AS total_cents,COALESCE((SELECT SUM(amount_cents) FROM payments WHERE order_id=o.id AND voided_at IS NULL),0) AS paid_cents,
    COALESCE((SELECT SUM(amount_cents) FROM payments WHERE order_id=o.id AND kind='anticipo' AND voided_at IS NULL),0) AS deposit_cents,
    ${total}-COALESCE((SELECT SUM(amount_cents) FROM payments WHERE order_id=o.id AND voided_at IS NULL),0) AS due_cents
    FROM orders o WHERE o.id=? LIMIT 1`).bind(orderId).first() as Record<string, unknown> | null;
  if (!row) return null;
  const order = safeOrder(row);
  const fields = ["id", "createdAt", "updatedAt", "firstName", "lastName", "phone", "customerId", "brand", "model", "problem", "repairType", "notes", "currency", "serviceCents", "partsCents", "reviewCents", "customerTotalCents", "reviewUsdCents", "applyReview", "exchangeRate", "revision", "totalCents", "status", "quoteId", "paidCents", "depositCents", "dueCents", "legacyOrderNumber", "legacyOrderDate", "legacyStatus", "imei", "accessoriesLeft", "physicalCondition", "promisedDate", "technician", "warrantyDays", "deliveredAt", "cancelReason"] as const;
  return Object.fromEntries(fields.map((field) => [field, order[field]]));
}
