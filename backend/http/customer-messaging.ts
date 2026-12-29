import { authorize, isSameOriginRequest, type WorkshopActor } from "@/backend/http/auth";
import { resolveOpenClawTestProposalCallback } from "@/backend/agent/customer-messaging";
import {
  CustomerMessagingDomainError,
  approveAndSend,
  assignConversation,
  confirmCustomer,
  constantTimeSecretMatches,
  extractBearerToken,
  getConversationMessages,
  listConversations,
  listEvents,
  readSecretFromEnvFile,
  receiveAgentProposalCallback,
  requestProposal,
  resolveConversation,
  type CustomerMessagingServiceDeps,
} from "@/backend/customer-messaging-domain";
import { MESSAGING_PERMISSIONS } from "@/shared/access";
import {
  agentProposalCallbackSchema,
  approveAndSendRequestSchema,
  assignConversationRequestSchema,
  confirmCustomerRequestSchema,
  customerMessagingApiErrorSchema,
  requestProposalSchema,
  resolveConversationRequestSchema,
  type CustomerMessagingErrorCode,
} from "@/shared/customer-messaging/contracts";

const MAX_JSON_BODY_BYTES = 32_768;

type AuthorizeFn = (
  request: Request,
  permission: string,
) => Promise<{ actor: WorkshopActor | null; response: Response | null }>;

export interface CustomerMessagingHttpDeps extends CustomerMessagingServiceDeps {
  authorizeFn?: AuthorizeFn;
  isSameOriginFn?: (request: Request) => boolean;
  readCallbackSecretFn?: () => string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function apiErrorResponse(
  status: number,
  code: CustomerMessagingErrorCode,
  message: string,
  details?: Record<string, unknown>,
): Response {
  const payload = customerMessagingApiErrorSchema.parse({
    error: message.slice(0, 500),
    code,
    ...(details ? { details } : {}),
  });
  return jsonResponse(payload, status);
}

function handleCaughtError(label: string, error: unknown): Response {
  if (error instanceof CustomerMessagingDomainError) {
    return jsonResponse(error.toApiError(), error.status);
  }
  console.error(`customer-messaging:${label}`, error instanceof Error ? error.name : "UnknownError");
  return apiErrorResponse(503, "INTERNAL_ERROR", "No se pudo completar la operación de mensajería.");
}

function parseConversationId(rawId: string): number | null {
  if (!/^\d{1,12}$/.test(rawId)) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

async function readStrictJsonBody(request: Request): Promise<unknown> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "No se pudo leer el cuerpo de la solicitud.");
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_JSON_BODY_BYTES) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El cuerpo de la solicitud excede el límite permitido.");
  }
  if (!rawText.trim()) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "Falta el cuerpo JSON de la solicitud.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El cuerpo JSON no es válido.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "Se esperaba un objeto JSON.");
  }
  return parsed;
}

async function authorizeSession(
  request: Request,
  permission: string,
  authorizeFn: AuthorizeFn,
): Promise<{ actor: WorkshopActor; errorResponse: null } | { actor: null; errorResponse: Response }> {
  const { actor, response } = await authorizeFn(request, permission);
  if (response || !actor) {
    const status = response?.status === 403 ? 403 : 401;
    return {
      actor: null,
      errorResponse: apiErrorResponse(
        status,
        status === 403 ? "FORBIDDEN" : "UNAUTHORIZED",
        status === 403
          ? "Tu cuenta no tiene permiso para esta operación de mensajería."
          : "Inicia sesión para continuar.",
      ),
    };
  }
  return { actor, errorResponse: null };
}

export function createCustomerMessagingHttpHandlers(deps: CustomerMessagingHttpDeps = {}) {
  const authFn = deps.authorizeFn ?? authorize;
  const sameOriginFn = deps.isSameOriginFn ?? isSameOriginRequest;
  const readCallbackSecret = deps.readCallbackSecretFn
    ?? (() => readSecretFromEnvFile("SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE"));

  return {
    async GETConversations(request: Request): Promise<Response> {
      try {
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.read, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const url = new URL(request.url);
        const page = await listConversations(auth.actor, url.searchParams, deps);
        return jsonResponse(page, 200);
      } catch (error) {
        return handleCaughtError("list-conversations", error);
      }
    },

    async GETConversationMessages(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.read, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const { id: rawId } = await context.params;
        const conversationId = parseConversationId(rawId);
        if (conversationId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de conversación no es válido.");
        }
        const url = new URL(request.url);
        const page = await getConversationMessages(auth.actor, conversationId, url.searchParams, deps);
        return jsonResponse(page, 200);
      } catch (error) {
        return handleCaughtError("get-messages", error);
      }
    },

    async POSTConfirmCustomer(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.send, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const { id: rawId } = await context.params;
        const conversationId = parseConversationId(rawId);
        if (conversationId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de conversación no es válido.");
        }
        const rawBody = await readStrictJsonBody(request);
        const parsed = confirmCustomerRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "Los datos para confirmar el cliente no son válidos.", {
            issues: parsed.error.issues.map((issue) => issue.path.join(".")),
          });
        }
        const result = await confirmCustomer(auth.actor, conversationId, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("confirm-customer", error);
      }
    },

    async POSTAssignConversation(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.send, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const { id: rawId } = await context.params;
        const conversationId = parseConversationId(rawId);
        if (conversationId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de conversación no es válido.");
        }
        const rawBody = await readStrictJsonBody(request);
        const parsed = assignConversationRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "Los datos de asignación no son válidos.", {
            issues: parsed.error.issues.map((issue) => issue.path.join(".")),
          });
        }
        const result = await assignConversation(auth.actor, conversationId, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("assign-conversation", error);
      }
    },

    async POSTResolveConversation(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.send, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const { id: rawId } = await context.params;
        const conversationId = parseConversationId(rawId);
        if (conversationId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de conversación no es válido.");
        }
        const rawBody = await readStrictJsonBody(request);
        const parsed = resolveConversationRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "Los datos para cambiar el estado de la conversación no son válidos.", {
            issues: parsed.error.issues.map((issue) => issue.path.join(".")),
          });
        }
        const result = await resolveConversation(auth.actor, conversationId, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("resolve-conversation", error);
      }
    },

    async POSTRequestProposal(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.send, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const { id: rawId } = await context.params;
        const conversationId = parseConversationId(rawId);
        if (conversationId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de conversación no es válido.");
        }
        const rawBody = await readStrictJsonBody(request);
        const parsed = requestProposalSchema.safeParse(rawBody);
        if (!parsed.success) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "La solicitud de propuesta no es válida.", {
            issues: parsed.error.issues.map((issue) => issue.path.join(".")),
          });
        }
        const result = await requestProposal(auth.actor, conversationId, parsed.data, deps);
        const status = result.proposal ? 201 : 200;
        return jsonResponse(result, status);
      } catch (error) {
        return handleCaughtError("request-proposal", error);
      }
    },

    async POSTApproveAndSend(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.send, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const { id: rawId } = await context.params;
        const conversationId = parseConversationId(rawId);
        if (conversationId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de conversación no es válido.");
        }
        const rawBody = await readStrictJsonBody(request);
        const parsed = approveAndSendRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "Los datos de aprobación y envío no son válidos.", {
            issues: parsed.error.issues.map((issue) => issue.path.join(".")),
          });
        }
        const result = await approveAndSend(auth.actor, conversationId, parsed.data, deps);
        return jsonResponse(result, result.deduplicated ? 200 : 201);
      } catch (error) {
        return handleCaughtError("approve-send", error);
      }
    },

    async POSTAgentResults(request: Request): Promise<Response> {
      try {
        const expectedSecret = readCallbackSecret();
        if (expectedSecret.length < 32) {
          return apiErrorResponse(
            503,
            "NOT_CONFIGURED",
            "El secreto de devolución de propuestas de IA no está configurado en el servidor.",
          );
        }
        const suppliedToken = extractBearerToken(request.headers.get("authorization"));
        if (!constantTimeSecretMatches(expectedSecret, suppliedToken)) {
          return apiErrorResponse(401, "UNAUTHORIZED", "Credencial de callback no autorizada.");
        }
        const rawBody = await readStrictJsonBody(request);
        const parsed = agentProposalCallbackSchema.safeParse(rawBody);
        if (!parsed.success) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El formato de la propuesta recibida no es válido.", {
            issues: parsed.error.issues.map((issue) => issue.path.join(".")),
          });
        }
        if (parsed.data.runId.startsWith("test-instr-")) {
          const waiterMatched = resolveOpenClawTestProposalCallback(parsed.data);
          return jsonResponse({ ok: true, testInstruction: true, waiterMatched }, 200);
        }
        const result = await receiveAgentProposalCallback(parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("agent-results", error);
      }
    },

    async GETEvents(request: Request): Promise<Response> {
      try {
        const auth = await authorizeSession(request, MESSAGING_PERMISSIONS.read, authFn);
        if (auth.errorResponse) return auth.errorResponse;
        const url = new URL(request.url);
        const page = await listEvents(auth.actor, url.searchParams, deps);
        return jsonResponse(page, 200);
      } catch (error) {
        return handleCaughtError("list-events", error);
      }
    },
  };
}

const defaultHandlers = createCustomerMessagingHttpHandlers();

export const GETConversations = defaultHandlers.GETConversations;
export const GETConversationMessages = defaultHandlers.GETConversationMessages;
export const POSTConfirmCustomer = defaultHandlers.POSTConfirmCustomer;
export const POSTAssignConversation = defaultHandlers.POSTAssignConversation;
export const POSTResolveConversation = defaultHandlers.POSTResolveConversation;
export const POSTRequestProposal = defaultHandlers.POSTRequestProposal;
export const POSTApproveAndSend = defaultHandlers.POSTApproveAndSend;
export const POSTAgentResults = defaultHandlers.POSTAgentResults;
export const GETEvents = defaultHandlers.GETEvents;
