import { PATCHRuleById } from "@/backend/http/customer-messaging-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return PATCHRuleById(request, context);
}
