import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";

type Database = ReturnType<typeof getDatabase>;

export async function getSaleById(database: Database, rawId: unknown) {
  const saleId = id(rawId);
  return database.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await client.query<Record<string, unknown>>(
      `SELECT id,created_at,method,currency,total_cents,amount_received_cents,change_cents,notes,order_id,
              order_payment_cents,discount_cents,voided_at,void_reason
       FROM sales WHERE id=$1`, [saleId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const items = await client.query<Record<string, unknown>>(
      `SELECT id,sale_id,product_id,product_name,sku,quantity,unit_price_cents,subtotal_cents
       FROM sale_items WHERE sale_id=$1 ORDER BY id`, [saleId],
    );
    return {
      id: Number(row.id), createdAt: String(row.created_at), method: String(row.method), currency: row.currency,
      totalCents: Number(row.total_cents), amountReceivedCents: Number(row.amount_received_cents),
      changeCents: Number(row.change_cents), notes: String(row.notes ?? ""),
      orderId: row.order_id == null ? null : Number(row.order_id), orderPaymentCents: Number(row.order_payment_cents),
      discountCents: Number(row.discount_cents), voidedAt: row.voided_at == null ? null : String(row.voided_at),
      voidReason: String(row.void_reason ?? ""), items: items.rows.map(item => ({
        id: Number(item.id), saleId: Number(item.sale_id), productId: item.product_id == null ? null : Number(item.product_id),
        productName: String(item.product_name), sku: String(item.sku ?? ""), quantity: Number(item.quantity),
        unitPriceCents: Number(item.unit_price_cents), subtotalCents: Number(item.subtotal_cents),
      })),
    };
  });
}

export class SaleError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "SaleError";
  }
}

function id(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new SaleError("Identificador de venta inválido.");
  return parsed;
}

function reason(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 500) {
    throw new SaleError("Falta el motivo de anulación.");
  }
  return value.trim();
}

export async function voidSale(database: Database, action: Record<string, unknown>, now: string, actorId: number | null): Promise<number> {
  if (action.confirmation !== "ANULAR") throw new SaleError("Escribe ANULAR para confirmar.");
  const saleId = id(action.id);
  const voidReason = reason(action.reason);

  return database.transaction(async (client: PoolClient) => {
    const current = await client.query<{ id: number; order_payment_cents: number; voided_at: string | null; creation_key: string }>(
      "SELECT id,order_payment_cents,voided_at,creation_key FROM sales WHERE id=$1 FOR UPDATE", [saleId],
    );
    if (!current.rowCount) throw new SaleError("La venta no existe.", 404);
    if (current.rows[0].voided_at) throw new SaleError("La venta ya está anulada.", 409);

    const items = await client.query<{ id: number; product_id: number; quantity: number }>(
      "SELECT id,product_id,quantity FROM sale_items WHERE sale_id=$1 AND product_id IS NOT NULL ORDER BY id", [saleId],
    );
    const saved = await client.query(
      "UPDATE sales SET voided_at=$1,void_reason=$2 WHERE id=$3 AND voided_at IS NULL RETURNING id",
      [now, voidReason, saleId],
    );
    if (!saved.rowCount) throw new SaleError("La venta cambió. Actualiza antes de continuar.", 409);

    for (const item of items.rows) {
      const stock = await client.query(
        `UPDATE products SET stock=stock+$1,updated_at=$2,revision=revision+1
         WHERE id=$3 AND stock IS NOT NULL RETURNING id`, [item.quantity, now, item.product_id],
      );
      if (!stock.rowCount) throw new SaleError("No se pudo devolver una existencia; la anulación se revirtió.", 409);
      await client.query(
        `INSERT INTO stock_movements (product_id,delta,reason,note,source_type,source_id,created_at)
         VALUES ($1,$2,'anulacion',$3,'sale_void',$4,$5)
         ON CONFLICT (source_type,source_id) WHERE source_type IS NOT NULL AND source_id IS NOT NULL DO NOTHING`,
        [item.product_id, item.quantity, `Venta ${saleId} anulada`, item.id, now],
      );
    }

    const sale = current.rows[0];
    if (Number(sale.order_payment_cents) > 0) {
      await client.query(
        `UPDATE payments SET voided_at=$1,void_reason='Pago anulado junto con la venta'
         WHERE request_key=$2 AND voided_at IS NULL`, [now, `${sale.creation_key}-order`],
      );
    }
    await client.query(
      "INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id) VALUES ('sale',$1,'void',$2,$3,$4)",
      [saleId, voidReason, now, actorId],
    );
    return saleId;
  });
}
