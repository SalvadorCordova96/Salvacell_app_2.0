import { handleCustomerMessagingModelAdmin } from "@/backend/integrations/customer-whatsapp/model-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return handleCustomerMessagingModelAdmin(request);
}
