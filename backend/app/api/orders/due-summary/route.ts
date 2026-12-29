import { authorize } from "@/backend/http/auth";
import { getOrderDueSummary } from "@/backend/http/order-list";
import { getDatabase } from "@/db";
import { orderDueSummarySchema } from "@/shared/contracts/orders";
import { canReadData } from "@/shared/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor || !canReadData("orders", actor.permissions)) return Response.json({ error: "Tu cuenta no tiene permiso para consultar órdenes." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  try {
    return Response.json(orderDueSummarySchema.parse(await getOrderDueSummary(getDatabase())), { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    console.error("order-due-summary", error instanceof Error ? error.name : "UnknownError");
    return Response.json({ error: "No se pudieron consultar los saldos pendientes." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
