import {
  GETConfiguration,
  PATCHConfiguration,
} from "@/backend/http/customer-messaging-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return GETConfiguration(request);
}

export function PATCH(request: Request): Promise<Response> {
  return PATCHConfiguration(request);
}
