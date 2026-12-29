import { authorize, isSameOriginRequest } from "@/backend/http/auth";
import { CustomerSearchError, searchCustomers, validateCustomerSearchInput } from "@/backend/http/customer-search";
import { getDatabase } from "@/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

const limitWindowMs = 60_000;
const limitRequestsPerWindow = 30;
const maxRateLimitActors = 500;
const actorWindows = new Map<number, { startedAt: number; count: number }>();

function withinRateLimit(actorId: number): boolean {
  const now = Date.now();
  for (const [id, window] of actorWindows) if (now - window.startedAt >= limitWindowMs) actorWindows.delete(id);

  let window = actorWindows.get(actorId);
  if (!window || now - window.startedAt >= limitWindowMs) {
    if (actorWindows.size >= maxRateLimitActors && !actorWindows.has(actorId)) {
      const oldest = actorWindows.keys().next().value;
      if (oldest !== undefined) actorWindows.delete(oldest);
    }
    window = { startedAt: now, count: 0 };
    actorWindows.set(actorId, window);
  }
  window.count += 1;
  return window.count <= limitRequestsPerWindow;
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Origen de solicitud no permitido." }, 403);

  const { actor, response } = await authorize(request, "customers.read");
  if (response) return response;
  if (!actor) return json({ error: "Inicia sesión para continuar." }, 401);
  if (!withinRateLimit(actor.id)) return json({ error: "Demasiadas búsquedas. Espera un minuto e inténtalo de nuevo." }, 429);

  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: "El formato de la solicitud no es válido." }, 415);
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 2048)) {
    return json({ error: "La búsqueda excede el tamaño permitido." }, 413);
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 2048) return json({ error: "La búsqueda excede el tamaño permitido." }, 413);
    body = JSON.parse(raw);
  } catch { return json({ error: "La solicitud JSON no es válida." }, 400); }

  try {
    const input = validateCustomerSearchInput(body);
    return json({ candidates: await searchCustomers(getDatabase(), input) });
  } catch (error) {
    if (error instanceof CustomerSearchError) return json({ error: error.message }, 400);
    console.error("customer-search", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudieron consultar coincidencias de clientes." }, 503);
  }
}
