import { GETRules, POSTRules } from "@/backend/http/customer-messaging-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return GETRules(request);
}

export function POST(request: Request): Promise<Response> {
  return POSTRules(request);
}
