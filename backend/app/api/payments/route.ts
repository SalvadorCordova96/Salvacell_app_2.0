import { authorize } from "@/backend/http/auth";
import { PaymentListError, listPayments } from "@/backend/http/payment-list";
import { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor || !canReadData("payments", actor.permissions)) return Response.json({ error: "Tu cuenta no tiene permiso para consultar cobros." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  try {
    return Response.json(await listPayments(getDatabase(), new URL(request.url).searchParams), { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    if (error instanceof PaymentListError) return Response.json({ error: error.message }, { status: 400, headers: { "Cache-Control": "no-store" } });
    console.error("payment-list", error instanceof Error ? error.name : "UnknownError");
    return Response.json({ error: "No se pudo consultar el historial de cobros." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
