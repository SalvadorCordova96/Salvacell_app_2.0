import { authorize } from "@/backend/http/auth";
import { CustomerHistoryError, listCustomerHistory } from "@/backend/http/customer-history";
import { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor || !canReadData("customers", actor.permissions)) return json({ error: "Tu cuenta no tiene permiso para consultar clientes." }, 403);
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id < 1) return json({ error: "El identificador del cliente no es válido." }, 400);
  const kind = new URL(request.url).searchParams.get("kind");
  const requiredScope = kind === "orders" ? "orders" : kind === "sales" ? "pos" : null;
  if (!requiredScope || !canReadData(requiredScope, actor.permissions)) return json({ error: "Tu cuenta no tiene permiso para consultar este historial." }, 403);
  try {
    const result = await listCustomerHistory(getDatabase(), id, new URL(request.url).searchParams);
    if (!result) return json({ error: "El cliente no existe." }, 404);
    return json(result);
  } catch (error) {
    if (error instanceof CustomerHistoryError) return json({ error: error.message }, 400);
    console.error("customer-history", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudo consultar el historial del cliente." }, 503);
  }
}
