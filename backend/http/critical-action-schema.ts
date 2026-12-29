import { z } from "zod";

const id = z.coerce.number().int().positive("Identificador inválido.");
const revision = z.coerce.number().int().nonnegative("Revisión inválida.");
const operationKey = z.string().regex(/^[a-zA-Z0-9-]{8,100}$/, "Identificador de operación inválido.");

const cancelOrderSchema = z.object({
  action: z.literal("status"),
  id,
  revision,
  status: z.literal("cancelada"),
  cancelReason: z.string().trim().min(1, "Falta el motivo de cancelación.").max(500),
  reopen: z.boolean().optional(),
}).passthrough();

const adjustStockSchema = z.object({
  action: z.literal("adjustStock"),
  productId: id,
  delta: z.coerce.number().int(),
  initialCount: z.boolean().optional(),
  expectedRevision: revision.optional(),
  reason: z.enum(["entrada", "merma", "ajuste"]),
  note: z.string().max(500).optional(),
  requestKey: operationKey,
}).passthrough();

const voidSaleSchema = z.object({
  action: z.literal("voidSale"),
  id,
  confirmation: z.literal("ANULAR"),
  reason: z.string().trim().min(1, "Falta el motivo de anulación.").max(500),
}).passthrough();

export function validateCriticalAction(body: Record<string, unknown>): string | null {
  if (body.action === "status" && body.status === "cancelada") {
    const result = cancelOrderSchema.safeParse(body);
    return result.success ? null : result.error.issues[0]?.message || "Solicitud inválida.";
  }
  if (body.action === "adjustStock") {
    const result = adjustStockSchema.safeParse(body);
    return result.success ? null : result.error.issues[0]?.message || "Solicitud inválida.";
  }
  if (body.action === "voidSale") {
    const result = voidSaleSchema.safeParse(body);
    return result.success ? null : result.error.issues[0]?.message || "Solicitud inválida.";
  }
  return null;
}
