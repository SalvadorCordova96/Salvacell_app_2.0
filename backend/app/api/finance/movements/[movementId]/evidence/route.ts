import { deleteMovementEvidence, getMovementEvidence, uploadMovementEvidence } from "@/backend/http/finance-evidence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type RouteContext = { params: Promise<{ movementId: string }> };

export async function GET(request: Request, context: RouteContext) {
  return getMovementEvidence(request, (await context.params).movementId);
}

export async function POST(request: Request, context: RouteContext) {
  return uploadMovementEvidence(request, (await context.params).movementId);
}

export async function DELETE(request: Request, context: RouteContext) {
  return deleteMovementEvidence(request, (await context.params).movementId);
}
