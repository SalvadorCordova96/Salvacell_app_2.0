import { handlePostChannelEvents } from "@/backend/integrations/customer-whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return handlePostChannelEvents(request);
}
