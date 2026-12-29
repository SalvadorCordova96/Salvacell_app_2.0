import { randomUUID } from "node:crypto";
import { getDatabase } from "@/db";
import { extractLocal, previewLocal, localVoiceConfigured, localVoiceReachable, localSpeechModelReachable, localTextModelReachable, transcribeLocalAudio, type VoicePreview } from "@/backend/http/local-voice";
import { authorize, hasPermission, isSameOriginRequest, type WorkshopActor } from "@/backend/http/auth";

const maxTranscriptLength = 12_000;
const json = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
const cleanupKey = Symbol.for("salvacel.operator-transcription-cleanup");
type CleanupGlobal = typeof globalThis & { [cleanupKey]?: NodeJS.Timeout };
type TranscriptionRow = {
  id: number;
  status: string;
  created_at: string;
  expires_at: string;
  transcript_text: string | null;
  extracted_fields: Record<string, string> | string | null;
};
const rateWindows = new Map<number, { startedAt: number; count: number }>();
const previewRateWindows = new Map<number, { startedAt: number; count: number }>();
const audioRateWindows = new Map<number, { startedAt: number; count: number }>();
const captureSessionsKey = Symbol.for("salvacel.operator-transcription-capture-sessions");
type CaptureSessionsGlobal = typeof globalThis & { [captureSessionsKey]?: Map<string, { actorId: number; expiresAt: number }> };
const captureSessions = ((globalThis as CaptureSessionsGlobal)[captureSessionsKey] ??= new Map());
const maxAudioBytes = 512 * 1024;

function consumeRate(windowMap: Map<number, { startedAt: number; count: number }>, actorId: number, limit: number) {
  const now = Date.now();
  const current = windowMap.get(actorId);
  if (!current || now - current.startedAt >= 60_000) {
    windowMap.set(actorId, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

function canUseTranscriptions(actor: WorkshopActor) {
  return hasPermission(actor, "orders.write") || hasPermission(actor, "quotes.write");
}

async function actorFor(request: Request) {
  const { actor, response } = await authorize(request, "workshop.read");
  if (response || !actor) return { actor: null, response: response || json({ error: "Inicia sesión para continuar." }, 401) };
  if (!canUseTranscriptions(actor)) return { actor: null, response: json({ error: "Tu cuenta no puede preparar órdenes ni presupuestos." }, 403) };
  return { actor, response: null };
}

function fieldsValue(value: TranscriptionRow["extracted_fields"]): Record<string, string> | null {
  if (!value) return null;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, string> : null;
    } catch { return null; }
  }
  return value;
}

function card(row: TranscriptionRow) {
  const fields = row.status === "pendiente" ? fieldsValue(row.extracted_fields) : null;
  const name = fields ? [fields.firstName, fields.lastName].filter(Boolean).join(" ") : "";
  const device = fields ? [fields.brand, fields.model].filter(Boolean).join(" ") : "";
  const need = fields?.problem || fields?.repairType || fields?.intent || "";
  return {
    id: Number(row.id),
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    hasTranscript: Boolean(row.transcript_text),
    fields,
    summary: [name || "Cliente no identificado", device || "Equipo no identificado", need || "Necesidad por revisar"].join(" · "),
  };
}

async function expireOperatorRows(actor: WorkshopActor) {
  const database = getDatabase();
  const now = new Date().toISOString();
  await database.transaction(async (client) => {
    const expired = await database.prepare(`UPDATE operator_transcriptions
      SET status='caducada',transcript_text=NULL,extracted_fields=NULL
      WHERE operator_user_id=? AND status='pendiente' AND expires_at<=?
      RETURNING id`).bind(actor.id, now).all(client);
    for (const row of expired.results) {
      await database.prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
        VALUES ('api',?,'operator_transcription_expired','Operación autorizada por la API.',?,?)`)
        .bind(Number(row.id), now, actor.id).run(client);
    }
  });
}

async function interpretAndSave(actor: WorkshopActor, id: number, transcript: string) {
  const fields = await extractLocal(transcript);
  const database = getDatabase();
  const now = new Date().toISOString();
  await database.transaction(async (client) => {
    const updated = await database.prepare(`UPDATE operator_transcriptions SET extracted_fields=?
      WHERE id=? AND operator_user_id=? AND status='pendiente' AND expires_at>?
      RETURNING id`).bind(JSON.stringify(fields), id, actor.id, now).all(client);
    if (!updated.results.length) throw new Error("La ficha venció o ya no está disponible.");
    await database.prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
      VALUES ('api',?,'operator_transcription_interpreted','Operación autorizada por la API.',?,?)`)
      .bind(id, now, actor.id).run(client);
  });
  return fields;
}

function safeError(error: unknown) {
  if (error instanceof Error && error.message.includes("venció")) return error.message;
  return "No se pudo interpretar la transcripción. Se conservó temporalmente para reintentar o descartar.";
}

export async function GETTranscriptions(request: Request) {
  const { actor, response } = await actorFor(request);
  if (response || !actor) return response || json({ error: "Inicia sesión para continuar." }, 401);
  await expireOperatorRows(actor);
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    if (!/^\d{1,10}$/.test(id)) return json({ error: "Ficha inválida." }, 400);
    const row = await getDatabase().prepare(`SELECT id,status,created_at,expires_at,transcript_text,extracted_fields
      FROM operator_transcriptions WHERE id=? AND operator_user_id=? AND status='pendiente'`)
      .bind(Number(id), actor.id).first() as TranscriptionRow | null;
    if (!row?.transcript_text) return json({ error: "La transcripción no está disponible." }, 404);
    await getDatabase().prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
      VALUES ('api',?,'operator_transcription_viewed','Operación autorizada por la API.',?,?)`)
      .bind(Number(id), new Date().toISOString(), actor.id).run();
    return json({ ...card(row), transcript: row.transcript_text });
  }
  const rows = await getDatabase().prepare(`SELECT id,status,created_at,expires_at,transcript_text,extracted_fields
    FROM operator_transcriptions WHERE operator_user_id=? ORDER BY created_at DESC,id DESC LIMIT 30`)
    .bind(actor.id).all();
  const [textModelReady, speechModelReady] = await Promise.all([localTextModelReachable(), localSpeechModelReachable()]);
  return json({
    enabled: textModelReady,
    speechReady: speechModelReady,
    privacyNotice: process.env.SALVACEL_TRANSCRIPTION_PRIVACY_NOTICE?.trim() || "",
    items: rows.results.map((row) => card(row as TranscriptionRow)),
  });
}

export async function POSTTranscriptions(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Origen de solicitud no permitido." }, 403);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(request.url).hostname)) return json({ error: 'La captura de voz requiere acceso desde este equipo.' }, 403);
  const { actor, response } = await actorFor(request);
  if (response || !actor) return response || json({ error: "Inicia sesión para continuar." }, 401);
  const contentType = request.headers.get('content-type') || '';
  if (contentType.startsWith('audio/wav')) {
    if (!consumeRate(audioRateWindows, actor.id, 24)) return json({ error: 'La transcripción está recibiendo fragmentos demasiado rápido. Espera un momento.' }, 429);
    const captureId = request.headers.get('x-salvacel-capture') || '';
    const session = captureSessions.get(captureId);
    if (!session || session.actorId !== actor.id || session.expiresAt <= Date.now()) {
      captureSessions.delete(captureId);
      return json({ error: 'La sesión local de captura venció. Puedes continuar con notas manuales.' }, 409);
    }
    const declaredSize = Number(request.headers.get('content-length') || 0);
    if (declaredSize < 44 || declaredSize > maxAudioBytes) return json({ error: 'El fragmento de audio excede el límite permitido.' }, 413);
    let audio: Uint8Array;
    try { audio = new Uint8Array(await request.arrayBuffer()); }
    catch { return json({ error: 'No se pudo leer el fragmento de audio.' }, 400); }
    if (audio.length < 44 || audio.length > maxAudioBytes) return json({ error: 'El fragmento de audio excede el límite permitido.' }, 413);
    try { return json({ text: await transcribeLocalAudio(audio) }); }
    catch { return json({ error: 'El motor local no pudo transcribir este fragmento. Puedes corregirlo o continuar manualmente.' }, 503); }
  }
  if (!consumeRate(rateWindows, actor.id, 16)) return json({ error: "Alcanzaste el límite temporal de solicitudes de transcripción. Espera un minuto e inténtalo de nuevo." }, 429);
  if (contentType.startsWith('multipart/form-data')) return json({ error: 'El audio debe enviarse en fragmentos WAV locales.' }, 415);
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > maxTranscriptLength + 18_000) return json({ error: "La solicitud de análisis supera el límite permitido." }, 413);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Solicitud inválida." }, 400);
    body = parsed as Record<string, unknown>;
  } catch { return json({ error: "Solicitud inválida." }, 400); }

  const database = getDatabase();
  const now = new Date().toISOString();
  if (body.action === "start" || body.action === "discardCapture") {
    const captureId = typeof body.captureId === 'string' ? body.captureId : '';
    if (body.action === "start" && !await localVoiceReachable()) {
      return json({ error: "Los servicios de voz local no están disponibles o el aviso no está aprobado." }, 503);
    }
    if (body.action === "start" && body.customerInformed !== true) return json({ error: 'Confirma que el cliente recibió el aviso antes de iniciar la captura.' }, 409);
    if (body.action === "start") {
      const id = randomUUID();
      captureSessions.set(id, { actorId: actor.id, expiresAt: Date.now() + 11 * 60_000 });
      await database.prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
        VALUES ('api',NULL,'operator_transcription_started','Operación autorizada por la API.',?,?)`).bind(now, actor.id).run();
      return json({ ok: true, captureId: id });
    }
    const active = captureSessions.get(captureId);
    if (active?.actorId === actor.id) captureSessions.delete(captureId);
    const action = "operator_transcription_capture_discarded";
    await database.prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
      VALUES ('api',NULL,?,'Operación autorizada por la API.',?,?)`).bind(action, now, actor.id).run();
    return json({ ok: true });
  }

  if (body.action === 'finishCapture') {
    const captureId = typeof body.captureId === 'string' ? body.captureId : '';
    const active = captureSessions.get(captureId);
    if (!active || active.actorId !== actor.id || active.expiresAt <= Date.now()) {
      captureSessions.delete(captureId);
      return json({ error: 'La sesión de captura ya venció.' }, 409);
    }
    captureSessions.delete(captureId);
    await database.prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
      VALUES ('api',NULL,'operator_transcription_finished','Operación autorizada por la API.',?,?)`).bind(now, actor.id).run();
    return json({ ok: true });
  }

  if (!localVoiceConfigured() && body.action !== 'discard') return json({ error: "La transcripción local no está configurada o el aviso no está aprobado." }, 503);

  if (body.action === 'preview') {
    const previousPreview = body.previousPreview && typeof body.previousPreview === 'object' && !Array.isArray(body.previousPreview)
      ? body.previousPreview as VoicePreview
      : null;
    const previousSize = previousPreview ? JSON.stringify(previousPreview).length : 0;
    const fullReview = body.fullReview === true;
    const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
    const corrections = typeof body.corrections === 'string' ? body.corrections : '';
    if (typeof body.transcript !== 'string' || (!transcript && !corrections && !previousPreview) || transcript.length > maxTranscriptLength || corrections.length > 3000 || (body.fullReview !== undefined && typeof body.fullReview !== 'boolean') || previousSize > 12_000) {
      return json({ error: 'Texto o correcciones inválidos.' }, 400);
    }
    if (!consumeRate(previewRateWindows, actor.id, 10)) return json({ error: 'El resumen se actualiza hasta diez veces por minuto; conserva el último mientras llega la siguiente actualización.' }, 429);
    try { return json({ preview: await previewLocal(transcript, corrections, fullReview ? null : previousPreview, fullReview) }); }
    catch { return json({ error: 'No se pudo actualizar el resumen con el modelo local.' }, 503); }
  }

  if (body.action === "create") {
    if (typeof body.transcript !== "string" || !body.transcript.trim() || body.transcript.trim().length > maxTranscriptLength) {
      return json({ error: "La transcripción debe contener entre 1 y 12 000 caracteres." }, 400);
    }
    const transcript = body.transcript.trim();
    let fields: Record<string, string>;
    try { fields = await extractLocal(transcript); }
    catch { return json({ error: "No se pudo interpretar con el modelo local. El texto permanece en la pantalla para reintentar o descartar." }, 503); }
    // New drafts stay in the browser's active session; no transcript or extracted
    // customer fields are stored in PostgreSQL or recorded in audit details.
    return json({ fields });
  }

  const id = Number(body.id);
  if (!Number.isSafeInteger(id) || id < 1) return json({ error: "Ficha inválida." }, 400);
  const row = await database.prepare(`SELECT id,transcript_text FROM operator_transcriptions
    WHERE id=? AND operator_user_id=? AND status='pendiente' AND expires_at>?`)
    .bind(id, actor.id, now).first() as { id: number; transcript_text: string | null } | null;
  if (!row) return json({ error: "La ficha ya no está pendiente o venció." }, 404);
  if (body.action === "retry") {
    if (!row.transcript_text) return json({ error: "No hay transcripción disponible para reintentar." }, 409);
    try {
      const fields = await interpretAndSave(actor, id, row.transcript_text);
      return json({ id, status: "pendiente", fields });
    } catch (error) {
      return json({ id, status: "pendiente", interpretationPending: true, error: safeError(error) }, 503);
    }
  }
  if (body.action === "discard") {
    await database.transaction(async (client) => {
      const discarded = await database.prepare(`UPDATE operator_transcriptions SET status='descartada',
        transcript_text=NULL,extracted_fields=NULL,discarded_at=?
        WHERE id=? AND operator_user_id=? AND status='pendiente' AND expires_at>?
        RETURNING id`).bind(now, id, actor.id, now).all(client);
      if (!discarded.results.length) throw new Error("La ficha ya no está pendiente.");
      await database.prepare(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
        VALUES ('api',?,'operator_transcription_discarded','Operación autorizada por la API.',?,?)`)
        .bind(id, now, actor.id).run(client);
    });
    return json({ id, status: "descartada" });
  }
  return json({ error: "Acción de transcripción desconocida." }, 400);
}

export async function consumeTranscriptionAfterDocument(actorId: number, transcriptionId: number, documentType: "order" | "quote", documentId: number) {
  const database = getDatabase();
  const now = new Date().toISOString();
  const table = documentType === "order" ? "orders" : "quotes";
  return database.transaction(async (client) => {
    const document = await client.query<{ id: number }>(`SELECT id FROM ${table} WHERE id=$1`, [documentId]);
    if (!document.rows.length) throw new Error("No se confirmó la creación del documento.");
    const existing = await client.query<{ status: string; used_document_type: string | null; used_document_id: number | null }>(
      `SELECT status,used_document_type,used_document_id FROM operator_transcriptions WHERE id=$1 AND operator_user_id=$2 FOR UPDATE`,
      [transcriptionId, actorId],
    );
    const current = existing.rows[0];
    if (current?.status === "usada" && current.used_document_type === documentType && Number(current.used_document_id) === documentId) return true;
    const consumed = await client.query<{ id: number }>(`UPDATE operator_transcriptions SET status='usada',
      transcript_text=NULL,extracted_fields=NULL,used_at=$1,used_document_type=$4,used_document_id=$5
      WHERE id=$2 AND operator_user_id=$3 AND status='pendiente' AND expires_at>$1
      RETURNING id`, [now, transcriptionId, actorId, documentType, documentId]);
    if (!consumed.rows.length) throw new Error("La ficha no está pendiente, venció o pertenece a otro operador.");
    await client.query(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id)
      VALUES ('api',$1,'operator_transcription_used','Operación autorizada por la API.',$2,$3)`, [transcriptionId, now, actorId]);
    return true;
  });
}

export async function expireAllOperatorTranscriptions() {
  const database = getDatabase();
  const now = new Date().toISOString();
  await database.transaction(async (client) => {
    const expired = await database.prepare(`UPDATE operator_transcriptions SET status='caducada',
      transcript_text=NULL,extracted_fields=NULL
      WHERE status='pendiente' AND expires_at<=?
      RETURNING id,operator_user_id`).bind(now).all(client);
    for (const row of expired.results) {
      await database.prepare(`INSERT INTO audit_log
        (entity,entity_id,action,detail,created_at,actor_user_id)
        VALUES ('api',?,'operator_transcription_expired','Operación autorizada por la API.',?,?)`)
        .bind(Number(row.id), now, Number(row.operator_user_id)).run(client);
    }
  });
}

export function startOperatorTranscriptionCleanup() {
  const shared = globalThis as CleanupGlobal;
  if (shared[cleanupKey]) return;
  const run = () => {
    void expireAllOperatorTranscriptions().catch((error: unknown) => {
      console.error("operator-transcription-cleanup", error instanceof Error ? error.name : "UnknownError");
    });
  };
  const timer = setInterval(run, 5 * 60 * 1000);
  timer.unref();
  shared[cleanupKey] = timer;
  run();
}
