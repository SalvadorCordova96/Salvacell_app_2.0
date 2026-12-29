import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";

type Database = ReturnType<typeof getDatabase>;

export class InventoryError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "InventoryError";
  }
}

function integer(value: unknown, label: string, minimum = 1): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new InventoryError(`${label} inválido.`);
  return parsed;
}

function text(value: unknown, label: string, maximum: number, required = false): string {
  if (typeof value !== "string") {
    if (required) throw new InventoryError(`Falta ${label}.`);
    return "";
  }
  const result = value.trim();
  if ((required && !result) || result.length > maximum) throw new InventoryError(`${label} inválido.`);
  return result;
}

function operationKey(value: unknown): string {
  const result = text(value, "identificador de operación", 100, true);
  if (!/^[a-zA-Z0-9-]{8,100}$/.test(result)) throw new InventoryError("Identificador de operación inválido.");
  return result;
}

export async function adjustStock(database: Database, action: Record<string, unknown>, now: string, actorId: number | null): Promise<number> {
  const productId = integer(action.productId, "Producto");
  const delta = Number(action.delta);
  const initialCount = action.initialCount === true;
  const expectedRevision = initialCount ? integer(action.expectedRevision, "Revisión", 0) : null;
  if (!Number.isSafeInteger(delta) || (initialCount ? delta < 0 : delta === 0)) throw new InventoryError("Ajuste de inventario inválido.");
  const reason = text(action.reason, "motivo", 20, true);
  if (!["entrada", "merma", "ajuste"].includes(reason)) throw new InventoryError("Ajuste de inventario inválido.");
  const note = text(action.note, "nota", 500);
  const requestKey = operationKey(action.requestKey);

  return database.transaction(async (client: PoolClient) => {
    const prior = await client.query<{ product_id: number; delta: number; reason: string; note: string }>(
      "SELECT product_id,delta,reason,note FROM stock_movements WHERE request_key=$1", [requestKey],
    );
    if (prior.rowCount) {
      const movement = prior.rows[0];
      if (Number(movement.product_id) !== productId || Number(movement.delta) !== delta || movement.reason !== reason || movement.note !== note) {
        throw new InventoryError("El identificador de operación ya se usó con otros datos.", 409);
      }
      return productId;
    }

    const inserted = await client.query<{ id: number }>(
      `INSERT INTO stock_movements (product_id,delta,reason,note,request_key,created_at)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (request_key) WHERE request_key IS NOT NULL DO NOTHING RETURNING id`,
      [productId, delta, reason, note, requestKey, now],
    );
    if (!inserted.rowCount) {
      const raced = await client.query<{ product_id: number; delta: number; reason: string; note: string }>(
        "SELECT product_id,delta,reason,note FROM stock_movements WHERE request_key=$1", [requestKey],
      );
      const movement = raced.rows[0];
      if (!movement || Number(movement.product_id) !== productId || Number(movement.delta) !== delta || movement.reason !== reason || movement.note !== note) {
        throw new InventoryError("El identificador de operación ya se usó con otros datos.", 409);
      }
      return productId;
    }

    const changed = await client.query(
      `UPDATE products SET stock=COALESCE(stock,0)+$1,updated_at=$2,revision=revision+1
       WHERE id=$3 AND (stock IS NOT NULL OR $1>0 OR $4) AND COALESCE(stock,0)+$1>=0
       AND (NOT $4 OR (stock IS NULL AND revision=$5)) RETURNING id`,
      [delta, now, productId, initialCount, expectedRevision],
    );
    if (!changed.rowCount) throw new InventoryError("La existencia no puede quedar negativa o aún no se conoce.", 409);
    await client.query(
      "INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id) VALUES ('product',$1,'stock_adjustment',$2,$3,$4)",
      [productId, `${delta > 0 ? "+" : ""}${delta} · ${reason} · ${note}`, now, actorId],
    );
    return productId;
  });
}
