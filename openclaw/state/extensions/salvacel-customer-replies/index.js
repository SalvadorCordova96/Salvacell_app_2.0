import { readFileSync } from "node:fs";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { Type } from "typebox";

const DEFAULT_CALLBACK_URL = "http://salvacel:8787/api/customer-messaging/agent-results";
const DEFAULT_TOKEN_FILE = "/run/secrets/salvacel_customer_ai_callback_token";
const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TOKEN_LENGTH = 32;

const ALLOWED_CALLBACK_HOSTS = new Set(["salvacel", "salvacel-app", "127.0.0.1", "[::1]", "localhost"]);

function readCallbackToken(tokenFilePath) {
  const target = (tokenFilePath || process.env.SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE || DEFAULT_TOKEN_FILE).trim();
  if (!target) return "";
  try {
    return readFileSync(target, "utf8").trim();
  } catch {
    return "";
  }
}

export function validateCallbackUrl(rawUrl) {
  const candidate = (rawUrl || process.env.SALVACEL_CUSTOMER_AI_CALLBACK_URL || DEFAULT_CALLBACK_URL).trim();
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("NOT_CONFIGURED: callbackUrl no es una URL válida.");
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "http:" || parsed.username || parsed.password) {
    throw new Error("NOT_CONFIGURED: callbackUrl debe usar HTTP privado sin credenciales embebidas.");
  }
  if (!ALLOWED_CALLBACK_HOSTS.has(host)) {
    throw new Error("NOT_CONFIGURED: callbackUrl solo permite destino privado Salvacel o loopback.");
  }
  if (host === "localhost") {
    parsed.hostname = "127.0.0.1";
  }
  if (!parsed.pathname.endsWith("/api/customer-messaging/agent-results")) {
    throw new Error("NOT_CONFIGURED: callbackUrl debe apuntar a /api/customer-messaging/agent-results.");
  }
  return parsed;
}

function clampString(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeProposalPayload(args) {
  const runId = clampString(args.runId, 120);
  if (runId.length < 8) {
    throw new Error("VALIDATION_ERROR: runId debe tener al menos 8 caracteres.");
  }
  const conversationId = Number(args.conversationId);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    throw new Error("VALIDATION_ERROR: conversationId debe ser un entero positivo.");
  }
  const baseRevision = Number(args.baseRevision);
  if (!Number.isInteger(baseRevision) || baseRevision < 0) {
    throw new Error("VALIDATION_ERROR: baseRevision debe ser un entero >= 0.");
  }
  const status = args.status;
  if (status !== "ready" && status !== "needs_clarification" && status !== "failed") {
    throw new Error("VALIDATION_ERROR: status inválido.");
  }
  const doubts = Array.isArray(args.doubts)
    ? args.doubts
      .filter((item) => typeof item === "string")
      .map((item) => item.trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 10)
    : [];
  const usedOrderIds = Array.isArray(args.usedOrderIds)
    ? [...new Set(args.usedOrderIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 20)
    : [];

  return {
    runId,
    conversationId,
    baseRevision,
    status,
    draftText: clampString(args.draftText, 4000),
    explanation: clampString(args.explanation, 1000),
    doubts,
    usedOrderIds,
    instructionVersionId: Number.isInteger(args.instructionVersionId) && args.instructionVersionId > 0
      ? args.instructionVersionId
      : null,
    modelProfileId: typeof args.modelProfileId === "string" && args.modelProfileId.trim()
      ? args.modelProfileId.trim().slice(0, 120)
      : null,
    errorCode: typeof args.errorCode === "string" && args.errorCode.trim()
      ? args.errorCode.trim().slice(0, 80)
      : null,
    errorMessage: typeof args.errorMessage === "string" && args.errorMessage.trim()
      ? args.errorMessage.trim().slice(0, 500)
      : null,
  };
}

export async function submitCustomerProposal(args, config = {}, runtimeDeps = {}) {
  const callbackUrl = validateCallbackUrl(config.callbackUrl);
  const token = readCallbackToken(config.callbackTokenFile);
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error("NOT_CONFIGURED: falta el secreto SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE (>= 32 caracteres).");
  }
  const timeoutMs = Number.isInteger(config.timeoutMs)
    ? Math.max(2000, Math.min(60_000, config.timeoutMs))
    : DEFAULT_TIMEOUT_MS;
  const payload = normalizeProposalPayload(args);
  const fetchFn = runtimeDeps.fetchImpl ?? globalThis.fetch;

  const response = await fetchFn(callbackUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });

  const bodyText = (await response.text()).slice(0, 4096);
  if (!response.ok) {
    throw new Error(`CALLBACK_REJECTED: Salvacel respondió HTTP ${response.status}`);
  }
  let parsed;
  try {
    parsed = bodyText ? JSON.parse(bodyText) : { ok: true };
  } catch {
    parsed = { ok: true };
  }
  return {
    accepted: true,
    runId: payload.runId,
    conversationId: payload.conversationId,
    baseRevision: payload.baseRevision,
    status: payload.status,
    salvacelResponse: parsed,
  };
}

export default defineToolPlugin({
  id: "salvacel-customer-replies",
  name: "Salvacel Customer Replies",
  description: "Herramienta única para entregar propuestas revisables de respuesta de clientes hacia Salvacel sin envío directo.",
  configSchema: Type.Object({
    callbackUrl: Type.Optional(Type.String({ description: "URL privada de callback /api/customer-messaging/agent-results" })),
    callbackTokenFile: Type.Optional(Type.String({ description: "Ruta del secreto Bearer de callback" })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 2000, maximum: 60000 })),
  }),
  tools: {
    salvacel_customer_submit_proposal: {
      description: "Envía una propuesta de respuesta revisable para un operador de Salvacel. Nunca envía mensajes al cliente.",
      parameters: Type.Object({
        runId: Type.String({ minLength: 8, maxLength: 120, description: "Identificador exacto de ejecución entregado en el prompt." }),
        conversationId: Type.Integer({ minimum: 1, description: "ID exacto de la conversación en Salvacel." }),
        baseRevision: Type.Integer({ minimum: 0, description: "Revisión exacta de conversación sobre la cual se redactó la propuesta." }),
        status: Type.Union([
          Type.Literal("ready"),
          Type.Literal("needs_clarification"),
          Type.Literal("failed"),
        ]),
        draftText: Type.String({ maxLength: 4000, description: "Borrador de respuesta en español de México listo para revisión humana." }),
        explanation: Type.Optional(Type.String({ maxLength: 1000, description: "Explicación breve y verificable de los datos usados, sin razonamiento interno." })),
        doubts: Type.Optional(Type.Array(Type.String({ maxLength: 300 }), { maxItems: 10 })),
        usedOrderIds: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { maxItems: 20 })),
        instructionVersionId: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
        modelProfileId: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
        errorCode: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
        errorMessage: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
      }),
      async execute(args, context) {
        const pluginConfig = context?.pluginConfig ?? context?.config ?? {};
        const fetchImpl = context?.fetchImpl;
        return submitCustomerProposal(args, pluginConfig, { fetchImpl });
      },
    },
  },
});
