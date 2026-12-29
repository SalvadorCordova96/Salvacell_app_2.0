import type {
  AgentInstructionVersion,
  ChannelStatus,
  LearnedRule,
  MessagingConfigSnapshot,
  OperatorMessagingPrefs,
  QrLinkSession,
} from "@/shared/customer-messaging/contracts";
import type {
  OpenClawAgentSelectionResult,
  OpenClawAuthProviderStatus,
  OpenClawAuthStatusResult,
  OpenClawCatalogModel,
  OpenClawModelAdminRequest,
  OpenClawModelsListResult,
  OpenClawProbeResult,
  OpenClawSetupDetectResult,
  OpenClawWizardResult,
} from "@/shared/customer-messaging/openclaw-models";

export type RulePermissions = { canTeach: boolean; canConfigure: boolean };
export type RuleList = { rules: LearnedRule[]; permissions: RulePermissions };

export type OpenClawModelInfo = OpenClawCatalogModel;
export type OpenClawModelAuthProvider = OpenClawAuthProviderStatus;
export type OpenClawModelAdminResponse<T = Record<string, unknown>> = { ok: true; operation: string; result: T };

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(payload?.error || `La solicitud falló (${response.status}).`);
  if (!payload) throw new Error("El servidor devolvió una respuesta vacía.");
  return payload;
}

export const customerMessagingSettingsApi = {
  modelAdmin: <T = Record<string, unknown>>(body: OpenClawModelAdminRequest) =>
    requestJson<OpenClawModelAdminResponse<T>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  ensureOpenClawAgent: () =>
    requestJson<OpenClawModelAdminResponse<{ created: boolean; agentId: string }>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.ensureAgent" }),
    }),
  detectOpenClawSetup: () =>
    requestJson<OpenClawModelAdminResponse<OpenClawSetupDetectResult>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "openclaw.setup.detect" }),
    }),
  listOpenClawModels: (refresh = false) =>
    requestJson<OpenClawModelAdminResponse<OpenClawModelsListResult>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.list", ...(refresh ? { refresh: true } : {}) }),
    }),
  getOpenClawAuthStatus: (refresh = false) =>
    requestJson<OpenClawModelAdminResponse<OpenClawAuthStatusResult>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.authStatus", ...(refresh ? { refresh: true } : {}) }),
    }),
  getOpenClawSelection: () =>
    requestJson<OpenClawModelAdminResponse<OpenClawAgentSelectionResult>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.getSelection" }),
    }),
  setOpenClawSelection: (primary: string, fallbacks: string[]) =>
    requestJson<OpenClawModelAdminResponse<{
      status: "saved";
      confirmed: true;
      primary: string;
      fallbacks: string[];
      selection: OpenClawAgentSelectionResult;
    }>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.setSelection", primary, fallbacks }),
    }),
  setOpenClawApiKey: (provider: string, apiKey: string) =>
    requestJson<OpenClawModelAdminResponse<{ provider: string; profileId?: string; warning?: string }>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.authSetApiKey", provider, apiKey }),
    }),
  logoutOpenClawAuth: (input: { provider: string; credentialType?: "api_key"; profileIds?: string[] }) =>
    requestJson<OpenClawModelAdminResponse<{ provider: string; removedProfiles: string[]; warning?: string }>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.authLogout", ...input }),
    }),
  probeOpenClawProvider: (provider: string) =>
    requestJson<OpenClawModelAdminResponse<OpenClawProbeResult>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "models.probe", provider }),
    }),
  verifyOpenClawSetup: () =>
    requestJson<OpenClawModelAdminResponse<{ ok: boolean; modelRef?: string; latencyMs?: number; status?: string; error?: string }>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify({ operation: "openclaw.setup.verify" }),
    }),
  wizardOperation: (body: Extract<
    OpenClawModelAdminRequest,
    { operation: "openclaw.setup.auth.start" | "openclaw.setup.prepare.start" | "openclaw.setup.activate.start" | "wizard.next" | "wizard.status" | "wizard.cancel" }
  >) =>
    requestJson<OpenClawModelAdminResponse<OpenClawWizardResult>>("/api/customer-messaging/models", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  snapshot: () => requestJson<MessagingConfigSnapshot>("/api/customer-messaging/configuration"),
  rules: () => requestJson<RuleList>("/api/customer-messaging/rules"),
  saveDraft: (draft: Partial<AgentInstructionVersion> & { changeReason?: string }) =>
    requestJson<{ ok: true; draftVersion: AgentInstructionVersion }>("/api/customer-messaging/configuration", {
      method: "PATCH", body: JSON.stringify({ draft }),
    }),
  test: (input: { versionNumber?: number | null; sampleCustomerMessage: string; sampleOrderStatus: "none" | "single_ready" | "multiple_orders" | "ambiguous_customer"; modelProfileId?: string | null }) =>
    requestJson<{ ok: true; testedVersionNumber: number; sendPerformed: false; result: { draftReply: string; explanation: string; doubts: string[]; latencyMs: number; simulated: boolean; safetyChecksPassed: boolean } }>("/api/customer-messaging/configuration/test", {
      method: "POST", body: JSON.stringify(input),
    }),
  publish: (input: { versionNumber?: number; expectedUpdatedAt?: string | null; changeReason?: string }) =>
    requestJson<{ ok: true; activeVersion: AgentInstructionVersion; runtimeSync: MessagingConfigSnapshot["runtimeSync"] }>("/api/customer-messaging/configuration/publish", {
      method: "POST", body: JSON.stringify(input),
    }),
  rollback: (input: { targetVersionNumber: number; reason: string }) =>
    requestJson<{ ok: true; activeVersion: AgentInstructionVersion; runtimeSync: MessagingConfigSnapshot["runtimeSync"] }>("/api/customer-messaging/configuration/rollback", {
      method: "POST", body: JSON.stringify(input),
    }),
  updatePrefs: (panelPrefs: { panelOpen?: boolean; panelWidth?: number; muted?: boolean; defaultFilter?: "all" | "open" | "pending_reply" | "resolved" }) =>
    requestJson<{ ok: true; operatorPrefs: OperatorMessagingPrefs }>("/api/customer-messaging/configuration", {
      method: "PATCH", body: JSON.stringify({ panelPrefs }),
    }),
  createRule: (input: { mode: "single_case_correction" | "permanent_rule"; scope: "global" | "repair_type" | "brand" | "customer_faq"; scopeValue: string; instructionText: string; reason: string }) =>
    requestJson<{ ok: true; mode: "single_case_correction" | "permanent_rule"; persistedPermanentRule: boolean; guidanceForRegeneration?: string; note: string; rule?: LearnedRule }>("/api/customer-messaging/rules", {
      method: "POST", body: JSON.stringify(input),
    }),
  updateRule: (id: number, input: { action: "activate"; expectedVersion: number; confirmedSynthesizedRule: true } | { action: "disable"; expectedVersion: number; reason: string } | { action: "edit"; expectedVersion: number; instructionText: string; reason: string }) =>
    requestJson<{ ok: true; rule: LearnedRule; runtimePublication: { message: string; pendingRepublish: boolean } }>(`/api/customer-messaging/rules/${id}`, {
      method: "PATCH", body: JSON.stringify(input),
    }),
  channelStatus: () => requestJson<ChannelStatus>("/api/customer-messaging/channel/status"),
  startQr: (force = false) => requestJson<QrLinkSession>("/api/customer-messaging/channel/link", {
    method: "POST", body: JSON.stringify({ force }),
  }),
  qrSession: (id: string, accountId: string) => requestJson<QrLinkSession>(`/api/customer-messaging/channel/link/${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}`),
  cancelQr: (id: string, accountId: string) => requestJson<QrLinkSession>(`/api/customer-messaging/channel/link/${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}`, { method: "DELETE" }),
};
