import { authorize } from "@/backend/http/auth";
import { SaleError, getSaleById } from "@/backend/http/sales";
import { getDatabase } from "@/db";
import { canReadData } from "@/shared/access";
import { saleDetailSchema } from "@/shared/contracts/sales";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response) return response;
  if (!actor || !canReadData("pos", actor.permissions)) return json({ error: "Tu cuenta no tiene permiso para consultar ventas." }, 403);

  const { id } = await params;
  try {
    const sale = await getSaleById(getDatabase(), id);
    if (!sale) return json({ error: "La venta no existe." }, 404);
    const parsed = saleDetailSchema.safeParse(sale);
    if (!parsed.success) {
      console.error("sale-detail-contract", parsed.error.issues.map(issue => issue.path.join(".")));
      return json({ error: "La venta tiene un formato inesperado." }, 500);
    }
    return json(parsed.data);
  } catch (error) {
    if (error instanceof SaleError) return json({ error: error.message }, error.status);
    console.error("sale-detail", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudo recuperar el ticket." }, 503);
  }
}
