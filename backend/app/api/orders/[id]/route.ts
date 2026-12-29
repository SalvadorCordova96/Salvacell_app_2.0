import { getOrderDetail } from "@/backend/http/workshop-data";
import { authorize } from "@/backend/http/auth";
import { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";
import { orderDetailSchema } from "@/shared/contracts/orders";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor || !canReadData("orders", actor.permissions)) return json({ error: "Tu cuenta no tiene permiso para consultar órdenes." }, 403);

  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id < 1) return json({ error: "El identificador de la orden no es válido." }, 400);
  try {
    const order = await getOrderDetail(getDatabase(), id);
    if (!order) return json({ error: "La orden no existe." }, 404);
    const parsed = orderDetailSchema.safeParse(order);
    if (!parsed.success) {
      console.error("order-detail-contract", parsed.error.issues.map((issue) => issue.path.join(".")));
      return json({ error: "La orden tiene un formato inesperado. Actualiza los datos e inténtalo de nuevo." }, 500);
    }
    return json(parsed.data);
  } catch (error) {
    console.error("order-detail", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudo consultar la orden." }, 503);
  }
}
