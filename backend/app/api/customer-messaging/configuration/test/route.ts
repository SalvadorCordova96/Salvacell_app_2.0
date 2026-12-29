import { POSTTestConfiguration } from "@/backend/http/customer-messaging-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return POSTTestConfiguration(request);
}
