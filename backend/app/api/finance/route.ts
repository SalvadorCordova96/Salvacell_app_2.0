import { authorize, currentActor, isSameOriginRequest } from "@/backend/http/auth";
import { financePermissionFor, FinanceError, readFinance, runFinanceAction } from "@/backend/http/finance";
import { FinancePlanningError } from "@/backend/http/finance-planning";
import { FinanceIntegrationError } from "@/backend/http/finance-integrations";
import { getDatabase } from "@/db";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function GET(request: Request) {
  const actor = await currentActor(request);
  if (!actor) return json({ error: "Inicia sesión para continuar." }, 401);
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") || "business";
  try {
    const result = await readFinance(getDatabase(), actor, scope as "business" | "personal", url.searchParams.get("offset") || 0, url.searchParams.get("q") || "", url.searchParams.get("period") || "month", url.searchParams.get("occurrenceOffset") || 0, url.searchParams.get("occurrenceView") || "all", url.searchParams.get("occurrenceLimit") || 50, url.searchParams.get("dashboardPeriod") || "month", url.searchParams.get("dashboardStartDate") || undefined, url.searchParams.get("dashboardEndDate") || undefined);
    return json(result);
  } catch (error) {
    if (error instanceof FinanceError || error instanceof FinancePlanningError || error instanceof FinanceIntegrationError) return json({ error: error.message }, error.status);
    console.error("finance-read", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudieron consultar las finanzas." }, 503);
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Origen de solicitud no permitido." }, 403);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Solicitud inválida." }, 400);
    body = parsed as Record<string, unknown>;
  } catch { return json({ error: "Solicitud inválida." }, 400); }
  let required: string;
  try { required = financePermissionFor(body, true); }
  catch (error) { if (error instanceof FinanceError) return json({ error: error.message }, error.status); return json({ error: "Área financiera no válida." }, 400); }
  const { actor, response } = await authorize(request, required);
  if (response || !actor) return response || json({ error: "Inicia sesión para continuar." }, 401);
  try {
    const result = await runFinanceAction(getDatabase(), body, actor);
    return json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof FinanceError || error instanceof FinancePlanningError || error instanceof FinanceIntegrationError) return json({ error: error.message }, error.status);
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23505") return json({ error: "Ya existe un registro con esos datos." }, 409);
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23503") return json({ error: "El registro relacionado ya no está disponible." }, 409);
    console.error("finance-write", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudo guardar la operación financiera." }, 503);
  }
}
