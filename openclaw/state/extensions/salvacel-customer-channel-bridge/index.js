import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dispatchGatewayMethod } from "openclaw/plugin-sdk/gateway-method-runtime";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

const DEFAULT_CHANNEL = "whatsapp";
const DEFAULT_INGRESS_URL = "http://salvacel:8787/api/customer-messaging/channel/events";
const DEFAULT_INGRESS_TOKEN_FILE = "/run/secrets/salvacel_customer_channel_ingress_token";
const DEFAULT_SEND_TOKEN_FILE = "/run/secrets/salvacel_customer_channel_send_token";
const DEFAULT_SEND_ROUTE = "/api/v1/salvacel/customer-send";
const DEFAULT_MODEL_ADMIN_ROUTE = "/api/v1/salvacel/model-admin";
const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_SECRET_LENGTH = 32;
const MAX_SEND_BODY_BYTES = 16_384;
const MAX_MODEL_ADMIN_BODY_BYTES = 16_384;

const ALLOWED_INGRESS_HOSTS = new Set(["salvacel", "salvacel-app", "127.0.0.1", "[::1]", "localhost"]);

function readSecret(filePath, envFallback, defaultPath) {
  const path = (filePath || (envFallback ? process.env[envFallback] : "") || defaultPath || "").trim();
  if (!path) return "";
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function sameSecret(expected, supplied) {
  if (typeof expected !== "string" || expected.length < MIN_SECRET_LENGTH) return false;
  if (typeof supplied !== "string" || !supplied) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validateIngressUrl(rawUrl) {
  const value = (rawUrl || process.env.SALVACEL_CUSTOMER_CHANNEL_INGRESS_URL || DEFAULT_INGRESS_URL).trim();
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "http:" || parsed.username || parsed.password) return null;
  if (!ALLOWED_INGRESS_HOSTS.has(host)) return null;
  if (host === "localhost") parsed.hostname = "127.0.0.1";
  if (!parsed.pathname.endsWith("/api/customer-messaging/channel/events")) return null;
  return parsed;
}

export function normalizeCustomerPhone(raw) {
  const digits = String(raw || "").replace(/\D+/g, "");
  if (!digits) return "";
  if (digits.length === 13 && digits.startsWith("521")) return digits.slice(3);
  if (digits.length === 12 && digits.startsWith("52")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits.slice(-10);
}

function classifyAttachmentKind(mimeType, explicitKind) {
  const normalizedKind = String(explicitKind || "").toLowerCase();
  if (["image", "audio", "video", "document", "sticker", "other"].includes(normalizedKind)) {
    return normalizedKind;
  }
  const mime = String(mimeType || "").toLowerCase();
  if (mime.startsWith("image/webp")) return "sticker";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("application/") || mime.startsWith("text/")) return "document";
  return "other";
}

function normalizeAttachments(rawAttachments) {
  if (!Array.isArray(rawAttachments)) return [];
  return rawAttachments.slice(0, 10).map((item) => {
    const record = item && typeof item === "object" ? item : {};
    return {
      externalId: typeof record.id === "string" ? record.id.slice(0, 160) : null,
      kind: classifyAttachmentKind(record.mimeType, record.kind ?? record.type),
      mimeType: typeof record.mimeType === "string" ? record.mimeType.slice(0, 120) : null,
      fileName: typeof record.fileName === "string" ? record.fileName.slice(0, 240) : null,
      sizeBytes: Number.isInteger(record.sizeBytes) && record.sizeBytes >= 0 ? record.sizeBytes : null,
      caption: typeof record.caption === "string" ? record.caption.slice(0, 1000) : null,
      requiresManualAttention: true,
    };
  });
}

function resolveChannelAndAccount(event, ctx) {
  const channel = String(event?.channel ?? ctx?.channel ?? ctx?.channelId ?? "").toLowerCase();
  const accountId = String(event?.accountId ?? ctx?.accountId ?? "default").trim() || "default";
  return { channel, accountId };
}

function isManagedTarget(config, channel, accountId) {
  const targetChannel = String(config.channel || DEFAULT_CHANNEL).toLowerCase();
  if (channel !== targetChannel) return false;
  const accounts = Array.isArray(config.accountIds) && config.accountIds.length > 0
    ? config.accountIds.map((item) => String(item).trim())
    : ["default"];
  return accounts.includes(accountId);
}

function normalizeInboundEvent(event, ctx, accountId) {
  const externalChatId = String(
    event?.chatId ?? event?.threadId ?? event?.from ?? ctx?.senderId ?? "",
  ).trim().slice(0, 200);
  const externalMessageId = String(
    event?.messageId ?? ctx?.messageId ?? `oc-${Date.now()}`,
  ).trim().slice(0, 200);
  const senderPhoneRaw = String(
    event?.senderPhone ?? event?.from ?? ctx?.senderId ?? externalChatId,
  ).replace(/@.*$/, "").trim().slice(0, 64);
  const senderPhoneNormalized = normalizeCustomerPhone(senderPhoneRaw) || "0000000000";
  const senderDisplayName = String(
    event?.senderName ?? event?.pushName ?? ctx?.senderName ?? "",
  ).trim().slice(0, 200);
  const bodyText = String(event?.text ?? event?.body ?? "").slice(0, 4000);
  const attachments = normalizeAttachments(event?.attachments ?? event?.media);
  const occurredAt = typeof event?.timestamp === "string" && event.timestamp.length >= 10
    ? event.timestamp.slice(0, 64)
    : new Date().toISOString();

  return {
    type: "message_received",
    accountKey: accountId.slice(0, 80),
    channel: "whatsapp",
    externalMessageId,
    externalChatId: externalChatId || `${senderPhoneNormalized}@s.whatsapp.net`,
    senderPhoneRaw: senderPhoneRaw || senderPhoneNormalized,
    senderPhoneNormalized,
    senderDisplayName,
    bodyText,
    attachments,
    occurredAt,
  };
}

function normalizeReceiptEvent(event, ctx, accountId) {
  const externalMessageId = String(event?.messageId ?? ctx?.messageId ?? "").trim().slice(0, 200);
  if (!externalMessageId) return null;
  const rawState = String(event?.state ?? event?.status ?? (event?.ok === false || event?.error ? "failed" : "accepted_by_channel")).toLowerCase();
  const state = rawState === "delivered" || rawState === "read" || rawState === "failed"
    ? rawState
    : "accepted_by_channel";

  return {
    type: "delivery_receipt",
    accountKey: accountId.slice(0, 80),
    channel: "whatsapp",
    externalMessageId,
    state,
    occurredAt: typeof event?.timestamp === "string" && event.timestamp.length >= 10
      ? event.timestamp.slice(0, 64)
      : new Date().toISOString(),
    errorCode: typeof event?.errorCode === "string" ? event.errorCode.slice(0, 80) : null,
    errorMessage: typeof event?.error === "string"
      ? event.error.slice(0, 500)
      : typeof event?.errorMessage === "string"
        ? event.errorMessage.slice(0, 500)
        : null,
  };
}

async function postNormalizedEventToSalvacel(normalizedEvent, config, fetchFn) {
  const ingressUrl = validateIngressUrl(config.salvacelIngressUrl);
  const token = readSecret(
    config.ingressTokenFile,
    "SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE",
    DEFAULT_INGRESS_TOKEN_FILE,
  );
  if (!ingressUrl || token.length < MIN_SECRET_LENGTH) {
    return { forwarded: false, reason: "not_configured" };
  }
  const timeoutMs = Number.isInteger(config.timeoutMs)
    ? Math.max(2000, Math.min(30_000, config.timeoutMs))
    : DEFAULT_TIMEOUT_MS;
  try {
    const response = await fetchFn(ingressUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(normalizedEvent),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { forwarded: response.ok, status: response.status };
  } catch {
    return { forwarded: false, reason: "network_error" };
  }
}

async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      return { ok: false, status: 413, error: "Payload demasiado grande." };
    }
    chunks.push(buf);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "Se esperaba un objeto JSON." };
    }
    return { ok: true, body: parsed };
  } catch {
    return { ok: false, status: 400, error: "JSON inválido." };
  }
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function validateApprovedSendPayload(body) {
  if (!Number.isInteger(body.outboundJobId) || body.outboundJobId <= 0) return "outboundJobId inválido.";
  if (typeof body.accountKey !== "string" || !body.accountKey.trim()) return "accountKey requerido.";
  if (!Number.isInteger(body.conversationId) || body.conversationId <= 0) return "conversationId inválido.";
  if (typeof body.externalChatId !== "string" || !body.externalChatId.trim()) return "externalChatId requerido.";
  if (typeof body.recipientPhone !== "string" || body.recipientPhone.trim().length < 4) return "recipientPhone inválido.";
  if (typeof body.finalText !== "string" || !body.finalText.trim() || body.finalText.length > 4000) return "finalText inválido.";
  if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.trim().length < 8) return "idempotencyKey inválido.";
  if (!Number.isInteger(body.approvedByUserId) || body.approvedByUserId <= 0) return "approvedByUserId inválido.";
  if (typeof body.approvedAt !== "string" || body.approvedAt.length < 10) return "approvedAt inválido.";
  return null;
}

const MODEL_REF_REGEX = /^[a-z0-9._-]+\/[a-z0-9._:/@+-]{1,180}$/i;
const SESSION_ID_REGEX = /^[a-z0-9-]{16,80}$/i;
const PROVIDER_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

function toCanonicalModelRef(provider, id, selectionRef) {
  const explicit = typeof selectionRef === "string" ? selectionRef.trim() : "";
  if (explicit && MODEL_REF_REGEX.test(explicit)) return explicit;
  const cleanProvider = typeof provider === "string" ? provider.trim() : "";
  const cleanId = typeof id === "string" ? id.trim() : "";
  if (!cleanProvider) return cleanId;
  if (cleanId.startsWith(`${cleanProvider}/`)) return cleanId;
  return `${cleanProvider}/${cleanId}`;
}

function validateModelAdminPayload(body) {
  if (typeof body.operation !== "string") return "operation requerido.";
  const operation = body.operation;
  if (operation === "models.ensureAgent" || operation === "openclaw.setup.detect" || operation === "models.getSelection" || operation === "openclaw.setup.verify") return null;
  if (operation === "models.list" || operation === "models.authStatus") {
    if (body.refresh !== undefined && typeof body.refresh !== "boolean") return "refresh inválido.";
    return null;
  }
  if (operation === "models.setSelection") {
    if (typeof body.primary !== "string" || !MODEL_REF_REGEX.test(body.primary)) return "primary inválido.";
    if (!Array.isArray(body.fallbacks) || body.fallbacks.length > 5) return "fallbacks inválidos.";
    const seen = new Set([body.primary]);
    for (const fallback of body.fallbacks) {
      if (typeof fallback !== "string" || !MODEL_REF_REGEX.test(fallback) || seen.has(fallback)) return "La lista de alternativas contiene un modelo inválido o repetido.";
      seen.add(fallback);
    }
    return null;
  }
  if (operation === "models.authSetApiKey") {
    if (typeof body.provider !== "string" || !PROVIDER_ID_REGEX.test(body.provider.trim())) return "provider inválido.";
    if (typeof body.apiKey !== "string" || body.apiKey.length < 1 || body.apiKey.length > 4096) return "apiKey inválida.";
    return null;
  }
  if (operation === "models.authLogout") {
    if (typeof body.provider !== "string" || !PROVIDER_ID_REGEX.test(body.provider.trim())) return "provider inválido.";
    if (body.credentialType !== undefined && body.credentialType !== "api_key") return "credentialType inválido.";
    if (body.profileIds !== undefined) {
      if (!Array.isArray(body.profileIds) || body.profileIds.length < 1 || body.profileIds.length > 20 || body.profileIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 160)) {
        return "profileIds inválidos.";
      }
    }
    if (body.credentialType !== undefined && body.profileIds !== undefined) return "Indica credentialType o profileIds, no ambos.";
    return null;
  }
  if (operation === "models.probe") {
    if (typeof body.provider !== "string" || !PROVIDER_ID_REGEX.test(body.provider.trim())) return "provider inválido.";
    return null;
  }
  if (operation === "openclaw.setup.auth.start" || operation === "openclaw.setup.prepare.start") {
    if (typeof body.authChoice !== "string" || body.authChoice.length < 1 || body.authChoice.length > 160) return "authChoice inválido.";
    if (typeof body.sessionId !== "string" || !SESSION_ID_REGEX.test(body.sessionId)) return "sessionId inválido.";
    return null;
  }
  if (operation === "openclaw.setup.activate.start") {
    if (typeof body.kind !== "string" || !/^[a-z0-9._:%-]{1,160}$/i.test(body.kind)) return "kind inválido.";
    if (body.authChoice !== undefined && (typeof body.authChoice !== "string" || body.authChoice.length > 160)) return "authChoice inválido.";
    if (body.modelRef !== undefined && (typeof body.modelRef !== "string" || body.modelRef.length > 240)) return "modelRef inválido.";
    if (body.apiKey !== undefined && (typeof body.apiKey !== "string" || body.apiKey.length < 1 || body.apiKey.length > 4096)) return "apiKey inválida.";
    if (typeof body.sessionId !== "string" || !SESSION_ID_REGEX.test(body.sessionId)) return "sessionId inválido.";
    return null;
  }
  if (operation === "wizard.next" || operation === "wizard.status" || operation === "wizard.cancel") {
    if (typeof body.sessionId !== "string" || !SESSION_ID_REGEX.test(body.sessionId)) return "sessionId inválido.";
    if (operation === "wizard.next" && body.answer !== undefined
      && (!body.answer || typeof body.answer !== "object" || Array.isArray(body.answer)
        || typeof body.answer.stepId !== "string" || body.answer.stepId.length < 1 || body.answer.stepId.length > 160)) return "answer inválido.";
    if (operation === "wizard.cancel" && body.closeInput !== undefined && typeof body.closeInput !== "boolean") return "closeInput inválido.";
    return null;
  }
  return "Operación de modelos no permitida.";
}

function modelAdminRpcParams(body, customerAgentId) {
  if (body.operation === "openclaw.setup.detect" || body.operation === "openclaw.setup.verify") {
    return { agentId: customerAgentId };
  }
  if (body.operation === "models.list" || body.operation === "models.authStatus") {
    return { agentId: customerAgentId, ...(body.refresh === true ? { refresh: true } : {}) };
  }
  if (body.operation === "models.authSetApiKey") {
    return { provider: body.provider.trim(), apiKey: body.apiKey, agentId: customerAgentId };
  }
  if (body.operation === "models.authLogout") {
    return {
      provider: body.provider.trim(),
      agentId: customerAgentId,
      ...(body.credentialType ? { credentialType: body.credentialType } : {}),
      ...(body.profileIds ? { profileIds: body.profileIds } : {}),
    };
  }
  if (body.operation === "models.probe") {
    return { provider: body.provider.trim(), agentId: customerAgentId };
  }
  if (body.operation === "openclaw.setup.auth.start" || body.operation === "openclaw.setup.prepare.start") {
    return { authChoice: body.authChoice, sessionId: body.sessionId, agentId: customerAgentId };
  }
  if (body.operation === "openclaw.setup.activate.start") {
    return {
      kind: body.kind,
      ...(body.authChoice ? { authChoice: body.authChoice } : {}),
      ...(body.apiKey ? { apiKey: body.apiKey } : {}),
      ...(body.modelRef ? { modelRef: body.modelRef } : {}),
      sessionId: body.sessionId,
      agentId: customerAgentId,
    };
  }
  if (body.operation.startsWith("wizard.")) {
    return {
      sessionId: body.sessionId,
      ...(body.operation === "wizard.next" && body.answer ? { answer: body.answer } : {}),
      ...(body.operation === "wizard.cancel" && body.closeInput === true ? { closeInput: true } : {}),
    };
  }
  return { agentId: customerAgentId };
}

function extractAgentModelSelection(configResult, customerAgentId) {
  const config = configResult && typeof configResult === "object"
    ? configResult.config && typeof configResult.config === "object" ? configResult.config
      : configResult.raw && typeof configResult.raw === "object" ? configResult.raw : null
    : null;
  const entries = config?.agents?.entries;
  const agent = Array.isArray(entries)
    ? entries.find((item) => item && typeof item === "object" && item.id === customerAgentId)
    : entries && typeof entries === "object" ? entries[customerAgentId] : null;
  const explicitModel = agent?.model;
  const defaultModel = config?.agents?.defaults?.model;
  const hasExplicit = typeof explicitModel === "string"
    ? explicitModel.trim().length > 0
    : Boolean(explicitModel && typeof explicitModel === "object" && typeof explicitModel.primary === "string" && explicitModel.primary.trim().length > 0);
  const resolved = hasExplicit ? explicitModel : defaultModel;
  const primary = typeof resolved === "string" && resolved.trim()
    ? resolved.trim().slice(0, 240)
    : resolved && typeof resolved === "object" && typeof resolved.primary === "string" && resolved.primary.trim()
      ? resolved.primary.trim().slice(0, 240)
      : null;
  const fallbacks = resolved && typeof resolved === "object" && Array.isArray(resolved.fallbacks)
    ? resolved.fallbacks.filter((item) => typeof item === "string" && item.trim().length > 0).map((item) => item.trim().slice(0, 240)).slice(0, 5)
    : [];
  return {
    agentId: customerAgentId,
    primary,
    fallbacks,
    inheritedFromDefaults: !hasExplicit && primary !== null,
    agentConfigured: Boolean(agent),
    configHash: typeof configResult?.hash === "string" ? configResult.hash : null,
  };
}

function captureProtectedAgentsState(configResult, customerAgentId) {
  const config = configResult && typeof configResult === "object"
    ? configResult.config && typeof configResult.config === "object" ? configResult.config
      : configResult.raw && typeof configResult.raw === "object" ? configResult.raw : null
    : null;
  const defaultsModel = JSON.stringify(config?.agents?.defaults?.model ?? null);
  const entries = config?.agents?.entries;
  if (entries && typeof entries === "object" && !Array.isArray(entries)) {
    const others = {};
    for (const [id, entry] of Object.entries(entries)) {
      if (id !== customerAgentId) others[id] = entry;
    }
    return { defaultsModel, otherAgents: JSON.stringify(others) };
  }
  return { defaultsModel, otherAgents: JSON.stringify(entries ?? null) };
}

function sanitizeModelAdminResult(operation, result) {
  if (!result || typeof result !== "object") return {};
  if (operation === "openclaw.setup.detect") {
    const candidates = Array.isArray(result.candidates) ? result.candidates : [];
    const unavailableCandidates = Array.isArray(result.unavailableCandidates) ? result.unavailableCandidates : [];
    const manualProviders = Array.isArray(result.manualProviders) ? result.manualProviders : [];
    const authOptions = Array.isArray(result.authOptions) ? result.authOptions : [];
    const prepareOptions = Array.isArray(result.prepareOptions) ? result.prepareOptions : [];
    const recommendedInstalls = Array.isArray(result.recommendedInstalls) ? result.recommendedInstalls : [];
    return {
      candidates: candidates.slice(0, 100).flatMap((item) => item && typeof item === "object" && typeof item.kind === "string" && typeof item.modelRef === "string" ? [{
        kind: item.kind.slice(0, 120),
        modelRef: item.modelRef.slice(0, 240),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.modelRef.slice(0, 160),
        detail: typeof item.detail === "string" ? item.detail.slice(0, 400) : "",
        recommended: item.recommended === true,
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" } : {}),
        ...(typeof item.credentials === "boolean" ? { credentials: item.credentials } : {}),
        ...(typeof item.website === "string" && safeHttpsUrl(item.website) ? { website: item.website.slice(0, 2000) } : {}),
      }] : []),
      unavailableCandidates: unavailableCandidates.slice(0, 100).flatMap((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.reason === "string" ? [{
        id: item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        detail: typeof item.detail === "string" ? item.detail.slice(0, 400) : "",
        reason: item.reason.slice(0, 400),
        ...(typeof item.authOptionId === "string" ? { authOptionId: item.authOptionId.slice(0, 160) } : {}),
        ...(typeof item.manualProviderId === "string" ? { manualProviderId: item.manualProviderId.slice(0, 160) } : {}),
        ...(typeof item.website === "string" && safeHttpsUrl(item.website) ? { website: item.website.slice(0, 2000) } : {}),
      }] : []),
      manualProviders: manualProviders.slice(0, 100).flatMap((item) => item && typeof item === "object" && typeof item.id === "string" ? [{
        id: item.id.slice(0, 160),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(typeof item.hint === "string" ? { hint: item.hint.slice(0, 400) } : {}),
        ...(typeof item.groupLabel === "string" ? { groupLabel: item.groupLabel.slice(0, 120) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" } : {}),
        ...(typeof item.website === "string" && safeHttpsUrl(item.website) ? { website: item.website.slice(0, 2000) } : {}),
      }] : []),
      authOptions: authOptions.slice(0, 150).flatMap((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.kind === "string" ? [{
        id: item.id.slice(0, 160),
        kind: item.kind.slice(0, 40),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(typeof item.hint === "string" ? { hint: item.hint.slice(0, 400) } : {}),
        ...(typeof item.groupLabel === "string" ? { groupLabel: item.groupLabel.slice(0, 120) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" } : {}),
        ...(typeof item.website === "string" && safeHttpsUrl(item.website) ? { website: item.website.slice(0, 2000) } : {}),
        featured: item.featured === true,
      }] : []),
      prepareOptions: prepareOptions.slice(0, 50).flatMap((item) => item && typeof item === "object" && typeof item.id === "string" ? [{
        id: item.id.slice(0, 160),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(typeof item.hint === "string" ? { hint: item.hint.slice(0, 400) } : {}),
        ...(typeof item.actionLabel === "string" ? { actionLabel: item.actionLabel.slice(0, 120) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" } : {}),
        ...(typeof item.website === "string" && safeHttpsUrl(item.website) ? { website: item.website.slice(0, 2000) } : {}),
      }] : []),
      recommendedInstalls: recommendedInstalls.slice(0, 30).flatMap((item) => item && typeof item === "object" && typeof item.id === "string" ? [{
        id: item.id.slice(0, 160),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        hint: typeof item.hint === "string" ? item.hint.slice(0, 400) : "",
        ...(typeof item.website === "string" && safeHttpsUrl(item.website) ? { website: item.website.slice(0, 2000) } : {}),
      }] : []),
      setupComplete: result.setupComplete === true,
      ...(typeof result.configuredModel === "string" ? { configuredModel: result.configuredModel.slice(0, 240) } : {}),
      ...(typeof result.setupModel === "string" ? { setupModel: result.setupModel.slice(0, 240) } : {}),
      ...(typeof result.utilityModel === "string" ? { utilityModel: result.utilityModel.slice(0, 240) } : {}),
    };
  }
  if (operation === "models.list") {
    const models = Array.isArray(result.models) ? result.models : [];
    const providerOutcomes = Array.isArray(result.providerOutcomes) ? result.providerOutcomes : [];
    const pendingProviders = Array.isArray(result.pendingProviders) ? result.pendingProviders : [];
    return {
      models: models.slice(0, 500).flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const id = typeof item.id === "string" ? item.id.trim().slice(0, 180) : "";
        const provider = typeof item.provider === "string" ? item.provider.trim().slice(0, 80) : "";
        if (!id || !provider) return [];
        const modelRef = toCanonicalModelRef(provider, id, item.selectionRef);
        return [{
          id,
          modelRef,
          provider,
          name: typeof item.name === "string" && item.name.trim() ? item.name.slice(0, 160) : id,
          ...(typeof item.available === "boolean" ? { available: item.available } : {}),
          ...(typeof item.unavailableReason === "string" ? { unavailableReason: item.unavailableReason.slice(0, 240) } : {}),
          ...(typeof item.contextWindow === "number" ? { contextWindow: item.contextWindow } : {}),
          ...(Array.isArray(item.input) ? { input: item.input.filter((x) => typeof x === "string").slice(0, 8) } : {}),
          ...(typeof item.reasoning === "boolean" ? { reasoning: item.reasoning } : {}),
        }];
      }),
      providerOutcomes: providerOutcomes.slice(0, 200).flatMap((item) => item && typeof item === "object" && typeof item.provider === "string" && typeof item.status === "string" ? [{
        provider: item.provider.slice(0, 80),
        ...(typeof item.profileId === "string" ? { profileId: item.profileId.slice(0, 160) } : {}),
        status: item.status.slice(0, 80),
      }] : []),
      pendingProviders: pendingProviders.filter((item) => typeof item === "string").slice(0, 100).map((item) => item.slice(0, 80)),
    };
  }
  if (operation === "models.authStatus") {
    const providers = Array.isArray(result.providers) ? result.providers : [];
    const capabilities = Array.isArray(result.providerCapabilities) ? result.providerCapabilities : [];
    const unavailable = result.unavailable && typeof result.unavailable === "object" && typeof result.unavailable.message === "string"
      ? {
          code: typeof result.unavailable.code === "string" ? result.unavailable.code.slice(0, 80) : "UNAVAILABLE",
          message: result.unavailable.message.slice(0, 400),
        }
      : undefined;
    return {
      providers: providers.slice(0, 200).flatMap((item) => {
        if (!item || typeof item !== "object" || typeof item.provider !== "string") return [];
        const profiles = Array.isArray(item.profiles) ? item.profiles : [];
        const apiKey = item.apiKey && typeof item.apiKey === "object" && typeof item.apiKey.source === "string"
          ? {
              source: item.apiKey.source.slice(0, 40),
              ...(typeof item.apiKey.envVar === "string" ? { envVar: item.apiKey.envVar.slice(0, 120) } : {}),
            }
          : undefined;
        return [{
          provider: item.provider.slice(0, 80),
          ...(typeof item.authProvider === "string" ? { authProvider: item.authProvider.slice(0, 80) } : {}),
          ...(typeof item.displayName === "string" ? { displayName: item.displayName.slice(0, 120) } : {}),
          ...(typeof item.status === "string" ? { status: item.status.slice(0, 80) } : {}),
          ...(apiKey ? { apiKey } : {}),
          profiles: profiles.slice(0, 50).flatMap((profile) => {
            if (!profile || typeof profile !== "object") return [];
            const expiry = profile.expiry && typeof profile.expiry === "object" ? profile.expiry : null;
            const expiresAt = typeof expiry?.expiresAt === "string"
              ? expiry.expiresAt.slice(0, 80)
              : typeof expiry?.at === "number" && Number.isFinite(expiry.at)
                ? new Date(expiry.at).toISOString()
                : undefined;
            const expiryLabel = typeof expiry?.label === "string" ? expiry.label.slice(0, 80) : undefined;
            return [{
              ...(typeof profile.profileId === "string" ? { profileId: profile.profileId.slice(0, 160) } : {}),
              ...(typeof profile.type === "string" ? { mode: profile.type.slice(0, 40) } : {}),
              ...(typeof profile.status === "string" ? { status: profile.status.slice(0, 80) } : {}),
              ...(typeof profile.reasonCode === "string" ? { reasonCode: profile.reasonCode.slice(0, 80) } : {}),
              ...(typeof profile.source === "string" ? { source: profile.source.slice(0, 40) } : {}),
              ...(typeof profile.displayName === "string" ? { displayName: profile.displayName.slice(0, 160) } : {}),
              ...(typeof profile.email === "string" ? { email: profile.email.slice(0, 160) } : {}),
              ...(expiresAt ? { expiresAt } : {}),
              ...(expiryLabel ? { expiryLabel } : {}),
              ...(profile.externallyManaged === true ? { externallyManaged: true } : {}),
              ...(profile.logoutSupported === true ? { logoutSupported: true } : {}),
            }];
          }),
        }];
      }),
      providerCapabilities: capabilities.slice(0, 200).flatMap((cap) => {
        if (!cap || typeof cap !== "object" || typeof cap.provider !== "string") return [];
        const loginOptions = Array.isArray(cap.loginOptions)
          ? cap.loginOptions.slice(0, 30).flatMap((opt) => opt && typeof opt === "object" && typeof opt.id === "string" && typeof opt.kind === "string" ? [{
              id: opt.id.slice(0, 160),
              brandId: typeof opt.brandId === "string" ? opt.brandId.slice(0, 80) : cap.provider.slice(0, 80),
              label: typeof opt.label === "string" ? opt.label.slice(0, 160) : opt.id.slice(0, 160),
              ...(typeof opt.hint === "string" ? { hint: opt.hint.slice(0, 400) } : {}),
              ...(typeof opt.groupLabel === "string" ? { groupLabel: opt.groupLabel.slice(0, 120) } : {}),
              kind: opt.kind.slice(0, 40),
              featured: opt.featured === true,
              ...(typeof opt.docsUrl === "string" && safeHttpsUrl(opt.docsUrl) ? { docsUrl: opt.docsUrl.slice(0, 2000) } : {}),
              ...(typeof opt.website === "string" && safeHttpsUrl(opt.website) ? { website: opt.website.slice(0, 2000) } : {}),
            }] : [])
          : undefined;
        return [{
          provider: cap.provider.slice(0, 80),
          apiKeySupported: cap.apiKeySupported === true,
          quickApiKeySetup: cap.quickApiKeySetup === true,
          ...(loginOptions && loginOptions.length > 0 ? { loginOptions } : {}),
        }];
      }),
      ...(unavailable ? { unavailable } : {}),
    };
  }
  if (operation === "models.authSetApiKey") {
    return {
      ...(typeof result.provider === "string" ? { provider: result.provider.slice(0, 80) } : {}),
      ...(typeof result.profileId === "string" ? { profileId: result.profileId.slice(0, 160) } : {}),
      ...(typeof result.warning === "string" ? { warning: result.warning.slice(0, 400) } : {}),
    };
  }
  if (operation === "models.authLogout") {
    return {
      ...(typeof result.provider === "string" ? { provider: result.provider.slice(0, 80) } : {}),
      removedProfiles: Array.isArray(result.removedProfiles)
        ? result.removedProfiles.filter((item) => typeof item === "string").slice(0, 30).map((item) => item.slice(0, 160))
        : [],
      ...(typeof result.warning === "string" ? { warning: result.warning.slice(0, 400) } : {}),
    };
  }
  if (operation === "models.probe") {
    const results = Array.isArray(result.results) ? result.results : [];
    return {
      ...(typeof result.provider === "string" ? { provider: result.provider.slice(0, 80) } : {}),
      status: typeof result.status === "string" ? result.status.slice(0, 40) : "unknown",
      ...(typeof result.latencyMs === "number" ? { latencyMs: result.latencyMs } : {}),
      ...(typeof result.error === "string" ? { error: result.error.slice(0, 400) } : {}),
      results: results.slice(0, 30).flatMap((entry) => entry && typeof entry === "object" && typeof entry.status === "string" ? [{
        ...(typeof entry.profileId === "string" ? { profileId: entry.profileId.slice(0, 160) } : {}),
        label: typeof entry.label === "string" ? entry.label.slice(0, 160) : "",
        status: entry.status.slice(0, 40),
        ...(typeof entry.latencyMs === "number" ? { latencyMs: entry.latencyMs } : {}),
        ...(typeof entry.error === "string" ? { error: entry.error.slice(0, 400) } : {}),
      }] : []),
    };
  }
  if (operation === "openclaw.setup.verify") {
    return {
      ok: result.ok === true,
      ...(typeof result.modelRef === "string" ? { modelRef: result.modelRef.slice(0, 240) } : {}),
      ...(typeof result.latencyMs === "number" ? { latencyMs: result.latencyMs } : {}),
      ...(typeof result.status === "string" ? { status: result.status.slice(0, 80) } : {}),
      ...(typeof result.error === "string" ? { error: result.error.slice(0, 400) } : {}),
    };
  }
  const modelActivation = result.modelActivation && typeof result.modelActivation === "object" && typeof result.modelActivation.modelRef === "string"
    ? {
        modelRef: result.modelActivation.modelRef.slice(0, 240),
        ...(typeof result.modelActivation.modelTarget === "string" ? { modelTarget: result.modelActivation.modelTarget.slice(0, 40) } : {}),
        ...(result.modelActivation.gatewayRestartRequired === true ? { gatewayRestartRequired: true } : {}),
      }
    : undefined;
  const activationRejection = result.activationRejection && typeof result.activationRejection === "object"
    ? {
        ...(typeof result.activationRejection.disposition === "string" ? { disposition: result.activationRejection.disposition.slice(0, 80) } : {}),
        ...(typeof result.activationRejection.status === "string" ? { status: result.activationRejection.status.slice(0, 80) } : {}),
      }
    : undefined;
  return {
    ...(typeof result.status === "string" ? { status: result.status.slice(0, 80) } : {}),
    ...(typeof result.done === "boolean" ? { done: result.done } : {}),
    ...(typeof result.sessionId === "string" ? { sessionId: result.sessionId.slice(0, 80) } : {}),
    ...(typeof result.openUrl === "string" && safeHttpsUrl(result.openUrl) ? { openUrl: result.openUrl.slice(0, 2000) } : {}),
    ...(typeof result.message === "string" ? { message: result.message.slice(0, 1000) } : {}),
    ...(typeof result.error === "string" ? { error: result.error.slice(0, 600) } : {}),
    ...(result.modelRef ? { modelRef: String(result.modelRef).slice(0, 240) } : {}),
    ...(typeof result.preparedModelRef === "string" ? { preparedModelRef: result.preparedModelRef.slice(0, 240) } : {}),
    ...(typeof result.latencyMs === "number" ? { latencyMs: result.latencyMs } : {}),
    ...(result.lines ? { lines: Array.isArray(result.lines) ? result.lines.filter((line) => typeof line === "string").slice(0, 20).map((line) => line.slice(0, 300)) : [] } : {}),
    ...(modelActivation ? { modelActivation } : {}),
    ...(activationRejection ? { activationRejection } : {}),
    ...(result.step && typeof result.step === "object" ? { step: sanitizeWizardStep(result.step) } : {}),
  };
}

function safeHttpsUrl(value) {
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}

function sanitizeWizardStep(step) {
  const sensitive = step.sensitive === true;
  let deviceCode;
  if (typeof step.deviceCode === "string" && step.deviceCode.trim()) {
    deviceCode = { code: step.deviceCode.trim().slice(0, 120) };
  } else if (step.deviceCode && typeof step.deviceCode === "object" && typeof step.deviceCode.code === "string" && step.deviceCode.code.trim()) {
    deviceCode = {
      code: step.deviceCode.code.trim().slice(0, 120),
      ...(typeof step.deviceCode.expiresInMinutes === "number" && Number.isFinite(step.deviceCode.expiresInMinutes)
        ? { expiresInMinutes: Math.max(0, Math.min(180, Math.trunc(step.deviceCode.expiresInMinutes))) }
        : {}),
      ...(typeof step.deviceCode.message === "string" ? { message: step.deviceCode.message.slice(0, 600) } : {}),
    };
  }
  const rawOptions = Array.isArray(step.options ?? step.choices) ? (step.options ?? step.choices) : null;
  return {
    ...(typeof step.id === "string" ? { id: step.id.slice(0, 120) } : {}),
    ...(typeof step.type === "string" ? { type: step.type.slice(0, 40) } : {}),
    ...(typeof step.title === "string" ? { title: step.title.slice(0, 160) } : {}),
    ...(typeof step.message === "string" ? { message: step.message.slice(0, 1500) } : {}),
    ...(typeof step.externalUrl === "string" && safeHttpsUrl(step.externalUrl) ? { externalUrl: step.externalUrl.slice(0, 2000) } : {}),
    ...(deviceCode ? { deviceCode } : {}),
    ...(typeof step.placeholder === "string" ? { placeholder: step.placeholder.slice(0, 200) } : {}),
    ...(typeof step.sensitive === "boolean" ? { sensitive } : {}),
    ...(typeof step.executor === "string" ? { executor: step.executor.slice(0, 40) } : {}),
    ...(!sensitive && step.initialValue !== undefined && (typeof step.initialValue === "string" || typeof step.initialValue === "boolean" || Array.isArray(step.initialValue))
      ? { initialValue: step.initialValue }
      : {}),
    ...(rawOptions ? {
      choices: rawOptions.slice(0, 30).flatMap((choice) => {
        if (!choice || typeof choice !== "object") return [];
        const value = typeof choice.value === "string"
          ? choice.value.slice(0, 160)
          : typeof choice.value === "number" || typeof choice.value === "boolean"
            ? String(choice.value)
            : "";
        if (!value) return [];
        return [{
          value,
          label: typeof choice.label === "string" && choice.label.trim() ? choice.label.slice(0, 160) : value,
          ...(typeof choice.hint === "string" ? { hint: choice.hint.slice(0, 300) } : {}),
        }];
      }),
    } : {}),
  };
}

export default definePluginEntry({
  id: "salvacel-customer-channel-bridge",
  name: "Salvacel Customer Channel Bridge",
  description: "Intercepta ingresos WhatsApp de clientes para Salvacel, cancela respuestas autónomas y expone envío aprobado acotado.",
  register(api) {
    const config = api?.pluginConfig ?? api?.config ?? {};
    const fetchFn = api?.fetchImpl ?? globalThis.fetch;
    const dispatchFn = api?.dispatchGatewayMethod ?? dispatchGatewayMethod;
    const sendRoutePath = typeof config.sendRoutePath === "string" && config.sendRoutePath.startsWith("/")
      ? config.sendRoutePath
      : DEFAULT_SEND_ROUTE;
    const statusRoutePath = typeof config.statusRoutePath === "string" && config.statusRoutePath.startsWith("/")
      ? config.statusRoutePath
      : "/api/v1/salvacel/bridge-status";
    const modelAdminRoutePath = typeof config.modelAdminRoutePath === "string" && config.modelAdminRoutePath.startsWith("/")
      ? config.modelAdminRoutePath
      : DEFAULT_MODEL_ADMIN_ROUTE;
    const customerAgentId = typeof config.customerAgentId === "string" && /^[a-z0-9][a-z0-9_-]{1,79}$/i.test(config.customerAgentId)
      ? config.customerAgentId
      : "salvacel-customer-replies";
    const targetChannel = String(config.channel || DEFAULT_CHANNEL).toLowerCase();
    const allowedAccounts = Array.isArray(config.accountIds) && config.accountIds.length > 0
      ? config.accountIds.map((item) => String(item).trim())
      : ["default"];
    const hookRegistration = { beforeDispatch: false, replyPayloadSending: false };

    async function dispatchModelAdmin(method, params) {
      const response = await dispatchFn(method, params);
      if (response && typeof response === "object" && response.ok === false) {
        const message = response.error && typeof response.error === "object" && typeof response.error.message === "string"
          ? response.error.message.slice(0, 300)
          : "OpenClaw rechazó la operación.";
        const err = new Error(message);
        err.code = response.error && typeof response.error === "object" && typeof response.error.code === "string"
          ? response.error.code
          : undefined;
        throw err;
      }
      if (response && typeof response === "object" && Object.hasOwn(response, "payload")) {
        return response.payload;
      }
      return response;
    }

    // 1. Primary inbound interception: claim WhatsApp customer messages BEFORE normal LLM dispatch.
    api.on("before_dispatch", async (event, ctx) => {
      const { channel, accountId } = resolveChannelAndAccount(event, ctx);
      if (!isManagedTarget(config, channel, accountId)) {
        return undefined;
      }

      const rawChatId = String(event?.chatId ?? event?.threadId ?? event?.from ?? "");
      const isGroupChat = rawChatId.endsWith("@g.us") || event?.isGroup === true;

      if (!isGroupChat) {
        const normalized = normalizeInboundEvent(event, ctx, accountId);
        await postNormalizedEventToSalvacel(normalized, config, fetchFn);
      }

      // Always return { handled: true } without text so OpenClaw NEVER generates an autonomous reply.
      return { handled: true };
    });
    hookRegistration.beforeDispatch = true;

    // 2. Terminal defense-in-depth gate: cancel any autonomous ReplyPayload targeting managed customer WhatsApp.
    api.on("reply_payload_sending", async (event, ctx) => {
      const { channel, accountId } = resolveChannelAndAccount(event, ctx);
      if (!isManagedTarget(config, channel, accountId)) {
        return undefined;
      }
      if (config.blockAutoReply !== false) {
        return { cancel: true };
      }
      return undefined;
    });
    hookRegistration.replyPayloadSending = true;

    // 3. Observation-only hook: forward outbound delivery receipts to Salvacel.
    api.on("message_sent", async (event, ctx) => {
      const { channel, accountId } = resolveChannelAndAccount(event, ctx);
      if (!isManagedTarget(config, channel, accountId)) {
        return undefined;
      }
      const receipt = normalizeReceiptEvent(event, ctx, accountId);
      if (receipt) {
        await postNormalizedEventToSalvacel(receipt, config, fetchFn);
      }
      return undefined;
    });

    // 4. Read-only runtime proof for Salvacel's fail-closed pairing guard.
    api.registerHttpRoute({
      path: statusRoutePath,
      auth: "plugin",
      match: "exact",
      handler: async (req, res) => {
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "Método no permitido.", code: "VALIDATION_ERROR" });
          return true;
        }

        const expectedToken = readSecret(
          config.sendTokenFile,
          "SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE",
          DEFAULT_SEND_TOKEN_FILE,
        );
        if (expectedToken.length < MIN_SECRET_LENGTH) {
          sendJson(res, 503, { error: "Falta configurar el token del puente.", code: "NOT_CONFIGURED" });
          return true;
        }

        const authHeader = String(req.headers?.authorization || "");
        const suppliedToken = authHeader.replace(/^Bearer\s+/i, "").trim();
        if (!sameSecret(expectedToken, suppliedToken)) {
          sendJson(res, 401, { error: "No autorizado.", code: "UNAUTHORIZED" });
          return true;
        }

        const blockAutoReply = config.blockAutoReply !== false;
        sendJson(res, 200, {
          salvacelBridge: {
            pluginId: "salvacel-customer-channel-bridge",
            channel: targetChannel,
            accountIds: allowedAccounts,
            beforeDispatchHandled: hookRegistration.beforeDispatch,
            replyPayloadSendingCancelled: hookRegistration.replyPayloadSending && blockAutoReply,
            outboundBridgeOnly: blockAutoReply,
          },
        });
        return true;
      },
    });

    // 5. Scoped HTTP route for human-approved outbound sends from Salvacel backend only.
    api.registerHttpRoute({
      path: sendRoutePath,
      auth: "plugin",
      match: "exact",
      handler: async (req, res) => {
        if (req.method !== "POST") {
          sendJson(res, 405, { error: "Método no permitido.", code: "VALIDATION_ERROR" });
          return true;
        }

        const expectedToken = readSecret(
          config.sendTokenFile,
          "SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE",
          DEFAULT_SEND_TOKEN_FILE,
        );
        if (expectedToken.length < MIN_SECRET_LENGTH) {
          sendJson(res, 503, { error: "Falta configurar SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE.", code: "NOT_CONFIGURED" });
          return true;
        }

        const authHeader = String(req.headers?.authorization || "");
        const suppliedToken = authHeader.replace(/^Bearer\s+/i, "").trim();
        if (!sameSecret(expectedToken, suppliedToken)) {
          sendJson(res, 401, { error: "No autorizado.", code: "UNAUTHORIZED" });
          return true;
        }

        const parsed = await readJsonBody(req, MAX_SEND_BODY_BYTES);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { error: parsed.error, code: "VALIDATION_ERROR" });
          return true;
        }

        const validationError = validateApprovedSendPayload(parsed.body);
        if (validationError) {
          sendJson(res, 400, { error: validationError, code: "VALIDATION_ERROR" });
          return true;
        }

        const accountKey = parsed.body.accountKey.trim();
        if (!allowedAccounts.includes(accountKey)) {
          sendJson(res, 403, { error: "Cuenta no autorizada en el puente de clientes.", code: "FORBIDDEN" });
          return true;
        }

        try {
          const dispatchResult = await dispatchFn("send", {
            channel: targetChannel,
            accountId: accountKey,
            to: parsed.body.externalChatId.trim(),
            message: parsed.body.finalText,
            idempotencyKey: parsed.body.idempotencyKey.trim(),
          });
          const externalMessageId = typeof dispatchResult?.messageId === "string"
            ? dispatchResult.messageId.slice(0, 200)
            : typeof dispatchResult?.id === "string"
              ? dispatchResult.id.slice(0, 200)
              : null;

          sendJson(res, 200, {
            ok: true,
            status: "accepted_by_channel",
            externalMessageId,
            acceptedAt: new Date().toISOString(),
            retryable: false,
            simulated: false,
            errorCode: null,
            errorMessage: null,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message.slice(0, 300) : "Fallo al despachar envío en OpenClaw.";
          sendJson(res, 502, {
            ok: false,
            status: "failed",
            externalMessageId: null,
            acceptedAt: null,
            retryable: true,
            simulated: false,
            errorCode: "CHANNEL_UNAVAILABLE",
            errorMessage: message,
          });
        }
        return true;
      },
    });

    // 6. Narrow server-side administration surface for provider/model setup.
    // Salvacel sends this only from its authenticated backend; secrets are saved by OpenClaw.
    api.registerHttpRoute({
      path: modelAdminRoutePath,
      auth: "gateway",
      gatewayRuntimeScopeSurface: "trusted-operator",
      match: "exact",
      handler: async (req, res) => {
        if (req.method !== "POST") {
          sendJson(res, 405, { error: "Método no permitido.", code: "VALIDATION_ERROR" });
          return true;
        }
        const expectedToken = readSecret(
          config.sendTokenFile,
          "SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE",
          DEFAULT_SEND_TOKEN_FILE,
        );
        if (expectedToken.length < MIN_SECRET_LENGTH) {
          sendJson(res, 503, { error: "Falta configurar el token del puente.", code: "NOT_CONFIGURED" });
          return true;
        }
        const suppliedToken = String(req.headers?.["x-salvacel-channel-token"] || req.headers?.["X-Salvacel-Channel-Token"] || "").trim();
        if (!sameSecret(expectedToken, suppliedToken)) {
          sendJson(res, 401, { error: "No autorizado.", code: "UNAUTHORIZED" });
          return true;
        }
        const parsed = await readJsonBody(req, MAX_MODEL_ADMIN_BODY_BYTES);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { error: parsed.error, code: "VALIDATION_ERROR" });
          return true;
        }
        const validationError = validateModelAdminPayload(parsed.body);
        if (validationError) {
          sendJson(res, 400, { error: validationError, code: "VALIDATION_ERROR" });
          return true;
        }
        const operation = parsed.body.operation;
        try {
          if (operation === "models.getSelection") {
            const configResult = await dispatchModelAdmin("config.get", {});
            sendJson(res, 200, { ok: true, operation, result: extractAgentModelSelection(configResult, customerAgentId) });
            return true;
          }
          if (operation === "models.ensureAgent") {
            const configResult = await dispatchModelAdmin("config.get", {});
            const currentConfig = configResult?.config && typeof configResult.config === "object" ? configResult.config : configResult?.raw;
            const selection = extractAgentModelSelection(configResult, customerAgentId);
            if (selection.agentConfigured) {
              sendJson(res, 200, { ok: true, operation, result: { created: false, agentId: customerAgentId } });
              return true;
            }
            if (!selection.configHash || !currentConfig || typeof currentConfig !== "object") {
              sendJson(res, 409, { ok: false, operation, error: "OpenClaw no devolvió una versión válida de su configuración." });
              return true;
            }
            const setup = await dispatchModelAdmin("openclaw.setup.detect", {});
            const defaultWorkspace = typeof setup?.workspace === "string" ? setup.workspace : "";
            if (!defaultWorkspace) {
              sendJson(res, 409, { ok: false, operation, error: "OpenClaw no indicó la carpeta de trabajo para preparar el agente." });
              return true;
            }
            const workspace = join(dirname(defaultWorkspace), "workspaces", customerAgentId);
            const entries = currentConfig?.agents?.entries;
            const configuredEntries = Array.isArray(entries)
              ? entries
              : entries && typeof entries === "object" ? Object.values(entries) : [];
            if (Array.isArray(entries)) {
              sendJson(res, 409, { ok: false, operation, error: "OpenClaw usa una lista de agentes que requiere una migración explícita; no se modificó para evitar reemplazar la lista existente." });
              return true;
            }
            const configuredIds = entries && typeof entries === "object" ? Object.keys(entries) : [];
            const legacyDefaultId = configuredEntries.find((entry) => entry && typeof entry === "object" && entry.default === true)?.id;
            const configuredSystemAgent = currentConfig?.agents?.defaults?.systemAgent?.agentId;
            const preservedDefaultAgent = typeof configuredSystemAgent === "string" ? configuredSystemAgent
              : typeof legacyDefaultId === "string" ? legacyDefaultId
                : configuredIds.length === 1 ? configuredIds[0]
                  : configuredIds.length === 0 ? "main" : null;
            if (!preservedDefaultAgent) {
              sendJson(res, 409, { ok: false, operation, error: "OpenClaw tiene varios agentes sin un agente principal definido. Define el propietario predeterminado en OpenClaw antes de agregar el agente de Salvacel." });
              return true;
            }
            const entryPatch = {
              ...(!configuredIds.includes(preservedDefaultAgent) ? { [preservedDefaultAgent]: { workspace: defaultWorkspace } } : {}),
              [customerAgentId]: {
                name: "Salvacel · Propuestas de atención a clientes",
                workspace,
                tools: { profile: "minimal", allow: ["salvacel_customer_submit_proposal"] },
              },
            };
            await dispatchModelAdmin("config.patch", {
              baseHash: selection.configHash,
              raw: JSON.stringify({ agents: {
                ownership: "explicit",
                defaults: {
                  systemAgent: { agentId: preservedDefaultAgent },
                  authInheritance: { agentId: preservedDefaultAgent },
                },
                entries: entryPatch,
              } }),
            });
            sendJson(res, 200, { ok: true, operation, result: { created: true, agentId: customerAgentId } });
            return true;
          }
          if (operation === "models.setSelection") {
            const catalogResult = await dispatchModelAdmin("models.list", { agentId: customerAgentId });
            const offeredModels = new Set((Array.isArray(catalogResult?.models) ? catalogResult.models : [])
              .filter((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.provider === "string" && item.available !== false)
              .map((item) => toCanonicalModelRef(item.provider, item.id, item.selectionRef)));
            if (!offeredModels.has(parsed.body.primary) || parsed.body.fallbacks.some((model) => !offeredModels.has(model))) {
              sendJson(res, 400, { ok: false, operation, error: "El modelo principal o alguna alternativa ya no aparece disponible en el catálogo de OpenClaw. Actualiza la lista e inténtalo de nuevo." });
              return true;
            }
            const configResult = await dispatchModelAdmin("config.get", {});
            const selection = extractAgentModelSelection(configResult, customerAgentId);
            if (!selection.agentConfigured) {
              sendJson(res, 409, { ok: false, operation, error: "El agente de atención de clientes no aparece en la configuración del Gateway." });
              return true;
            }
            if (!selection.configHash) {
              sendJson(res, 409, { ok: false, operation, error: "OpenClaw no devolvió la versión de configuración. Actualiza e inténtalo de nuevo." });
              return true;
            }
            const currentConfig = configResult?.config && typeof configResult.config === "object" ? configResult.config : configResult?.raw;
            const entries = currentConfig?.agents?.entries;
            if (Array.isArray(entries)) {
              sendJson(res, 409, { ok: false, operation, error: "OpenClaw usa una lista de agentes heredada; migra los agentes en OpenClaw antes de guardar." });
              return true;
            }
            const protectedBefore = captureProtectedAgentsState(configResult, customerAgentId);
            const entry = entries && typeof entries === "object" ? entries[customerAgentId] : null;
            const oldModel = entry?.model;
            const model = oldModel && typeof oldModel === "object" && !Array.isArray(oldModel)
              ? { ...oldModel, primary: parsed.body.primary, fallbacks: parsed.body.fallbacks }
              : { primary: parsed.body.primary, fallbacks: parsed.body.fallbacks };
            await dispatchModelAdmin("config.patch", {
              baseHash: selection.configHash,
              raw: JSON.stringify({ agents: { entries: { [customerAgentId]: { model } } } }),
            });
            const afterConfigResult = await dispatchModelAdmin("config.get", {});
            const protectedAfter = captureProtectedAgentsState(afterConfigResult, customerAgentId);
            const confirmed = extractAgentModelSelection(afterConfigResult, customerAgentId);
            if (
              protectedAfter.defaultsModel !== protectedBefore.defaultsModel
              || protectedAfter.otherAgents !== protectedBefore.otherAgents
              || confirmed.inheritedFromDefaults
              || confirmed.primary !== parsed.body.primary
              || confirmed.fallbacks.length !== parsed.body.fallbacks.length
              || confirmed.fallbacks.some((item, idx) => item !== parsed.body.fallbacks[idx])
            ) {
              sendJson(res, 502, { ok: false, operation, error: "OpenClaw no confirmó la selección guardada para el agente de atención a clientes." });
              return true;
            }
            sendJson(res, 200, { ok: true, operation, result: { status: "saved", confirmed: true, primary: confirmed.primary, fallbacks: confirmed.fallbacks, selection: confirmed } });
            return true;
          }
          const result = await dispatchModelAdmin(operation, modelAdminRpcParams(parsed.body, customerAgentId));
          sendJson(res, 200, { ok: true, operation, result: sanitizeModelAdminResult(operation, result) });
        } catch (error) {
          let message = error instanceof Error ? error.message.slice(0, 300) : "OpenClaw rechazó la operación.";
          if (typeof parsed.body.apiKey === "string" && parsed.body.apiKey) message = message.split(parsed.body.apiKey).join("[credencial oculta]");
          const errorCode = error && typeof error === "object" && typeof error.code === "string" ? error.code : "";
          const status = errorCode === "INVALID_REQUEST" ? 400 : errorCode === "CONFLICT" ? 409 : 502;
          sendJson(res, status, { ok: false, operation, error: message });
        }
        return true;
      },
    });

    // 7. Scoped admin-http-rpc route for Salvacel's WhatsApp channel status and QR linking.
    // Strictly allowlisted to the 4 channel-admin RPC methods and protected by gateway token auth.
    const ALLOWED_ADMIN_RPC_METHODS = new Set([
      "channels.status",
      "web.login.start",
      "web.login.wait",
      "channels.logout",
    ]);
    api.registerHttpRoute({
      path: "/api/v1/admin/rpc",
      auth: "gateway",
      gatewayRuntimeScopeSurface: "trusted-operator",
      match: "exact",
      handler: async (req, res) => {
        if (req.method !== "POST") {
          sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "Método no permitido." } });
          return true;
        }
        const parsed = await readJsonBody(req, MAX_MODEL_ADMIN_BODY_BYTES);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: { code: "VALIDATION_ERROR", message: parsed.error } });
          return true;
        }
        const requestId = typeof parsed.body.id === "string" ? parsed.body.id.slice(0, 120) : null;
        const method = typeof parsed.body.method === "string" ? parsed.body.method.trim() : "";
        const params = parsed.body.params && typeof parsed.body.params === "object" && !Array.isArray(parsed.body.params)
          ? parsed.body.params
          : {};
        if (!ALLOWED_ADMIN_RPC_METHODS.has(method)) {
          sendJson(res, 403, { id: requestId, ok: false, error: { code: "FORBIDDEN_METHOD", message: "Método RPC no permitido." } });
          return true;
        }
        try {
          const raw = await dispatchFn(method, params);
          if (raw && typeof raw === "object" && raw.ok === false) {
            const err = raw.error && typeof raw.error === "object" ? raw.error : {};
            sendJson(res, 502, { id: requestId, ok: false, error: { code: String(err.code || "RPC_ERROR"), message: String(err.message || "OpenClaw rechazó la operación RPC.") } });
            return true;
          }
          const payload = raw && typeof raw === "object" && raw.payload && typeof raw.payload === "object"
            ? raw.payload
            : raw && typeof raw === "object"
              ? raw
              : {};
          sendJson(res, 200, { id: requestId, ok: true, payload });
        } catch (error) {
          const code = error && typeof error === "object" && typeof error.code === "string" ? error.code : "RPC_ERROR";
          const message = error instanceof Error ? error.message.slice(0, 300) : "OpenClaw rechazó la operación RPC.";
          sendJson(res, 502, { id: requestId, ok: false, error: { code, message } });
        }
        return true;
      },
    });
  },
});
