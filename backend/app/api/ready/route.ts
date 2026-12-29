import { GET as readiness } from "@/backend/http/readiness";

export const dynamic = "force-dynamic";

export function GET() {
  return readiness();
}
