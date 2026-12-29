import { randomUUID } from "node:crypto";
import { auditActorAction, currentActor, hasPermission, isSameOriginRequest, type WorkshopActor } from "@/backend/http/auth";
import {
  isSafeHttpsUrl,
  openClawModelAdminRequestSchema,
  toCanonicalModelRef,
  type OpenClawAgentSelectionResult,
  type OpenClawAuthStatusResult,
  type OpenClawModelAdminRequest,
  type OpenClawModelsListResult,
  type OpenClawProbeResult,
  type OpenClawSetupDetectResult,
  type OpenClawWizardResult,
  type OpenClawWizardStep,
} from "@/shared/customer-messaging/openclaw-models";
import {
  CHANNEL_CREDENTIAL_ENV_VARS,
  readChannelAdminCredentials,
  readChannelSendCredentials,
  readSecretFromFileEnv,
} from "./credentials";

const MAX_BODY_BYTES = 16_384;
const MAX_UPSTREAM_RESPONSE_BYTES = 262_144;
const DEFAULT_CUSTOMER_AGENT_ID = "salvacel-customer-replies";
const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,79}$/i;

const noStoreHeaders: HeadersInit = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

export interface ModelAdminHandlerDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  resolveActor?: (request: Request) => Promise<WorkshopActor | null>;
  auditAction?: (actor: WorkshopActor, action: string, meta?: Record<string, unknown>) => Promise<void>;
  isSameOrigin?: (request: Request) => boolean;
  customerAgentId?: string;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStoreHeaders });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function resolveCustomerAgentId(env: NodeJS.ProcessEnv, explicit?: string): string {
  const candidate = (explicit ?? env.OPENCLAW_CUSTOMER_AGENT_ID ?? "").trim();
  return AGENT_ID_PATTERN.test(candidate) ? candidate : DEFAULT_CUSTOMER_AGENT_ID;
}

function parsePrivateBridgeUrl(sendUrl: string): URL | null {
  try {
    const url = new URL(sendUrl);
    if (url.pathname !== "/api/v1/salvacel/customer-send") return null;
    url.pathname = "/api/v1/salvacel/model-admin";
    return url;
  } catch {
    return null;
  }
}

function redactSecrets(message: string, secrets: Array<string | null | undefined>): string {
  let clean = message
    .replace(/Bearer\s+\S+/gi, "Bearer [oculto]")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "[credencial oculta]");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      clean = clean.split(secret).join("[credencial oculta]");
    }
  }
  return clean.trim().slice(0, 300);
}

async function readBoundedBody(request: Request): Promise<string | null> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

async function readBoundedUpstreamJson(
  response: Response,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_UPSTREAM_RESPONSE_BYTES) {
    return { ok: false, status: 502, error: "OpenClaw devolvió una respuesta demasiado grande." };
  }
  try {
    return { ok: true, data: text ? JSON.parse(text) : {} };
  } catch {
    return { ok: false, status: 502, error: "OpenClaw devolvió una respuesta JSON no válida." };
  }
}

function sanitizeWizardStep(raw: unknown): OpenClawWizardStep | undefined {
  if (!isRecord(raw)) return undefined;
  const sensitive = raw.sensitive === true;
  let deviceCode: OpenClawWizardStep["deviceCode"];
  if (typeof raw.deviceCode === "string" && raw.deviceCode.trim()) {
    deviceCode = { code: raw.deviceCode.trim().slice(0, 120) };
  } else if (isRecord(raw.deviceCode) && typeof raw.deviceCode.code === "string" && raw.deviceCode.code.trim()) {
    deviceCode = {
      code: raw.deviceCode.code.trim().slice(0, 120),
      ...(typeof raw.deviceCode.expiresInMinutes === "number" && Number.isFinite(raw.deviceCode.expiresInMinutes)
        ? { expiresInMinutes: Math.max(0, Math.min(180, Math.trunc(raw.deviceCode.expiresInMinutes))) }
        : {}),
      ...(typeof raw.deviceCode.message === "string" ? { message: raw.deviceCode.message.slice(0, 600) } : {}),
    };
  }
  const rawOptions = Array.isArray(raw.options) ? raw.options : Array.isArray(raw.choices) ? raw.choices : null;
  const choices = rawOptions
    ? rawOptions.slice(0, 30).flatMap((choice) => {
        if (!isRecord(choice)) return [];
        const rawVal = choice.value;
        const value = typeof rawVal === "string"
          ? rawVal.slice(0, 160)
          : typeof rawVal === "number" || typeof rawVal === "boolean"
            ? String(rawVal)
            : "";
        if (!value) return [];
        const label = typeof choice.label === "string" && choice.label.trim() ? choice.label.slice(0, 160) : value;
        return [{
          value,
          label,
          ...(typeof choice.hint === "string" ? { hint: choice.hint.slice(0, 300) } : {}),
        }];
      })
    : undefined;

  return {
    ...(typeof raw.id === "string" ? { id: raw.id.slice(0, 120) } : {}),
    ...(typeof raw.type === "string" ? { type: raw.type.slice(0, 40) } : {}),
    ...(typeof raw.title === "string" ? { title: raw.title.slice(0, 160) } : {}),
    ...(typeof raw.message === "string" ? { message: raw.message.slice(0, 1500) } : {}),
    ...(isSafeHttpsUrl(raw.externalUrl) ? { externalUrl: raw.externalUrl.trim() } : {}),
    ...(deviceCode ? { deviceCode } : {}),
    ...(typeof raw.placeholder === "string" ? { placeholder: raw.placeholder.slice(0, 200) } : {}),
    ...(typeof raw.sensitive === "boolean" ? { sensitive } : {}),
    ...(typeof raw.executor === "string" ? { executor: raw.executor.slice(0, 40) } : {}),
    ...(!sensitive && raw.initialValue !== undefined && (typeof raw.initialValue === "string" || typeof raw.initialValue === "boolean" || Array.isArray(raw.initialValue))
      ? { initialValue: raw.initialValue }
      : {}),
    ...(choices && choices.length > 0 ? { choices } : {}),
  };
}

export function sanitizeSetupDetectResult(raw: unknown): OpenClawSetupDetectResult {
  const obj = isRecord(raw) ? raw : {};
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  const unavailableCandidates = Array.isArray(obj.unavailableCandidates) ? obj.unavailableCandidates : [];
  const manualProviders = Array.isArray(obj.manualProviders) ? obj.manualProviders : [];
  const authOptions = Array.isArray(obj.authOptions) ? obj.authOptions : [];
  const prepareOptions = Array.isArray(obj.prepareOptions) ? obj.prepareOptions : [];
  const recommendedInstalls = Array.isArray(obj.recommendedInstalls) ? obj.recommendedInstalls : [];

  return {
    candidates: candidates.slice(0, 100).flatMap((item) => {
      if (!isRecord(item) || typeof item.kind !== "string" || typeof item.modelRef !== "string") return [];
      return [{
        kind: item.kind.slice(0, 120),
        modelRef: item.modelRef.slice(0, 240),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.modelRef.slice(0, 160),
        detail: typeof item.detail === "string" ? item.detail.slice(0, 400) : "",
        recommended: item.recommended === true,
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" as const } : {}),
        ...(typeof item.credentials === "boolean" ? { credentials: item.credentials } : {}),
        ...(isSafeHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
      }];
    }),
    unavailableCandidates: unavailableCandidates.slice(0, 100).flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.reason !== "string") return [];
      return [{
        id: item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        detail: typeof item.detail === "string" ? item.detail.slice(0, 400) : "",
        reason: item.reason.slice(0, 400),
        ...(typeof item.authOptionId === "string" ? { authOptionId: item.authOptionId.slice(0, 160) } : {}),
        ...(typeof item.manualProviderId === "string" ? { manualProviderId: item.manualProviderId.slice(0, 160) } : {}),
        ...(isSafeHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
      }];
    }),
    manualProviders: manualProviders.slice(0, 100).flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string") return [];
      return [{
        id: item.id.slice(0, 160),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(typeof item.hint === "string" ? { hint: item.hint.slice(0, 400) } : {}),
        ...(typeof item.groupLabel === "string" ? { groupLabel: item.groupLabel.slice(0, 120) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" as const } : {}),
        ...(isSafeHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
      }];
    }),
    authOptions: authOptions.slice(0, 150).flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.kind !== "string") return [];
      return [{
        id: item.id.slice(0, 160),
        kind: item.kind.slice(0, 40),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(typeof item.hint === "string" ? { hint: item.hint.slice(0, 400) } : {}),
        ...(typeof item.groupLabel === "string" ? { groupLabel: item.groupLabel.slice(0, 120) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" as const } : {}),
        ...(isSafeHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
        featured: item.featured === true,
      }];
    }),
    prepareOptions: prepareOptions.slice(0, 50).flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string") return [];
      return [{
        id: item.id.slice(0, 160),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        ...(typeof item.hint === "string" ? { hint: item.hint.slice(0, 400) } : {}),
        ...(typeof item.actionLabel === "string" ? { actionLabel: item.actionLabel.slice(0, 120) } : {}),
        ...(item.modelTarget === "utility" ? { modelTarget: "utility" as const } : {}),
        ...(isSafeHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
      }];
    }),
    recommendedInstalls: recommendedInstalls.slice(0, 30).flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string") return [];
      return [{
        id: item.id.slice(0, 160),
        label: typeof item.label === "string" ? item.label.slice(0, 160) : item.id.slice(0, 160),
        ...(typeof item.brandId === "string" ? { brandId: item.brandId.slice(0, 80) } : {}),
        hint: typeof item.hint === "string" ? item.hint.slice(0, 400) : "",
        ...(isSafeHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
      }];
    }),
    setupComplete: obj.setupComplete === true,
    ...(typeof obj.configuredModel === "string" ? { configuredModel: obj.configuredModel.slice(0, 240) } : {}),
    ...(typeof obj.setupModel === "string" ? { setupModel: obj.setupModel.slice(0, 240) } : {}),
    ...(typeof obj.utilityModel === "string" ? { utilityModel: obj.utilityModel.slice(0, 240) } : {}),
  };
}

export function sanitizeAuthStatusResult(raw: unknown): OpenClawAuthStatusResult {
  const obj = isRecord(raw) ? raw : {};
  const providers = Array.isArray(obj.providers) ? obj.providers : [];
  const capabilities = Array.isArray(obj.providerCapabilities) ? obj.providerCapabilities : [];
  const unavailable = isRecord(obj.unavailable) && typeof obj.unavailable.message === "string"
    ? {
        code: typeof obj.unavailable.code === "string" ? obj.unavailable.code.slice(0, 80) : "UNAVAILABLE",
        message: obj.unavailable.message.slice(0, 400),
      }
    : undefined;

  return {
    providers: providers.slice(0, 200).flatMap((item) => {
      if (!isRecord(item) || typeof item.provider !== "string") return [];
      const profiles = Array.isArray(item.profiles) ? item.profiles : [];
      const apiKey = isRecord(item.apiKey) && typeof item.apiKey.source === "string"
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
          if (!isRecord(profile)) return [];
          const expiry = isRecord(profile.expiry) ? profile.expiry : null;
          const expiresAt = typeof profile.expiresAt === "string"
            ? profile.expiresAt.slice(0, 80)
            : typeof expiry?.expiresAt === "string"
              ? expiry.expiresAt.slice(0, 80)
              : typeof expiry?.at === "number" && Number.isFinite(expiry.at)
                ? new Date(expiry.at).toISOString()
                : undefined;
          const expiryLabel = typeof profile.expiryLabel === "string"
            ? profile.expiryLabel.slice(0, 80)
            : typeof expiry?.label === "string"
              ? expiry.label.slice(0, 80)
              : undefined;
          return [{
            ...(typeof profile.profileId === "string" ? { profileId: profile.profileId.slice(0, 160) } : {}),
            ...(typeof profile.mode === "string"
              ? { mode: profile.mode.slice(0, 40) }
              : typeof profile.type === "string"
                ? { mode: profile.type.slice(0, 40) }
                : {}),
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
      if (!isRecord(cap) || typeof cap.provider !== "string") return [];
      const providerId = cap.provider.slice(0, 80);
      const loginOptions = Array.isArray(cap.loginOptions)
        ? cap.loginOptions.slice(0, 30).flatMap((opt) => {
            if (!isRecord(opt) || typeof opt.id !== "string" || typeof opt.kind !== "string") return [];
            return [{
              id: opt.id.slice(0, 160),
              brandId: typeof opt.brandId === "string" ? opt.brandId.slice(0, 80) : providerId,
              label: typeof opt.label === "string" ? opt.label.slice(0, 160) : opt.id.slice(0, 160),
              ...(typeof opt.hint === "string" ? { hint: opt.hint.slice(0, 400) } : {}),
              ...(typeof opt.groupLabel === "string" ? { groupLabel: opt.groupLabel.slice(0, 120) } : {}),
              kind: opt.kind.slice(0, 40),
              featured: opt.featured === true,
              ...(isSafeHttpsUrl(opt.docsUrl) ? { docsUrl: opt.docsUrl.trim() } : {}),
              ...(isSafeHttpsUrl(opt.website) ? { website: opt.website.trim() } : {}),
            }];
          })
        : undefined;
      return [{
        provider: providerId,
        apiKeySupported: cap.apiKeySupported === true,
        quickApiKeySetup: cap.quickApiKeySetup === true,
        ...(loginOptions && loginOptions.length > 0 ? { loginOptions } : {}),
      }];
    }),
    ...(unavailable ? { unavailable } : {}),
  };
}

export function sanitizeModelsListResult(raw: unknown): OpenClawModelsListResult {
  const obj = isRecord(raw) ? raw : {};
  const models = Array.isArray(obj.models) ? obj.models : [];
  const outcomes = Array.isArray(obj.providerOutcomes) ? obj.providerOutcomes : [];
  const pendingProviders = Array.isArray(obj.pendingProviders)
    ? obj.pendingProviders.filter((item): item is string => typeof item === "string").slice(0, 100).map((item) => item.slice(0, 80))
    : [];

  return {
    models: models.slice(0, 500).flatMap((item) => {
      if (!isRecord(item)) return [];
      const id = typeof item.id === "string" ? item.id.trim().slice(0, 180) : "";
      const provider = typeof item.provider === "string" ? item.provider.trim().slice(0, 80) : "";
      if (!id || !provider) return [];
      const selectionRef = typeof item.selectionRef === "string"
        ? item.selectionRef.trim().slice(0, 240)
        : typeof item.modelRef === "string"
          ? item.modelRef.trim().slice(0, 240)
          : undefined;
      const modelRef = toCanonicalModelRef(provider, id, selectionRef);
      return [{
        id,
        modelRef,
        provider,
        name: typeof item.name === "string" && item.name.trim() ? item.name.slice(0, 160) : id,
        ...(typeof item.available === "boolean" ? { available: item.available } : {}),
        ...(typeof item.unavailableReason === "string" ? { unavailableReason: item.unavailableReason.slice(0, 240) } : {}),
        ...(typeof item.contextWindow === "number" && Number.isFinite(item.contextWindow) ? { contextWindow: item.contextWindow } : {}),
        ...(Array.isArray(item.input) ? { input: item.input.filter((x): x is string => typeof x === "string").slice(0, 8) } : {}),
        ...(typeof item.reasoning === "boolean" ? { reasoning: item.reasoning } : {}),
      }];
    }),
    providerOutcomes: outcomes.slice(0, 200).flatMap((item) => {
      if (!isRecord(item) || typeof item.provider !== "string" || typeof item.status !== "string") return [];
      return [{
        provider: item.provider.slice(0, 80),
        ...(typeof item.profileId === "string" ? { profileId: item.profileId.slice(0, 160) } : {}),
        status: item.status.slice(0, 80),
      }];
    }),
    pendingProviders,
  };
}

export function sanitizeWizardResult(raw: unknown): OpenClawWizardResult {
  const obj = isRecord(raw) ? raw : {};
  const step = sanitizeWizardStep(obj.step);
  const modelActivation = isRecord(obj.modelActivation) && typeof obj.modelActivation.modelRef === "string"
    ? {
        modelRef: obj.modelActivation.modelRef.slice(0, 240),
        ...(typeof obj.modelActivation.modelTarget === "string" ? { modelTarget: obj.modelActivation.modelTarget.slice(0, 40) } : {}),
        ...(obj.modelActivation.gatewayRestartRequired === true ? { gatewayRestartRequired: true } : {}),
      }
    : undefined;
  const activationRejection = isRecord(obj.activationRejection)
    ? {
        ...(typeof obj.activationRejection.disposition === "string" ? { disposition: obj.activationRejection.disposition.slice(0, 80) } : {}),
        ...(typeof obj.activationRejection.status === "string" ? { status: obj.activationRejection.status.slice(0, 80) } : {}),
      }
    : undefined;

  return {
    ...(typeof obj.status === "string" ? { status: obj.status.slice(0, 80) } : {}),
    ...(typeof obj.done === "boolean" ? { done: obj.done } : {}),
    ...(typeof obj.sessionId === "string" ? { sessionId: obj.sessionId.slice(0, 80) } : {}),
    ...(isSafeHttpsUrl(obj.openUrl) ? { openUrl: obj.openUrl.trim() } : {}),
    ...(typeof obj.message === "string" ? { message: obj.message.slice(0, 1000) } : {}),
    ...(typeof obj.error === "string" ? { error: obj.error.slice(0, 600) } : {}),
    ...(typeof obj.modelRef === "string" ? { modelRef: obj.modelRef.slice(0, 240) } : {}),
    ...(typeof obj.preparedModelRef === "string" ? { preparedModelRef: obj.preparedModelRef.slice(0, 240) } : {}),
    ...(typeof obj.latencyMs === "number" && Number.isFinite(obj.latencyMs) ? { latencyMs: obj.latencyMs } : {}),
    ...(Array.isArray(obj.lines)
      ? { lines: obj.lines.filter((line): line is string => typeof line === "string").slice(0, 20).map((line) => line.slice(0, 300)) }
      : {}),
    ...(modelActivation ? { modelActivation } : {}),
    ...(activationRejection ? { activationRejection } : {}),
    ...(step ? { step } : {}),
  };
}

function sanitizeProbeResult(raw: unknown, fallbackProvider: string): OpenClawProbeResult {
  const obj = isRecord(raw) ? raw : {};
  const results = Array.isArray(obj.results) ? obj.results : [];
  return {
    provider: typeof obj.provider === "string" ? obj.provider.slice(0, 80) : fallbackProvider,
    status: typeof obj.status === "string" ? obj.status.slice(0, 40) : "unknown",
    ...(typeof obj.latencyMs === "number" && Number.isFinite(obj.latencyMs) ? { latencyMs: obj.latencyMs } : {}),
    ...(typeof obj.error === "string" ? { error: obj.error.slice(0, 400) } : {}),
    results: results.slice(0, 30).flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.status !== "string") return [];
      return [{
        ...(typeof entry.profileId === "string" ? { profileId: entry.profileId.slice(0, 160) } : {}),
        label: typeof entry.label === "string" ? entry.label.slice(0, 160) : fallbackProvider,
        status: entry.status.slice(0, 40),
        ...(typeof entry.latencyMs === "number" && Number.isFinite(entry.latencyMs) ? { latencyMs: entry.latencyMs } : {}),
        ...(typeof entry.error === "string" ? { error: entry.error.slice(0, 400) } : {}),
      }];
    }),
  };
}

function extractConfigObject(configResult: unknown): Record<string, unknown> | null {
  if (!isRecord(configResult)) return null;
  if (isRecord(configResult.config)) return configResult.config;
  if (isRecord(configResult.raw)) return configResult.raw;
  if (typeof configResult.raw === "string") {
    try {
      const parsed = JSON.parse(configResult.raw);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function extractAgentSelectionFromConfig(
  configResult: unknown,
  customerAgentId: string,
): OpenClawAgentSelectionResult {
  const config = extractConfigObject(configResult);
  const agents = isRecord(config?.agents) ? config.agents : null;
  const entries = agents?.entries;
  const agent = Array.isArray(entries)
    ? entries.find((item) => isRecord(item) && item.id === customerAgentId)
    : isRecord(entries) && isRecord(entries[customerAgentId])
      ? entries[customerAgentId]
      : null;
  const defaults = isRecord(agents?.defaults) ? agents.defaults : null;
  const explicitModel = isRecord(agent) ? agent.model : undefined;
  const defaultModel = defaults?.model;
  const hasExplicit = typeof explicitModel === "string"
    ? explicitModel.trim().length > 0
    : isRecord(explicitModel) && typeof explicitModel.primary === "string" && explicitModel.primary.trim().length > 0;
  const resolved = hasExplicit ? explicitModel : defaultModel;
  const primary = typeof resolved === "string" && resolved.trim()
    ? resolved.trim().slice(0, 240)
    : isRecord(resolved) && typeof resolved.primary === "string" && resolved.primary.trim()
      ? resolved.primary.trim().slice(0, 240)
      : null;
  const fallbacks = isRecord(resolved) && Array.isArray(resolved.fallbacks)
    ? resolved.fallbacks.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim().slice(0, 240)).slice(0, 5)
    : [];
  const configHash = isRecord(configResult) && typeof configResult.hash === "string" ? configResult.hash : null;

  return {
    agentId: customerAgentId,
    primary,
    fallbacks,
    inheritedFromDefaults: !hasExplicit && primary !== null,
    agentConfigured: Boolean(agent),
    configHash,
  };
}

function captureProtectedAgentsSnapshot(configResult: unknown, customerAgentId: string): {
  defaultsModel: string;
  otherAgents: string;
} {
  const config = extractConfigObject(configResult);
  const agents = isRecord(config?.agents) ? config.agents : null;
  const defaults = isRecord(agents?.defaults) ? agents.defaults : null;
  const defaultsModel = JSON.stringify(defaults?.model ?? null);
  const entries = agents?.entries;
  if (isRecord(entries)) {
    const others: Record<string, unknown> = {};
    for (const [id, entry] of Object.entries(entries)) {
      if (id !== customerAgentId) others[id] = entry;
    }
    return { defaultsModel, otherAgents: JSON.stringify(others) };
  }
  return { defaultsModel, otherAgents: JSON.stringify(entries ?? null) };
}

type AdminRpcResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; status: number; error: string };

async function callAdminHttpRpc(params: {
  adminRpcUrl: string;
  adminToken: string;
  method: "models.list" | "models.authStatus" | "config.get" | "config.patch";
  rpcParams: Record<string, unknown>;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  secretsToRedact: Array<string | null | undefined>;
}): Promise<AdminRpcResult> {
  const response = await params.fetchImpl(params.adminRpcUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.adminToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      id: `salvacel-model-admin-${randomUUID()}`,
      method: params.method,
      params: params.rpcParams,
    }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(params.timeoutMs),
  });

  const parsed = await readBoundedUpstreamJson(response);
  if (!parsed.ok) return parsed;
  if (!isRecord(parsed.data)) {
    return { ok: false, status: 502, error: "OpenClaw devolvió un formato inesperado." };
  }
  if (!response.ok || parsed.data.ok === false || isRecord(parsed.data.error)) {
    const errObj = isRecord(parsed.data.error) ? parsed.data.error : {};
    const rawMsg = typeof errObj.message === "string"
      ? errObj.message
      : typeof parsed.data.message === "string"
        ? parsed.data.message
        : "OpenClaw rechazó la operación administrativa.";
    const status = response.status >= 400 && response.status < 500 ? response.status : 502;
    return { ok: false, status, error: redactSecrets(rawMsg, params.secretsToRedact) };
  }
  const payload = isRecord(parsed.data.payload)
    ? parsed.data.payload
    : isRecord(parsed.data.result)
      ? parsed.data.result
      : parsed.data;
  return { ok: true, payload };
}

async function callBridgeModelAdmin(params: {
  bridgeUrl: URL;
  adminToken: string;
  sendToken: string;
  body: OpenClawModelAdminRequest;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  secretsToRedact: Array<string | null | undefined>;
}): Promise<{ ok: true; result: unknown } | { ok: false; status: number; error: string }> {
  const response = await params.fetchImpl(params.bridgeUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.adminToken}`,
      "X-Salvacel-Channel-Token": params.sendToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(params.body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(params.timeoutMs),
  });

  const parsed = await readBoundedUpstreamJson(response);
  if (!parsed.ok) return parsed;
  if (!isRecord(parsed.data) || !response.ok || parsed.data.ok !== true) {
    const rawMsg = isRecord(parsed.data) && typeof parsed.data.error === "string"
      ? parsed.data.error
      : "OpenClaw no pudo completar la operación.";
    const status = response.status >= 400 && response.status < 500 ? response.status : 502;
    return { ok: false, status, error: redactSecrets(rawMsg, params.secretsToRedact) };
  }
  return { ok: true, result: parsed.data.result };
}

const AUDITED_OPERATIONS = new Set<OpenClawModelAdminRequest["operation"]>([
  "models.ensureAgent",
  "models.setSelection",
  "models.authSetApiKey",
  "models.authLogout",
  "openclaw.setup.auth.start",
  "openclaw.setup.prepare.start",
  "openclaw.setup.activate.start",
  "wizard.next",
  "wizard.cancel",
]);

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

export async function handleCustomerMessagingModelAdmin(
  request: Request,
  deps: ModelAdminHandlerDeps = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const resolveActorFn = deps.resolveActor ?? currentActor;
  const auditActionFn = deps.auditAction ?? ((actor, action) => auditActorAction(actor, action));
  const sameOriginFn = deps.isSameOrigin ?? isSameOriginRequest;

  if (request.method !== "POST") return json({ error: "Método no permitido." }, 405);
  if (!sameOriginFn(request)) return json({ error: "La solicitud no es válida." }, 403);

  const actor = await resolveActorFn(request);
  if (!actor) return json({ error: "Inicia sesión para continuar." }, 401);
  if (!hasPermission(actor, "messaging.configure")) {
    return json({ error: "Tu cuenta no puede configurar los modelos del agente." }, 403);
  }

  let raw: string | null;
  try {
    raw = await readBoundedBody(request);
  } catch {
    return json({ error: "No se pudo leer la solicitud." }, 400);
  }
  if (raw === null) return json({ error: "La solicitud excede el tamaño permitido." }, 413);

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "La solicitud no contiene JSON válido." }, 400);
  }

  const parsed = openClawModelAdminRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return json({ error: "Revisa los datos de configuración enviados." }, 400);
  }

  const data = parsed.data;
  if (
    data.operation === "models.setSelection"
    && (data.fallbacks.includes(data.primary) || new Set(data.fallbacks).size !== data.fallbacks.length)
  ) {
    return json({ error: "Selecciona modelos alternativos distintos del principal y entre sí." }, 400);
  }
  if (data.operation === "models.authLogout" && data.credentialType && data.profileIds) {
    return json({ error: "Indica clave de API o perfiles específicos, no ambos al mismo tiempo." }, 400);
  }

  const customerAgentId = resolveCustomerAgentId(env, deps.customerAgentId);
  const adminCreds = readChannelAdminCredentials(env);
  const sendCreds = readChannelSendCredentials(env);
  const gatewayAdminToken = adminCreds.ok
    ? adminCreds.adminToken
    : readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile, env);
  const bridgeUrl = sendCreds.ok ? parsePrivateBridgeUrl(sendCreds.sendUrl) : null;

  const suppliedApiKey = "apiKey" in data ? data.apiKey : undefined;
  const secretsToRedact = [gatewayAdminToken, sendCreds.ok ? sendCreds.sendToken : null, suppliedApiKey];
  const operation = data.operation;
  const timeoutMs =
    operation === "models.list" || operation === "models.authStatus" || operation === "models.getSelection" || operation === "openclaw.setup.detect"
      ? 90_000
      : 60_000;

  const auditIfNeeded = async () => {
    if (!AUDITED_OPERATIONS.has(operation)) return;
    const safeMeta: Record<string, unknown> = { agentId: customerAgentId };
    if (data.operation === "models.setSelection") {
      safeMeta.primary = data.primary;
      safeMeta.fallbacksCount = data.fallbacks.length;
    } else if (data.operation === "models.authSetApiKey" || data.operation === "models.authLogout") {
      safeMeta.provider = data.provider;
    } else if (data.operation === "openclaw.setup.auth.start" || data.operation === "openclaw.setup.prepare.start") {
      safeMeta.authChoice = data.authChoice;
    } else if (data.operation === "openclaw.setup.activate.start") {
      safeMeta.kind = data.kind;
      if (data.authChoice) safeMeta.authChoice = data.authChoice;
      if (data.modelRef) safeMeta.modelRef = data.modelRef;
    }
    await auditActionFn(actor, `customer_messaging.${operation.replaceAll(".", "_")}`, safeMeta);
  };

  try {
    // 1. Native OpenClaw admin-http-rpc surface for read/config/selection operations when configured.
    if (
      adminCreds.ok
      && (operation === "models.list" || operation === "models.authStatus" || operation === "models.getSelection" || operation === "models.setSelection")
    ) {
      if (operation === "models.list") {
        const rpc = await callAdminHttpRpc({
          adminRpcUrl: adminCreds.adminRpcUrl,
          adminToken: adminCreds.adminToken,
          method: "models.list",
          rpcParams: { agentId: customerAgentId, ...(data.refresh ? { refresh: true } : {}) },
          timeoutMs,
          fetchImpl,
          secretsToRedact,
        });
        if (!rpc.ok) return json({ error: rpc.error }, rpc.status);
        return json({ ok: true, operation, result: sanitizeModelsListResult(rpc.payload) });
      }

      if (operation === "models.authStatus") {
        const rpc = await callAdminHttpRpc({
          adminRpcUrl: adminCreds.adminRpcUrl,
          adminToken: adminCreds.adminToken,
          method: "models.authStatus",
          rpcParams: { agentId: customerAgentId, ...(data.refresh ? { refresh: true } : {}) },
          timeoutMs,
          fetchImpl,
          secretsToRedact,
        });
        if (!rpc.ok) return json({ error: rpc.error }, rpc.status);
        return json({ ok: true, operation, result: sanitizeAuthStatusResult(rpc.payload) });
      }

      if (operation === "models.getSelection") {
        const rpc = await callAdminHttpRpc({
          adminRpcUrl: adminCreds.adminRpcUrl,
          adminToken: adminCreds.adminToken,
          method: "config.get",
          rpcParams: {},
          timeoutMs,
          fetchImpl,
          secretsToRedact,
        });
        if (!rpc.ok) return json({ error: rpc.error }, rpc.status);
        return json({ ok: true, operation, result: extractAgentSelectionFromConfig(rpc.payload, customerAgentId) });
      }

      // operation === "models.setSelection"
      const listRpc = await callAdminHttpRpc({
        adminRpcUrl: adminCreds.adminRpcUrl,
        adminToken: adminCreds.adminToken,
        method: "models.list",
        rpcParams: { agentId: customerAgentId },
        timeoutMs,
        fetchImpl,
        secretsToRedact,
      });
      if (!listRpc.ok) return json({ error: listRpc.error }, listRpc.status);
      const catalog = sanitizeModelsListResult(listRpc.payload);
      const offeredAvailable = new Set(
        catalog.models
          .filter((model) => model.available !== false)
          .map((model) => model.modelRef),
      );
      if (!offeredAvailable.has(data.primary) || data.fallbacks.some((modelRef) => !offeredAvailable.has(modelRef))) {
        return json({
          error: "El modelo principal o alguna alternativa no está disponible en el catálogo actual de OpenClaw. Actualiza la lista e inténtalo de nuevo.",
        }, 400);
      }

      const beforeConfigRpc = await callAdminHttpRpc({
        adminRpcUrl: adminCreds.adminRpcUrl,
        adminToken: adminCreds.adminToken,
        method: "config.get",
        rpcParams: {},
        timeoutMs,
        fetchImpl,
        secretsToRedact,
      });
      if (!beforeConfigRpc.ok) return json({ error: beforeConfigRpc.error }, beforeConfigRpc.status);

      const beforeSelection = extractAgentSelectionFromConfig(beforeConfigRpc.payload, customerAgentId);
      if (!beforeSelection.agentConfigured) {
        return json({ error: "El agente de atención a clientes no existe todavía en la configuración del Gateway." }, 409);
      }
      if (!beforeSelection.configHash) {
        return json({ error: "OpenClaw no devolvió la versión de configuración actual. Actualiza e inténtalo de nuevo." }, 409);
      }

      const currentConfig = extractConfigObject(beforeConfigRpc.payload);
      const agentsObj = isRecord(currentConfig?.agents) ? currentConfig.agents : null;
      if (Array.isArray(agentsObj?.entries)) {
        return json({ error: "OpenClaw usa una lista de agentes heredada; actualiza los agentes en OpenClaw antes de guardar." }, 409);
      }

      const protectedBefore = captureProtectedAgentsSnapshot(beforeConfigRpc.payload, customerAgentId);
      const agentEntry = isRecord(agentsObj?.entries) && isRecord(agentsObj.entries[customerAgentId])
        ? agentsObj.entries[customerAgentId]
        : null;
      const oldModel = isRecord(agentEntry?.model) ? agentEntry.model : null;
      const nextModel = oldModel
        ? { ...oldModel, primary: data.primary, fallbacks: data.fallbacks }
        : { primary: data.primary, fallbacks: data.fallbacks };

      const patchRpc = await callAdminHttpRpc({
        adminRpcUrl: adminCreds.adminRpcUrl,
        adminToken: adminCreds.adminToken,
        method: "config.patch",
        rpcParams: {
          baseHash: beforeSelection.configHash,
          raw: JSON.stringify({
            agents: {
              entries: {
                [customerAgentId]: { model: nextModel },
              },
            },
          }),
        },
        timeoutMs,
        fetchImpl,
        secretsToRedact,
      });
      if (!patchRpc.ok) return json({ error: patchRpc.error }, patchRpc.status);

      // Mandatory post-save confirmation read from Gateway.
      const afterConfigRpc = await callAdminHttpRpc({
        adminRpcUrl: adminCreds.adminRpcUrl,
        adminToken: adminCreds.adminToken,
        method: "config.get",
        rpcParams: {},
        timeoutMs,
        fetchImpl,
        secretsToRedact,
      });
      if (!afterConfigRpc.ok) {
        return json({ error: "OpenClaw aceptó el guardado, pero no se pudo confirmar el estado actual. Actualiza antes de continuar." }, 502);
      }
      const protectedAfter = captureProtectedAgentsSnapshot(afterConfigRpc.payload, customerAgentId);
      if (
        protectedAfter.defaultsModel !== protectedBefore.defaultsModel
        || protectedAfter.otherAgents !== protectedBefore.otherAgents
      ) {
        return json({ error: "Se detectó un cambio inesperado fuera del agente de atención a clientes al confirmar la configuración." }, 502);
      }

      const confirmedSelection = extractAgentSelectionFromConfig(afterConfigRpc.payload, customerAgentId);
      if (
        confirmedSelection.inheritedFromDefaults
        || confirmedSelection.primary !== data.primary
        || !sameStringArray(confirmedSelection.fallbacks, data.fallbacks)
      ) {
        return json({ error: "OpenClaw no confirmó la selección guardada para el agente de atención a clientes." }, 502);
      }

      await auditIfNeeded();
      return json({
        ok: true,
        operation,
        result: {
          status: "saved",
          confirmed: true,
          primary: confirmedSelection.primary,
          fallbacks: confirmedSelection.fallbacks,
          selection: confirmedSelection,
        },
      });
    }

    // 2. Private authenticated bridge route for setup/wizard/auth/probe operations (and fallback when admin-http-rpc is unset).
    if (!sendCreds.ok) {
      return json({ error: "Falta preparar el acceso privado de Salvacel al puente de OpenClaw." }, 503);
    }
    if (!gatewayAdminToken) {
      return json({ error: "Falta el acceso administrativo privado al Gateway de OpenClaw." }, 503);
    }
    if (!bridgeUrl) {
      return json({ error: "La dirección privada de OpenClaw no tiene la ruta esperada." }, 503);
    }

    const bridge = await callBridgeModelAdmin({
      bridgeUrl,
      adminToken: gatewayAdminToken,
      sendToken: sendCreds.sendToken,
      body: data,
      timeoutMs,
      fetchImpl,
      secretsToRedact,
    });
    if (!bridge.ok) {
      if (operation === "openclaw.setup.activate.start" && suppliedApiKey) {
        return json({
          error: "OpenClaw no pudo completar la activación con esa credencial. Revisa el método elegido y vuelve a intentarlo.",
        }, bridge.status);
      }
      if (operation === "models.authSetApiKey") {
        return json({
          error: bridge.error || "OpenClaw no pudo guardar la clave de API para ese proveedor.",
        }, bridge.status);
      }
      return json({ error: bridge.error }, bridge.status);
    }

    let sanitizedResult: unknown = bridge.result;
    if (operation === "openclaw.setup.detect") {
      sanitizedResult = sanitizeSetupDetectResult(bridge.result);
    } else if (operation === "models.authStatus") {
      sanitizedResult = sanitizeAuthStatusResult(bridge.result);
    } else if (operation === "models.list") {
      sanitizedResult = sanitizeModelsListResult(bridge.result);
    } else if (operation === "models.getSelection") {
      const sel = isRecord(bridge.result) ? bridge.result : {};
      sanitizedResult = {
        agentId: typeof sel.agentId === "string" ? sel.agentId.slice(0, 80) : customerAgentId,
        primary: typeof sel.primary === "string" ? sel.primary.slice(0, 240) : null,
        fallbacks: Array.isArray(sel.fallbacks) ? sel.fallbacks.filter((item): item is string => typeof item === "string").slice(0, 5) : [],
        inheritedFromDefaults: sel.inheritedFromDefaults === true,
        agentConfigured: sel.agentConfigured === true,
        configHash: typeof sel.configHash === "string" ? sel.configHash : null,
      } satisfies OpenClawAgentSelectionResult;
    } else if (operation === "models.setSelection") {
      // Confirm via bridge models.getSelection when admin-http-rpc is not configured.
      const verifyBridge = await callBridgeModelAdmin({
        bridgeUrl,
        adminToken: gatewayAdminToken,
        sendToken: sendCreds.sendToken,
        body: { operation: "models.getSelection" },
        timeoutMs,
        fetchImpl,
        secretsToRedact,
      });
      if (!verifyBridge.ok || !isRecord(verifyBridge.result)) {
        return json({ error: "No se pudo confirmar la selección guardada en OpenClaw." }, 502);
      }
      const confirmedPrimary = typeof verifyBridge.result.primary === "string" ? verifyBridge.result.primary : null;
      const confirmedFallbacks = Array.isArray(verifyBridge.result.fallbacks)
        ? verifyBridge.result.fallbacks.filter((item): item is string => typeof item === "string").slice(0, 5)
        : [];
      if (confirmedPrimary !== data.primary || !sameStringArray(confirmedFallbacks, data.fallbacks)) {
        return json({ error: "OpenClaw no confirmó la selección guardada para el agente de atención a clientes." }, 502);
      }
      sanitizedResult = {
        status: "saved",
        confirmed: true,
        primary: confirmedPrimary,
        fallbacks: confirmedFallbacks,
        selection: {
          agentId: customerAgentId,
          primary: confirmedPrimary,
          fallbacks: confirmedFallbacks,
          inheritedFromDefaults: verifyBridge.result.inheritedFromDefaults === true,
          agentConfigured: verifyBridge.result.agentConfigured === true,
          configHash: typeof verifyBridge.result.configHash === "string" ? verifyBridge.result.configHash : null,
        } satisfies OpenClawAgentSelectionResult,
      };
    } else if (operation === "models.probe") {
      sanitizedResult = sanitizeProbeResult(bridge.result, data.provider);
    } else if (operation === "models.authSetApiKey") {
      const obj = isRecord(bridge.result) ? bridge.result : {};
      sanitizedResult = {
        provider: typeof obj.provider === "string" ? obj.provider.slice(0, 80) : data.provider,
        ...(typeof obj.profileId === "string" ? { profileId: obj.profileId.slice(0, 160) } : {}),
        ...(typeof obj.warning === "string" ? { warning: redactSecrets(obj.warning, secretsToRedact) } : {}),
      };
    } else if (operation === "models.authLogout") {
      const obj = isRecord(bridge.result) ? bridge.result : {};
      sanitizedResult = {
        provider: typeof obj.provider === "string" ? obj.provider.slice(0, 80) : data.provider,
        removedProfiles: Array.isArray(obj.removedProfiles)
          ? obj.removedProfiles.filter((item): item is string => typeof item === "string").slice(0, 30)
          : [],
        ...(typeof obj.warning === "string" ? { warning: redactSecrets(obj.warning, secretsToRedact) } : {}),
      };
    } else if (operation === "openclaw.setup.verify") {
      const obj = isRecord(bridge.result) ? bridge.result : {};
      sanitizedResult = {
        ok: obj.ok === true,
        ...(typeof obj.modelRef === "string" ? { modelRef: obj.modelRef.slice(0, 240) } : {}),
        ...(typeof obj.latencyMs === "number" && Number.isFinite(obj.latencyMs) ? { latencyMs: obj.latencyMs } : {}),
        ...(typeof obj.status === "string" ? { status: obj.status.slice(0, 80) } : {}),
        ...(typeof obj.error === "string" ? { error: redactSecrets(obj.error, secretsToRedact) } : {}),
      };
    } else if (operation === "models.ensureAgent") {
      const obj = isRecord(bridge.result) ? bridge.result : {};
      sanitizedResult = {
        created: obj.created === true,
        agentId: typeof obj.agentId === "string" ? obj.agentId.slice(0, 80) : customerAgentId,
      };
    } else {
      sanitizedResult = sanitizeWizardResult(bridge.result);
    }

    await auditIfNeeded();
    return json({ ok: true, operation, result: sanitizedResult });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return json(
      { error: timedOut ? "OpenClaw tardó demasiado. Reintenta la operación." : "No se pudo conectar con OpenClaw." },
      timedOut ? 504 : 503,
    );
  }
}
