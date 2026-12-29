import {
  authorize,
  currentActor,
  isSameOriginRequest,
  type WorkshopActor,
} from "@/backend/http/auth";
import {
  CustomerMessagingConfigError,
  createLearnedRule,
  createLearnedRuleInputSchema,
  getConfigurationSnapshot,
  listLearnedRules,
  patchDraftEnvelopeSchema,
  patchPanelPrefsEnvelopeSchema,
  publishConfiguration,
  publishConfigurationInputSchema,
  rollbackConfiguration,
  rollbackConfigurationInputSchema,
  saveDraftConfiguration,
  saveDraftConfigurationInputSchema,
  testConfiguration,
  testConfigurationInputSchema,
  updateLearnedRule,
  updateLearnedRuleInputSchema,
  updateOperatorPrefs,
  type ConfigServiceDeps,
} from "@/backend/customer-messaging-config";
import { hasAnyPermission, MESSAGING_PERMISSIONS } from "@/shared/access";
import {
  customerMessagingApiErrorSchema,
  type CustomerMessagingErrorCode,
} from "@/shared/customer-messaging/contracts";

const MAX_CONFIG_BODY_BYTES = 98_304;
const MAX_SMALL_BODY_BYTES = 16_384;

type AuthorizeFn = (
  request: Request,
  permission: string,
) => Promise<{ actor: WorkshopActor | null; response: Response | null }>;

export interface CustomerMessagingConfigHttpDeps extends ConfigServiceDeps {
  authorizeFn?: AuthorizeFn;
  resolveActorFn?: (request: Request) => Promise<WorkshopActor | null>;
  isSameOriginFn?: (request: Request) => boolean;
}

const NO_STORE_HEADERS: HeadersInit = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE_HEADERS });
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
  if (error instanceof CustomerMessagingConfigError) {
    return jsonResponse(error.toApiError(), error.status);
  }
  console.error(`customer-messaging-config:${label}`, error instanceof Error ? error.name : "UnknownError");
  return apiErrorResponse(503, "INTERNAL_ERROR", "No se pudo completar la operación de configuración de mensajería.");
}

function parsePositiveId(rawId: string): number | null {
  if (!/^\d{1,12}$/.test(rawId)) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

async function readStrictJsonObject(
  request: Request,
  maxBytes: number,
  options?: { allowEmpty?: boolean },
): Promise<Record<string, unknown>> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    throw new CustomerMessagingConfigError("VALIDATION_ERROR", "No se pudo leer el cuerpo de la solicitud.");
  }
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    throw new CustomerMessagingConfigError("VALIDATION_ERROR", "El cuerpo de la solicitud excede el límite permitido.");
  }
  if (!rawText.trim()) {
    if (options?.allowEmpty) return {};
    throw new CustomerMessagingConfigError("VALIDATION_ERROR", "Falta el cuerpo JSON de la solicitud.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new CustomerMessagingConfigError("VALIDATION_ERROR", "El cuerpo JSON no es válido.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CustomerMessagingConfigError("VALIDATION_ERROR", "Se esperaba un objeto JSON.");
  }
  return parsed as Record<string, unknown>;
}

async function authorizeAny(
  request: Request,
  permissions: readonly string[],
  deps: CustomerMessagingConfigHttpDeps,
): Promise<{ actor: WorkshopActor; errorResponse: null } | { actor: null; errorResponse: Response }> {
  if (deps.resolveActorFn) {
    const actor = await deps.resolveActorFn(request);
    if (!actor) {
      return {
        actor: null,
        errorResponse: apiErrorResponse(401, "UNAUTHORIZED", "Inicia sesión para continuar."),
      };
    }
    if (!hasAnyPermission(actor.permissions, permissions)) {
      return {
        actor: null,
        errorResponse: apiErrorResponse(
          403,
          "FORBIDDEN",
          "Tu cuenta no tiene permiso para esta operación de configuración de mensajería.",
        ),
      };
    }
    return { actor, errorResponse: null };
  }

  if (deps.authorizeFn) {
    let lastStatus = 401;
    for (const permission of permissions) {
      const result = await deps.authorizeFn(request, permission);
      if (!result.response && result.actor) {
        return { actor: result.actor, errorResponse: null };
      }
      if (result.response?.status === 403 || result.actor) {
        lastStatus = 403;
      }
    }
    return {
      actor: null,
      errorResponse: apiErrorResponse(
        lastStatus,
        lastStatus === 403 ? "FORBIDDEN" : "UNAUTHORIZED",
        lastStatus === 403
          ? "Tu cuenta no tiene permiso para esta operación de configuración de mensajería."
          : "Inicia sesión para continuar.",
      ),
    };
  }

  if (permissions.length === 1) {
    const { actor, response } = await authorize(request, permissions[0]);
    if (response || !actor) {
      const status = response?.status === 403 ? 403 : 401;
      return {
        actor: null,
        errorResponse: apiErrorResponse(
          status,
          status === 403 ? "FORBIDDEN" : "UNAUTHORIZED",
          status === 403
            ? "Tu cuenta no tiene permiso para esta operación de configuración de mensajería."
            : "Inicia sesión para continuar.",
        ),
      };
    }
    return { actor, errorResponse: null };
  }

  const actor = await currentActor(request);
  if (!actor) {
    return {
      actor: null,
      errorResponse: apiErrorResponse(401, "UNAUTHORIZED", "Inicia sesión para continuar."),
    };
  }
  if (!hasAnyPermission(actor.permissions, permissions)) {
    return {
      actor: null,
      errorResponse: apiErrorResponse(
        403,
        "FORBIDDEN",
        "Tu cuenta no tiene permiso para esta operación de configuración de mensajería.",
      ),
    };
  }
  return { actor, errorResponse: null };
}

export function createCustomerMessagingConfigHttpHandlers(deps: CustomerMessagingConfigHttpDeps = {}) {
  const sameOriginFn = deps.isSameOriginFn ?? isSameOriginRequest;

  return {
    async GETConfiguration(request: Request): Promise<Response> {
      try {
        const auth = await authorizeAny(
          request,
          [MESSAGING_PERMISSIONS.read, MESSAGING_PERMISSIONS.teach, MESSAGING_PERMISSIONS.configure],
          deps,
        );
        if (auth.errorResponse) return auth.errorResponse;
        const snapshot = await getConfigurationSnapshot(auth.actor, deps);
        return jsonResponse(snapshot, 200);
      } catch (error) {
        return handleCaughtError("get-configuration", error);
      }
    },

    async PATCHConfiguration(request: Request): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }

        const auth = await authorizeAny(
          request,
          [MESSAGING_PERMISSIONS.read, MESSAGING_PERMISSIONS.teach, MESSAGING_PERMISSIONS.configure],
          deps,
        );
        if (auth.errorResponse) return auth.errorResponse;

        const body = await readStrictJsonObject(request, MAX_CONFIG_BODY_BYTES);
        const keys = Object.keys(body);

        // Panel preferences ONLY -> allowed for any actor with messaging.read (or teach/configure).
        if (keys.length === 1 && keys[0] === "panelPrefs") {
          const parsedPrefs = patchPanelPrefsEnvelopeSchema.safeParse(body);
          if (!parsedPrefs.success) {
            return apiErrorResponse(
              400,
              "VALIDATION_ERROR",
              parsedPrefs.error.issues[0]?.message ?? "Las preferencias del panel no son válidas.",
            );
          }
          const operatorPrefs = await updateOperatorPrefs(auth.actor, parsedPrefs.data.panelPrefs, deps);
          return jsonResponse({ ok: true, operatorPrefs }, 200);
        }

        // Any draft/agent/model/limits edit requires messaging.configure strictly!
        if (!hasAnyPermission(auth.actor.permissions, [MESSAGING_PERMISSIONS.configure])) {
          return apiErrorResponse(
            403,
            "FORBIDDEN",
            "Se requiere permiso messaging.configure para editar instrucciones, modelo o límites del agente.",
          );
        }

        const draftPayload = "draft" in body
          ? patchDraftEnvelopeSchema.safeParse(body)
          : saveDraftConfigurationInputSchema.safeParse(body);

        if (!draftPayload.success) {
          return apiErrorResponse(
            400,
            "VALIDATION_ERROR",
            draftPayload.error.issues[0]?.message ?? "Los datos del borrador de configuración no son válidos.",
          );
        }

        const draftInput = "draft" in draftPayload.data ? draftPayload.data.draft : draftPayload.data;
        const draftVersion = await saveDraftConfiguration(auth.actor, draftInput, deps);
        return jsonResponse({ ok: true, draftVersion }, 200);
      } catch (error) {
        return handleCaughtError("patch-configuration", error);
      }
    },

    async POSTTestConfiguration(request: Request): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeAny(request, [MESSAGING_PERMISSIONS.configure], deps);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await readStrictJsonObject(request, MAX_SMALL_BODY_BYTES);
        const parsed = testConfigurationInputSchema.safeParse(body);
        if (!parsed.success) {
          return apiErrorResponse(
            400,
            "VALIDATION_ERROR",
            parsed.error.issues[0]?.message ?? "Los parámetros de prueba sin envío no son válidos.",
          );
        }

        const result = await testConfiguration(auth.actor, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("test-configuration", error);
      }
    },

    async POSTPublishConfiguration(request: Request): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeAny(request, [MESSAGING_PERMISSIONS.configure], deps);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await readStrictJsonObject(request, MAX_SMALL_BODY_BYTES, { allowEmpty: true });
        const parsed = publishConfigurationInputSchema.safeParse(body);
        if (!parsed.success) {
          return apiErrorResponse(
            400,
            "VALIDATION_ERROR",
            parsed.error.issues[0]?.message ?? "Los datos de publicación no son válidos.",
          );
        }

        const result = await publishConfiguration(auth.actor, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("publish-configuration", error);
      }
    },

    async POSTRollbackConfiguration(request: Request): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeAny(request, [MESSAGING_PERMISSIONS.configure], deps);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await readStrictJsonObject(request, MAX_SMALL_BODY_BYTES);
        const parsed = rollbackConfigurationInputSchema.safeParse(body);
        if (!parsed.success) {
          return apiErrorResponse(
            400,
            "VALIDATION_ERROR",
            parsed.error.issues[0]?.message ?? "Los parámetros de rollback no son válidos.",
          );
        }

        const result = await rollbackConfiguration(auth.actor, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("rollback-configuration", error);
      }
    },

    async GETRules(request: Request): Promise<Response> {
      try {
        const auth = await authorizeAny(
          request,
          [MESSAGING_PERMISSIONS.read, MESSAGING_PERMISSIONS.teach, MESSAGING_PERMISSIONS.configure],
          deps,
        );
        if (auth.errorResponse) return auth.errorResponse;

        const url = new URL(request.url);
        const result = await listLearnedRules(auth.actor, url.searchParams, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("list-rules", error);
      }
    },

    async POSTRules(request: Request): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeAny(
          request,
          [MESSAGING_PERMISSIONS.teach, MESSAGING_PERMISSIONS.configure],
          deps,
        );
        if (auth.errorResponse) return auth.errorResponse;

        const body = await readStrictJsonObject(request, MAX_SMALL_BODY_BYTES);
        const parsed = createLearnedRuleInputSchema.safeParse(body);
        if (!parsed.success) {
          return apiErrorResponse(
            400,
            "VALIDATION_ERROR",
            parsed.error.issues[0]?.message ?? "Los datos de enseñanza/regla no son válidos.",
          );
        }

        const result = await createLearnedRule(auth.actor, parsed.data, deps);
        return jsonResponse(result, result.mode === "permanent_rule" ? 201 : 200);
      } catch (error) {
        return handleCaughtError("create-rule", error);
      }
    },

    async PATCHRuleById(
      request: Request,
      context: { params: Promise<{ id: string }> },
    ): Promise<Response> {
      try {
        if (!sameOriginFn(request)) {
          return apiErrorResponse(403, "FORBIDDEN", "Origen de solicitud no permitido.");
        }
        const auth = await authorizeAny(
          request,
          [MESSAGING_PERMISSIONS.teach, MESSAGING_PERMISSIONS.configure],
          deps,
        );
        if (auth.errorResponse) return auth.errorResponse;

        const { id: rawId } = await context.params;
        const ruleId = parsePositiveId(rawId);
        if (ruleId === null) {
          return apiErrorResponse(400, "VALIDATION_ERROR", "El identificador de regla aprendida no es válido.");
        }

        const body = await readStrictJsonObject(request, MAX_SMALL_BODY_BYTES);
        const parsed = updateLearnedRuleInputSchema.safeParse(body);
        if (!parsed.success) {
          return apiErrorResponse(
            400,
            "VALIDATION_ERROR",
            parsed.error.issues[0]?.message ?? "La acción sobre la regla aprendida no es válida.",
          );
        }

        const result = await updateLearnedRule(auth.actor, ruleId, parsed.data, deps);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleCaughtError("patch-rule", error);
      }
    },
  };
}

const defaultHandlers = createCustomerMessagingConfigHttpHandlers();

export const GETConfiguration = defaultHandlers.GETConfiguration;
export const PATCHConfiguration = defaultHandlers.PATCHConfiguration;
export const POSTTestConfiguration = defaultHandlers.POSTTestConfiguration;
export const POSTPublishConfiguration = defaultHandlers.POSTPublishConfiguration;
export const POSTRollbackConfiguration = defaultHandlers.POSTRollbackConfiguration;
export const GETRules = defaultHandlers.GETRules;
export const POSTRules = defaultHandlers.POSTRules;
export const PATCHRuleById = defaultHandlers.PATCHRuleById;
