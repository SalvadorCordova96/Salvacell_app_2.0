import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";

type Database = ReturnType<typeof getDatabase>;
type OrderStatus = "nueva" | "proceso" | "esperando_refaccion" | "terminada" | "entregada" | "cancelada";

export class OrderError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "OrderError";
  }
}

function positiveInteger(value: unknown, label: string, minimum = 1): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new OrderError(`${label} inválido.`);
  return parsed;
}

export async function cancelOrder(database: Database, action: Record<string, unknown>, now: string, actorId: number | null): Promise<number> {
  const orderId = positiveInteger(action.id, "Orden");
  const revision = positiveInteger(action.revision, "Revisión", 0);
  if (action.status !== "cancelada") throw new OrderError("La operación no es una cancelación.");
  if (typeof action.cancelReason !== "string" || !action.cancelReason.trim() || action.cancelReason.trim().length > 500) {
    throw new OrderError("Falta el motivo de cancelación.");
  }
  const reason = action.cancelReason.trim();

  return database.transaction(async (client: PoolClient) => {
    const current = await client.query<{ status: OrderStatus; revision: number }>(
      "SELECT status,revision FROM orders WHERE id=$1 FOR UPDATE", [orderId],
    );
    if (!current.rowCount) throw new OrderError("La orden no existe.", 404);
    if (Number(current.rows[0].revision) !== revision) {
      throw new OrderError("La orden cambió. Actualiza la lista antes de continuar.", 409);
    }
    if (["entregada", "cancelada"].includes(current.rows[0].status) && !action.reopen) {
      throw new OrderError("Una orden entregada o cancelada requiere confirmación para reabrirse.", 409);
    }

    const saved = await client.query(
      `UPDATE orders SET status='cancelada',cancel_reason=$1,updated_at=$2,revision=revision+1
       WHERE id=$3 AND revision=$4 RETURNING id`, [reason, now, orderId, revision],
    );
    if (!saved.rowCount) throw new OrderError("La orden cambió. Actualiza la lista antes de continuar.", 409);
    await client.query(
      `UPDATE part_requests SET status='cancelada',updated_at=$1,revision=revision+1
       WHERE order_id=$2 AND status<>'instalada'`, [now, orderId],
    );
    await client.query(
      `UPDATE price_requests SET status='cancelada',closed_at=$1,updated_at=$1
       WHERE status='pendiente' AND (repair_id IN (SELECT id FROM order_repairs WHERE order_id=$2)
         OR part_request_id IN (SELECT id FROM part_requests WHERE order_id=$2))`, [now, orderId],
    );
    await client.query(
      "INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id) VALUES ('order',$1,'cancel',$2,$3,$4)",
      [orderId, reason, now, actorId],
    );
    return orderId;
  });
}
