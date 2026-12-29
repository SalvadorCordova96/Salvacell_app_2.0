import { authorize } from "@/backend/http/auth";
import { OrderListError, listOrders } from "@/backend/http/order-list";
import { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export async function GET(request: Request) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor || !canReadData("orders", actor.permissions)) return json({ error: "Tu cuenta no tiene permiso para consultar órdenes." }, 403);
  try {
    return json(await listOrders(getDatabase(), new URL(request.url).searchParams));
  } catch (error) {
    if (error instanceof OrderListError) return json({ error: error.message }, error.status);
    console.error("order-list", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudieron consultar las órdenes." }, 503);
  }
}
