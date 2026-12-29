import { handlePostChannelDisconnect } from "@/backend/integrations/customer-whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return handlePostChannelDisconnect(request);
}
