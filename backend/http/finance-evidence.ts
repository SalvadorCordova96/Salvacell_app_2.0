import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { currentActor, hasPermission, isSameOriginRequest } from "@/backend/http/auth";
import { getDatabase } from "@/db";
import { requestKey } from "@/backend/http/finance-common";

const maxFileBytes = 12_000_000;
const maxPixels = 40_000_000;
const allowedFormats = new Set(["jpeg", "png", "webp"]);
const responseHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
type DbRow = Record<string, unknown>;
type Scope = "business" | "personal";
type Movement = { id: number; scope: Scope; kind: string; source_type: string | null; debt_id: number | null; obligation_occurrence_id: number | null; reverses_movement_id: number | null };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: responseHeaders });
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function storageDirectory(): string {
  const configured = process.env.SALVACEL_PHOTO_STORAGE_DIR?.trim();
  if (!configured) throw new Error("Falta configurar el volumen privado de evidencia.");
  return resolve(configured);
}

function storageLimitBytes(): number {
  const configured = process.env.SALVACEL_PHOTO_MAX_STORAGE_BYTES?.trim();
  if (!configured) return 5 * 1024 * 1024 * 1024;
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit) || limit < 50 * 1024 * 1024) throw new Error("SALVACEL_PHOTO_MAX_STORAGE_BYTES debe ser un entero de al menos 50 MiB.");
  return limit;
}

async function ensureStorageDirectory(): Promise<string> {
  const directory = storageDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("El almacenamiento de evidencia no es un directorio privado válido.");
  await chmod(directory, 0o700);
  return directory;
}

function safeName(value: string): string {
  const name = Array.from(basename(value).replace(/[\u0000-\u001f\u007f"\\/]/g, "_").trim()).slice(0, 120).join("");
  return name || "comprobante";
}

function positiveId(value: string): number | null {
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function permissionFor(scope: Scope, write: boolean) {
  return scope === "personal" ? (write ? "finance.personal.write" : "finance.personal.read") : (write ? "finance.write" : "finance.read");
}

async function movementContext(request: Request, movementIdText: string, write: boolean) {
  const actor = await currentActor(request);
  if (!actor) return { response: json({ error: "Inicia sesión para continuar." }, 401) };
  const movementId = positiveId(movementIdText);
  if (!movementId) return { response: json({ error: "Movimiento inválido." }, 400) };
  const movement = await getDatabase().prepare(`SELECT id,scope,kind,source_type,debt_id,obligation_occurrence_id,reverses_movement_id
    FROM financial_movements WHERE id=?`).bind(movementId).first() as Movement | null;
  if (!movement) return { response: json({ error: "No se encontró el movimiento." }, 404) };
  const required = permissionFor(movement.scope, write);
  if (!hasPermission(actor, required)) return { response: json({ error: "Tu cuenta no tiene permiso para esta operación." }, 403) };
  return { actor, movement, movementId, response: null };
}

function eligibleMovement(movement: Movement): boolean {
  return ["income", "expense"].includes(movement.kind) && !movement.source_type && !movement.debt_id
    && !movement.obligation_occurrence_id && !movement.reverses_movement_id;
}

function evidenceResult(row: DbRow, movementId: number) {
  return {
    id: Number(row.id), movementId, originalName: String(row.original_name), contentType: String(row.content_type),
    sizeBytes: Number(row.size_bytes), createdAt: String(row.created_at),
  };
}

export async function uploadMovementEvidence(request: Request, movementIdText: string): Promise<Response> {
  if (request.method !== "POST" || !isSameOriginRequest(request)) return json({ error: "Origen o método no permitido." }, 403);
  const context = await movementContext(request, movementIdText, true);
  if (context.response) return context.response;
  const { actor, movement, movementId } = context;
  if (!actor || !movement || !movementId) return json({ error: "No autorizado." }, 401);
  if (!eligibleMovement(movement)) return json({ error: "El comprobante solo aplica a ingresos o gastos manuales." }, 409);
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > maxFileBytes + 200_000) return json({ error: "El comprobante supera el límite de 12 MB." }, 413);
  let form: FormData;
  try { form = await request.formData(); } catch { return json({ error: "No se pudo leer el comprobante." }, 400); }
  const file = form.get("file");
  if (!(file instanceof File) || file.size < 1 || file.size > maxFileBytes) return json({ error: "Selecciona una imagen de hasta 12 MB." }, 400);
  let key: string;
  try { key = requestKey(form.get("requestKey")); } catch (error) { return json({ error: error instanceof Error ? error.message : "Clave de operación inválida." }, 400); }
  let bytes: Buffer;
  try { bytes = Buffer.from(await file.arrayBuffer()); } catch { return json({ error: "No se pudo leer el archivo." }, 400); }
  let format: string | undefined;
  try {
    const metadata = await sharp(bytes, { failOn: "error", limitInputPixels: maxPixels, animated: false }).metadata();
    format = metadata.format;
    if (!format || !allowedFormats.has(format) || !metadata.width || !metadata.height) return json({ error: "Solo se aceptan imágenes JPG, PNG o WebP válidas." }, 415);
  } catch { return json({ error: "El archivo no es una imagen válida o está dañado." }, 415); }
  const contentType = format === "jpeg" ? "image/jpeg" : `image/${format}`;
  const extension = format === "jpeg" ? "jpg" : format;
  const digest = sha256(bytes);
  const storageKey = `${randomUUID()}.${extension}`;
  let directory = "";
  let writtenPath = "";
  try {
    directory = await ensureStorageDirectory();
    writtenPath = join(directory, storageKey);
    const database = getDatabase();
    const result = await database.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`salvacel-finance-evidence-key:${key}`]);
      const duplicate = await client.query<DbRow>(`SELECT id,movement_id,original_name,content_type,size_bytes,sha256,created_at
        FROM financial_movement_evidence WHERE request_key=$1`, [key]);
      if (duplicate.rows[0]) {
        const prior = duplicate.rows[0];
        if (Number(prior.movement_id) !== movementId || Number(prior.size_bytes) !== bytes.length
          || String(prior.content_type) !== contentType || String(prior.sha256) !== digest) throw new Error("EVIDENCE_REQUEST_CONFLICT");
        return { evidence: evidenceResult(prior, movementId), repeated: true };
      }
      const locked = await client.query<Movement>(`SELECT id,scope,kind,source_type,debt_id,obligation_occurrence_id,reverses_movement_id
        FROM financial_movements WHERE id=$1 FOR UPDATE`, [movementId]);
      const current = locked.rows[0];
      if (!current) throw new Error("EVIDENCE_MOVEMENT_MISSING");
      if (!eligibleMovement(current)) throw new Error("EVIDENCE_MOVEMENT_INELIGIBLE");
      const active = await client.query("SELECT 1 FROM financial_movement_evidence WHERE movement_id=$1 AND deleted_at IS NULL", [movementId]);
      if (active.rowCount) throw new Error("EVIDENCE_ALREADY_ACTIVE");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('salvacel-photo-storage-quota',0))");
      const limit = storageLimitBytes();
      const storage = await client.query<DbRow>(`SELECT
        COALESCE((SELECT SUM(size_bytes+thumbnail_size_bytes) FROM repair_photos),0)::bigint
        + COALESCE((SELECT SUM(size_bytes) FROM financial_movement_evidence),0)::bigint AS total_bytes`);
      if (Number(storage.rows[0]?.total_bytes || 0) + bytes.length > limit) throw new Error("EVIDENCE_STORAGE_LIMIT");
      await writeFile(writtenPath, bytes, { flag: "wx", mode: 0o600 });
      const now = new Date().toISOString();
      const inserted = await client.query<DbRow>(`INSERT INTO financial_movement_evidence
        (movement_id,request_key,storage_key,original_name,content_type,size_bytes,sha256,created_by_user_id,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING id,movement_id,original_name,content_type,size_bytes,sha256,created_at`,
      [movementId, key, storageKey, safeName(file.name), contentType, bytes.length, digest, actor.id, now]);
      const evidence = evidenceResult(inserted.rows[0], movementId);
      await client.query(`INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id)
        VALUES('finance_movement_evidence',$1,'uploaded',$2,$3,$4)`, [Number(inserted.rows[0].id), JSON.stringify({ movementId, contentType, sizeBytes: bytes.length, sha256: digest }), now, actor.id]);
      return { evidence, repeated: false };
    });
    if (result.repeated && writtenPath) await rm(writtenPath, { force: true });
    return json({ ok: true, ...result }, 201);
  } catch (error) {
    if (writtenPath) await rm(writtenPath, { force: true });
    if (error instanceof Error && error.message === "EVIDENCE_REQUEST_CONFLICT") return json({ error: "La clave de operación ya se usó con otro comprobante." }, 409);
    if (error instanceof Error && error.message === "EVIDENCE_MOVEMENT_MISSING") return json({ error: "No se encontró el movimiento." }, 404);
    if (error instanceof Error && error.message === "EVIDENCE_MOVEMENT_INELIGIBLE") return json({ error: "El comprobante solo aplica a ingresos o gastos manuales." }, 409);
    if (error instanceof Error && error.message === "EVIDENCE_ALREADY_ACTIVE") return json({ error: "Retira el comprobante activo antes de agregar otro." }, 409);
    if (error instanceof Error && error.message === "EVIDENCE_STORAGE_LIMIT") return json({ error: "Se alcanzó el límite local compartido de almacenamiento de fotos y comprobantes." }, 507);
    console.error("finance-evidence-upload", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "No se pudo guardar el comprobante." }, 503);
  }
}

export async function getMovementEvidence(request: Request, movementIdText: string): Promise<Response> {
  if (request.method !== "GET") return json({ error: "Método no permitido." }, 405);
  const context = await movementContext(request, movementIdText, false);
  if (context.response) return context.response;
  const movementId = context.movementId;
  if (!movementId) return json({ error: "Movimiento inválido." }, 400);
  const row = await getDatabase().prepare(`SELECT storage_key,original_name,content_type,size_bytes,deleted_at
    FROM financial_movement_evidence WHERE movement_id=? AND deleted_at IS NULL`).bind(movementId).first() as DbRow | null;
  if (!row) return json({ error: "No se encontró un comprobante activo." }, 404);
  const key = String(row.storage_key);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/.test(key)) return json({ error: "La referencia del comprobante no es válida." }, 500);
  try {
    const directory = storageDirectory();
    const info = await lstat(join(directory, key));
    if (!info.isFile() || info.isSymbolicLink()) return json({ error: "El archivo privado no está disponible." }, 404);
    const bytes = await readFile(join(directory, key));
    const name = safeName(String(row.original_name));
    const asciiName = name.replace(/[^\x20-\x7e]/g, "_");
    const headers = new Headers(responseHeaders);
    headers.set("Content-Type", String(row.content_type));
    headers.set("Content-Disposition", `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    headers.set("Content-Length", String(bytes.byteLength));
    return new Response(bytes, { headers });
  } catch { return json({ error: "El archivo privado no está disponible." }, 404); }
}

export async function deleteMovementEvidence(request: Request, movementIdText: string): Promise<Response> {
  if (request.method !== "DELETE" || !isSameOriginRequest(request)) return json({ error: "Origen o método no permitido." }, 403);
  const context = await movementContext(request, movementIdText, true);
  if (context.response) return context.response;
  const { actor, movement, movementId } = context;
  if (!actor || !movement || !movementId) return json({ error: "No autorizado." }, 401);
  if (!eligibleMovement(movement)) return json({ error: "El comprobante solo aplica a ingresos o gastos manuales." }, 409);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Solicitud inválida." }, 400);
    body = parsed as Record<string, unknown>;
  } catch { return json({ error: "Solicitud inválida." }, 400); }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 240) return json({ error: "Indica el motivo de baja, hasta 240 caracteres." }, 400);
  const now = new Date().toISOString();
  const deleted = await getDatabase().transaction(async client => {
    const movementLock = await client.query("SELECT id FROM financial_movements WHERE id=$1 FOR UPDATE", [movementId]);
    if (!movementLock.rowCount) return null;
    const evidence = await client.query<DbRow>(`UPDATE financial_movement_evidence SET deleted_at=$1,delete_reason=$2,deleted_by_user_id=$3
      WHERE movement_id=$4 AND deleted_at IS NULL RETURNING id`, [now, reason, actor.id, movementId]);
    if (!evidence.rows[0]) return null;
    const evidenceId = Number(evidence.rows[0].id);
    await client.query(`INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id)
      VALUES('finance_movement_evidence',$1,'removed',$2,$3,$4)`, [evidenceId, JSON.stringify({ movementId, reason }), now, actor.id]);
    return evidenceId;
  });
  if (deleted === null) return json({ error: "No se encontró un comprobante activo." }, 404);
  return json({ ok: true });
}
