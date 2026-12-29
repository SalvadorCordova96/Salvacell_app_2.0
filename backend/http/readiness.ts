import type { PoolClient } from "pg";
import { getDatabase } from "@/db";
import { supplierMessageWorkerReadiness } from "@/backend/agent/supplier-message-worker";

export type WorkerReadiness = "disabled" | "scheduled" | "starting";
export type ReadinessCheck = () => Promise<void>;

async function checkDatabase(): Promise<void> {
  await getDatabase().transaction(async (client: PoolClient) => {
    await client.query("SET LOCAL statement_timeout = '1500ms'");
    await client.query("SELECT 1");
  });
}

export async function getReadinessResponse(
  probeDatabase: ReadinessCheck = checkDatabase,
  worker: WorkerReadiness = supplierMessageWorkerReadiness(),
): Promise<Response> {
  let database: "available" | "unavailable" = "available";
  try {
    await probeDatabase();
  } catch {
    database = "unavailable";
  }
  const ready = database === "available";
  return Response.json(
    { ready, checks: { database, supplierWorker: worker } },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}

export const dynamic = "force-dynamic";

export function GET(): Promise<Response> {
  return getReadinessResponse();
}
