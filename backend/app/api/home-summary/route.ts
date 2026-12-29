import { authorize } from "@/backend/http/auth";
import { getHomeSummary } from "@/backend/http/home-summary";
import { getDatabase } from "@/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor) return Response.json({ error: "Inicia sesión para consultar el resumen." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const summary = await getHomeSummary(getDatabase(), actor.permissions);
    return Response.json(summary, { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    console.error("home-summary", error instanceof Error ? error.name : "UnknownError");
    return Response.json({ error: "No se pudo cargar el resumen de Inicio." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
