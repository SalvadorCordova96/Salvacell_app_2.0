import { z } from "zod";
import {
  auditActorAction,
  currentActor,
  hasPermission,
  isSameOriginRequest,
  type WorkshopActor,
} from "@/backend/http/auth";
import { hasAnyPermission, MESSAGING_PERMISSIONS } from "@/shared/access";
import {
  channelStatusSchema,
  customerMessagingApiErrorSchema,
  qrLinkSessionSchema,
  type ChannelPort,
  type CustomerMessagingErrorCode,
} from "@/shared/customer-messaging/contracts";
import {
  getRegisteredChannelPort,
  getRegisteredDomainIngressPort,
  type DomainIngressPort,
} from "@/shared/customer-messaging/ports";
import {
  resolveDefaultWhatsappAccountId,
  validateAccountId,
  verifyChannelIngressRequest,
} from "./credentials";
import { CustomerChannelError } from "./errors";
import { computeChannelEventDedupKey } from "./normalizer";
import { createOpenClawChannelAdapter } from "./openclaw-adapter";
import { validateLinkSessionId } from "./qr-session-store";

export interface ChannelServiceDependencies {
  getChannelPort?: () => ChannelPort;
  getDomainIngressPort?: () => DomainIngressPort | null;
  resolveActor?: (request: Request) => Promise<WorkshopActor | null>;
  auditAction?: (actor: WorkshopActor, action: string) => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

const MAX_CONTROL_BODY_BYTES = 4_096;
const MAX_INGRESS_EVENT_BODY_BYTES = 65_536;

const startLinkBodySchema = z
  .object({
    accountId: z.string().trim().min(1).max(80).optional(),
    force: z.boolean().optional(),
  })
  .strict();

const disconnectBodySchema = z
  .object({
    accountId: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

const NO_CACHE_HEADERS: HeadersInit = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

let defaultOpenClawAdapter: ChannelPort | null = null;

export function resolveChannelPort(): ChannelPort {
  const registered = getRegisteredChannelPort();
  if (registered) return registered;
  if (!defaultOpenClawAdapter) {
    defaultOpenClawAdapter = createOpenClawChannelAdapter();
  }
  return defaultOpenClawAdapter;
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: NO_CACHE_HEADERS,
  });
}

function errorResponse(
  message: string,
  code: CustomerMessagingErrorCode,
  status: number,
  details?: Record<string, unknown>,
): Response {
  const payload = customerMessagingApiErrorSchema.parse({
    error: message.slice(0, 500),
    code,
    ...(details ? { details } : {}),
  });
  return jsonResponse(payload, status);
}

async function safeAudit(
  actor: WorkshopActor,
  action: string,
  deps?: ChannelServiceDependencies,
): Promise<void> {
  if (deps?.auditAction) {
    await deps.auditAction(actor, action);
    return;
  }
  try {
    await auditActorAction(actor, action, null);
  } catch (error) {
    console.error("customer-channel-audit", error instanceof Error ? error.name : "UnknownError");
  }
}

async function readOptionalJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: errorResponse("No se pudo leer el cuerpo de la solicitud.", "VALIDATION_ERROR", 400),
    };
  }
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    return {
      ok: false,
      response: errorResponse("El cuerpo de la solicitud excede el límite permitido.", "VALIDATION_ERROR", 413),
    };
  }
  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return {
      ok: false,
      response: errorResponse("El cuerpo de la solicitud no es JSON válido.", "VALIDATION_ERROR", 400),
    };
  }
}

function resolveRequestedAccountId(
  rawAccountId: string | null | undefined,
  env: NodeJS.ProcessEnv,
): { ok: true; accountId: string } | { ok: false; response: Response } {
  if (rawAccountId === undefined || rawAccountId === null || rawAccountId.trim() === "") {
    return { ok: true, accountId: resolveDefaultWhatsappAccountId(env) };
  }
  const valid = validateAccountId(rawAccountId);
  if (!valid) {
    return {
      ok: false,
      response: errorResponse("El identificador de cuenta WhatsApp no es válido.", "VALIDATION_ERROR", 400),
    };
  }
  return { ok: true, accountId: valid };
}

function handleCaughtChannelError(error: unknown, fallbackMessage: string): Response {
  if (error instanceof CustomerChannelError) {
    return errorResponse(error.message, error.code, error.httpStatus, error.details);
  }
  if (error instanceof z.ZodError) {
    return errorResponse("Los datos proporcionados no cumplen el contrato esperado.", "VALIDATION_ERROR", 400);
  }
  console.error("customer-channel-service", error instanceof Error ? error.name : "UnknownError");
  return errorResponse(fallbackMessage, "INTERNAL_ERROR", 503);
}

export async function handlePostChannelLink(
  request: Request,
  deps: ChannelServiceDependencies = {},
): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return errorResponse("Origen de solicitud no permitido.", "FORBIDDEN", 403);
  }

  const resolveActor = deps.resolveActor ?? currentActor;
  const actor = await resolveActor(request);
  if (!actor) {
    return errorResponse("Inicia sesión para continuar.", "UNAUTHORIZED", 401);
  }
  if (!hasPermission(actor, MESSAGING_PERMISSIONS.configure)) {
    return errorResponse(
      "Tu cuenta no tiene permiso para configurar o vincular el canal WhatsApp.",
      "FORBIDDEN",
      403,
    );
  }

  const parsedBody = await readOptionalJsonBody(request, MAX_CONTROL_BODY_BYTES);
  if (!parsedBody.ok) return parsedBody.response;

  const validated = startLinkBodySchema.safeParse(parsedBody.data);
  if (!validated.success) {
    return errorResponse("Solicitud de vinculación QR inválida.", "VALIDATION_ERROR", 400);
  }

  const env = deps.env ?? process.env;
  const account = resolveRequestedAccountId(validated.data.accountId, env);
  if (!account.ok) return account.response;

  try {
    const port = (deps.getChannelPort ?? resolveChannelPort)();
    const session = await port.startLink({
      accountId: account.accountId,
      actorUserId: actor.id,
      force: validated.data.force ?? false,
    });
    const safeSession = qrLinkSessionSchema.parse(session);
    await safeAudit(actor, "customer_messaging_channel_link_started", deps);
    return jsonResponse(safeSession, 200);
  } catch (error) {
    return handleCaughtChannelError(error, "No se pudo iniciar la sesión de vinculación QR.");
  }
}

export async function handleGetChannelLink(
  request: Request,
  rawLinkSessionId: string,
  deps: ChannelServiceDependencies = {},
): Promise<Response> {
  const resolveActor = deps.resolveActor ?? currentActor;
  const actor = await resolveActor(request);
  if (!actor) {
    return errorResponse("Inicia sesión para continuar.", "UNAUTHORIZED", 401);
  }
  if (!hasPermission(actor, MESSAGING_PERMISSIONS.configure)) {
    return errorResponse(
      "Tu cuenta no tiene permiso para consultar sesiones QR del canal WhatsApp.",
      "FORBIDDEN",
      403,
    );
  }

  const linkSessionId = validateLinkSessionId(rawLinkSessionId);
  if (!linkSessionId) {
    return errorResponse("El identificador de sesión QR no es válido.", "VALIDATION_ERROR", 400);
  }

  const env = deps.env ?? process.env;
  let queryAccountId: string | null = null;
  try {
    queryAccountId = new URL(request.url).searchParams.get("accountId");
  } catch {
    queryAccountId = null;
  }
  const account = resolveRequestedAccountId(queryAccountId, env);
  if (!account.ok) return account.response;

  try {
    const port = (deps.getChannelPort ?? resolveChannelPort)();
    const session = await port.getLinkStatus({
      linkSessionId,
      accountId: account.accountId,
      actorUserId: actor.id,
    });
    const safeSession = qrLinkSessionSchema.parse(session);
    return jsonResponse(safeSession, 200);
  } catch (error) {
    return handleCaughtChannelError(error, "No se pudo consultar el estado de vinculación QR.");
  }
}

export async function handleDeleteChannelLink(
  request: Request,
  rawLinkSessionId: string,
  deps: ChannelServiceDependencies = {},
): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return errorResponse("Origen de solicitud no permitido.", "FORBIDDEN", 403);
  }

  const resolveActor = deps.resolveActor ?? currentActor;
  const actor = await resolveActor(request);
  if (!actor) {
    return errorResponse("Inicia sesión para continuar.", "UNAUTHORIZED", 401);
  }
  if (!hasPermission(actor, MESSAGING_PERMISSIONS.configure)) {
    return errorResponse(
      "Tu cuenta no tiene permiso para cancelar sesiones QR del canal WhatsApp.",
      "FORBIDDEN",
      403,
    );
  }

  const linkSessionId = validateLinkSessionId(rawLinkSessionId);
  if (!linkSessionId) {
    return errorResponse("El identificador de sesión QR no es válido.", "VALIDATION_ERROR", 400);
  }

  const env = deps.env ?? process.env;
  let queryAccountId: string | null = null;
  try {
    queryAccountId = new URL(request.url).searchParams.get("accountId");
  } catch {
    queryAccountId = null;
  }
  const account = resolveRequestedAccountId(queryAccountId, env);
  if (!account.ok) return account.response;

  try {
    const port = (deps.getChannelPort ?? resolveChannelPort)();
    const session = await port.cancelLink({
      linkSessionId,
      accountId: account.accountId,
      actorUserId: actor.id,
    });
    const safeSession = qrLinkSessionSchema.parse(session);
    await safeAudit(actor, "customer_messaging_channel_link_cancelled", deps);
    return jsonResponse(safeSession, 200);
  } catch (error) {
    return handleCaughtChannelError(error, "No se pudo cancelar la sesión de vinculación QR.");
  }
}

export async function handleGetChannelStatus(
  request: Request,
  deps: ChannelServiceDependencies = {},
): Promise<Response> {
  const resolveActor = deps.resolveActor ?? currentActor;
  const actor = await resolveActor(request);
  if (!actor) {
    return errorResponse("Inicia sesión para continuar.", "UNAUTHORIZED", 401);
  }
  if (
    !hasAnyPermission(actor.permissions, [
      MESSAGING_PERMISSIONS.read,
      MESSAGING_PERMISSIONS.configure,
    ])
  ) {
    return errorResponse(
      "Tu cuenta no tiene permiso para consultar el estado del canal WhatsApp.",
      "FORBIDDEN",
      403,
    );
  }

  const env = deps.env ?? process.env;
  let queryAccountId: string | null = null;
  try {
    queryAccountId = new URL(request.url).searchParams.get("accountId");
  } catch {
    queryAccountId = null;
  }
  const account = resolveRequestedAccountId(queryAccountId, env);
  if (!account.ok) return account.response;

  try {
    const port = (deps.getChannelPort ?? resolveChannelPort)();
    const status = await port.getStatus({ accountId: account.accountId });
    const safeStatus = channelStatusSchema.parse(status);
    return jsonResponse(safeStatus, 200);
  } catch (error) {
    return handleCaughtChannelError(error, "No se pudo consultar el estado del canal WhatsApp.");
  }
}

export async function handlePostChannelDisconnect(
  request: Request,
  deps: ChannelServiceDependencies = {},
): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return errorResponse("Origen de solicitud no permitido.", "FORBIDDEN", 403);
  }

  const resolveActor = deps.resolveActor ?? currentActor;
  const actor = await resolveActor(request);
  if (!actor) {
    return errorResponse("Inicia sesión para continuar.", "UNAUTHORIZED", 401);
  }
  if (!hasPermission(actor, MESSAGING_PERMISSIONS.configure)) {
    return errorResponse(
      "Tu cuenta no tiene permiso para desconectar el canal WhatsApp.",
      "FORBIDDEN",
      403,
    );
  }

  const parsedBody = await readOptionalJsonBody(request, MAX_CONTROL_BODY_BYTES);
  if (!parsedBody.ok) return parsedBody.response;

  const validated = disconnectBodySchema.safeParse(parsedBody.data);
  if (!validated.success) {
    return errorResponse("Solicitud de desconexión inválida.", "VALIDATION_ERROR", 400);
  }

  const env = deps.env ?? process.env;
  const account = resolveRequestedAccountId(validated.data.accountId, env);
  if (!account.ok) return account.response;

  try {
    const port = (deps.getChannelPort ?? resolveChannelPort)();
    const status = await port.disconnect({
      accountId: account.accountId,
      actorUserId: actor.id,
    });
    const safeStatus = channelStatusSchema.parse(status);
    await safeAudit(actor, "customer_messaging_channel_disconnected", deps);
    return jsonResponse(safeStatus, 200);
  } catch (error) {
    return handleCaughtChannelError(error, "No se pudo desconectar el canal WhatsApp.");
  }
}

export async function handlePostChannelEvents(
  request: Request,
  deps: ChannelServiceDependencies = {},
): Promise<Response> {
  // Service-to-service Bearer auth ONLY; browser session cookies are never accepted.
  const env = deps.env ?? process.env;
  const verification = verifyChannelIngressRequest(request, env);
  if (verification.status === "not_configured") {
    return errorResponse(
      "Ingreso de eventos del canal deshabilitado; falta configurar SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE.",
      "NOT_CONFIGURED",
      503,
    );
  }
  if (verification.status === "unauthorized") {
    return errorResponse("No autorizado.", "UNAUTHORIZED", 401);
  }

  const parsedBody = await readOptionalJsonBody(request, MAX_INGRESS_EVENT_BODY_BYTES);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const port = (deps.getChannelPort ?? resolveChannelPort)();
    const normalizedEvent = port.normalizeInboundPayload(parsedBody.data);
    const domainIngress = (deps.getDomainIngressPort ?? getRegisteredDomainIngressPort)();
    if (!domainIngress) {
      return errorResponse(
        "El puerto de ingreso del dominio de mensajería no está conectado todavía.",
        "NOT_CONFIGURED",
        503,
      );
    }

    const ingressResult = await domainIngress.ingestNormalizedEvent(normalizedEvent);
    return jsonResponse(
      {
        ok: true,
        eventType: normalizedEvent.type,
        dedupKey: computeChannelEventDedupKey(normalizedEvent),
        deduplicated: ingressResult.deduplicated,
        conversationId: ingressResult.conversationId,
        messageId: ingressResult.messageId,
        revision: ingressResult.revision,
      },
      200,
    );
  } catch (error) {
    return handleCaughtChannelError(error, "No se pudo procesar el evento entrante del canal.");
  }
}
