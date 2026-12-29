import { z } from "zod";

export const OPENCLAW_MODEL_REF_REGEX = /^[a-z0-9._-]+\/[a-z0-9._:/@+-]{1,180}$/i;
export const OPENCLAW_SESSION_ID_REGEX = /^[a-z0-9-]{16,80}$/i;
export const OPENCLAW_PROVIDER_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

export function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function toCanonicalModelRef(provider: string, id: string, selectionRef?: string): string {
  const explicit = typeof selectionRef === "string" ? selectionRef.trim() : "";
  if (explicit && OPENCLAW_MODEL_REF_REGEX.test(explicit)) return explicit;
  const cleanProvider = provider.trim();
  const cleanId = id.trim();
  if (!cleanProvider) return cleanId;
  if (cleanId.startsWith(`${cleanProvider}/`)) return cleanId;
  return `${cleanProvider}/${cleanId}`;
}

export const openClawModelAdminRequestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("models.ensureAgent") }).strict(),
  z.object({ operation: z.literal("openclaw.setup.detect") }).strict(),
  z.object({
    operation: z.literal("models.list"),
    refresh: z.boolean().optional(),
  }).strict(),
  z.object({
    operation: z.literal("models.authStatus"),
    refresh: z.boolean().optional(),
  }).strict(),
  z.object({ operation: z.literal("models.getSelection") }).strict(),
  z.object({
    operation: z.literal("models.setSelection"),
    primary: z.string().trim().regex(OPENCLAW_MODEL_REF_REGEX),
    fallbacks: z.array(z.string().trim().regex(OPENCLAW_MODEL_REF_REGEX)).max(5),
  }).strict(),
  z.object({
    operation: z.literal("models.authSetApiKey"),
    provider: z.string().trim().regex(OPENCLAW_PROVIDER_ID_REGEX),
    apiKey: z.string().min(1).max(4096),
  }).strict(),
  z.object({
    operation: z.literal("models.authLogout"),
    provider: z.string().trim().regex(OPENCLAW_PROVIDER_ID_REGEX),
    credentialType: z.literal("api_key").optional(),
    profileIds: z.array(z.string().trim().min(1).max(160)).min(1).max(20).optional(),
  }).strict(),
  z.object({
    operation: z.literal("models.probe"),
    provider: z.string().trim().regex(OPENCLAW_PROVIDER_ID_REGEX),
  }).strict(),
  z.object({ operation: z.literal("openclaw.setup.verify") }).strict(),
  z.object({
    operation: z.literal("openclaw.setup.auth.start"),
    authChoice: z.string().trim().min(1).max(160),
    sessionId: z.string().regex(OPENCLAW_SESSION_ID_REGEX),
  }).strict(),
  z.object({
    operation: z.literal("openclaw.setup.prepare.start"),
    authChoice: z.string().trim().min(1).max(160),
    sessionId: z.string().regex(OPENCLAW_SESSION_ID_REGEX),
  }).strict(),
  z.object({
    operation: z.literal("openclaw.setup.activate.start"),
    kind: z.string().trim().regex(/^[a-z0-9._:%-]{1,160}$/i),
    authChoice: z.string().trim().min(1).max(160).optional(),
    apiKey: z.string().min(1).max(4096).optional(),
    modelRef: z.string().trim().min(1).max(240).optional(),
    sessionId: z.string().regex(OPENCLAW_SESSION_ID_REGEX),
  }).strict(),
  z.object({
    operation: z.literal("wizard.next"),
    sessionId: z.string().regex(OPENCLAW_SESSION_ID_REGEX),
    answer: z.object({
      stepId: z.string().trim().min(1).max(160),
      value: z.unknown().optional(),
    }).strict().optional(),
  }).strict(),
  z.object({
    operation: z.literal("wizard.status"),
    sessionId: z.string().regex(OPENCLAW_SESSION_ID_REGEX),
  }).strict(),
  z.object({
    operation: z.literal("wizard.cancel"),
    sessionId: z.string().regex(OPENCLAW_SESSION_ID_REGEX),
    closeInput: z.boolean().optional(),
  }).strict(),
]);

export type OpenClawModelAdminRequest = z.infer<typeof openClawModelAdminRequestSchema>;

export interface OpenClawSetupCandidate {
  kind: string;
  modelRef: string;
  label: string;
  detail: string;
  recommended: boolean;
  brandId?: string;
  modelTarget?: "utility";
  credentials?: boolean;
  website?: string;
}

export interface OpenClawUnavailableCandidate {
  id: string;
  brandId?: string;
  label: string;
  detail: string;
  reason: string;
  authOptionId?: string;
  manualProviderId?: string;
  website?: string;
}

export interface OpenClawManualProvider {
  id: string;
  label: string;
  brandId?: string;
  hint?: string;
  groupLabel?: string;
  modelTarget?: "utility";
  website?: string;
}

export interface OpenClawAuthOption {
  id: string;
  kind: "oauth" | "device-code" | "install" | "custom" | string;
  label: string;
  brandId?: string;
  hint?: string;
  groupLabel?: string;
  featured: boolean;
  modelTarget?: "utility";
  website?: string;
}

export interface OpenClawPrepareOption {
  id: string;
  label: string;
  brandId?: string;
  hint?: string;
  actionLabel?: string;
  modelTarget?: "utility";
  website?: string;
}

export interface OpenClawRecommendedInstall {
  id: string;
  label: string;
  brandId?: string;
  hint: string;
  website?: string;
}

export interface OpenClawSetupDetectResult {
  candidates: OpenClawSetupCandidate[];
  unavailableCandidates: OpenClawUnavailableCandidate[];
  manualProviders: OpenClawManualProvider[];
  authOptions: OpenClawAuthOption[];
  prepareOptions: OpenClawPrepareOption[];
  recommendedInstalls: OpenClawRecommendedInstall[];
  setupComplete: boolean;
  configuredModel?: string;
  setupModel?: string;
  utilityModel?: string;
}

export interface OpenClawProviderLoginOption {
  id: string;
  brandId: string;
  label: string;
  hint?: string;
  groupLabel?: string;
  kind: "oauth" | "device-code" | "secret" | string;
  featured: boolean;
  docsUrl?: string;
  website?: string;
}

export interface OpenClawProviderCapability {
  provider: string;
  apiKeySupported: boolean;
  quickApiKeySetup: boolean;
  loginOptions?: OpenClawProviderLoginOption[];
}

export interface OpenClawAuthProfileInfo {
  profileId?: string;
  mode?: string;
  status?: string;
  reasonCode?: string;
  source?: string;
  displayName?: string;
  email?: string;
  expiresAt?: string;
  expiryLabel?: string;
  externallyManaged?: boolean;
  logoutSupported?: boolean;
}

export interface OpenClawAuthProviderStatus {
  provider: string;
  authProvider?: string;
  displayName?: string;
  status?: string;
  apiKey?: { source: "config" | "env" | string; envVar?: string };
  profiles: OpenClawAuthProfileInfo[];
}

export interface OpenClawAuthStatusResult {
  providers: OpenClawAuthProviderStatus[];
  providerCapabilities: OpenClawProviderCapability[];
  unavailable?: { code: string; message: string };
}

export interface OpenClawCatalogModel {
  id: string;
  modelRef: string;
  provider: string;
  name: string;
  available?: boolean;
  unavailableReason?: string;
  contextWindow?: number;
  input?: string[];
  reasoning?: boolean;
}

export interface OpenClawProviderCatalogOutcome {
  provider: string;
  profileId?: string;
  status: string;
}

export interface OpenClawModelsListResult {
  models: OpenClawCatalogModel[];
  providerOutcomes: OpenClawProviderCatalogOutcome[];
  pendingProviders: string[];
}

export interface OpenClawAgentSelectionResult {
  agentId: string;
  primary: string | null;
  fallbacks: string[];
  inheritedFromDefaults: boolean;
  agentConfigured: boolean;
  configHash: string | null;
}

export interface OpenClawWizardDeviceCode {
  code: string;
  expiresInMinutes?: number;
  message?: string;
}

export interface OpenClawWizardChoice {
  value: string;
  label: string;
  hint?: string;
}

export interface OpenClawWizardStep {
  id?: string;
  type?: string;
  title?: string;
  message?: string;
  externalUrl?: string;
  deviceCode?: OpenClawWizardDeviceCode;
  placeholder?: string;
  sensitive?: boolean;
  executor?: string;
  initialValue?: unknown;
  choices?: OpenClawWizardChoice[];
}

export interface OpenClawWizardResult {
  status?: string;
  done?: boolean;
  sessionId?: string;
  openUrl?: string;
  message?: string;
  error?: string;
  modelRef?: string;
  preparedModelRef?: string;
  latencyMs?: number;
  lines?: string[];
  modelActivation?: {
    modelRef: string;
    modelTarget?: string;
    gatewayRestartRequired?: boolean;
  };
  activationRejection?: {
    disposition?: string;
    status?: string;
  };
  step?: OpenClawWizardStep;
}

export interface OpenClawProbeResult {
  provider: string;
  status: string;
  latencyMs?: number;
  error?: string;
  results: Array<{
    profileId?: string;
    label: string;
    status: string;
    latencyMs?: number;
    error?: string;
  }>;
}

export type OpenClawMethodKind =
  | "oauth"
  | "device-code"
  | "api-key"
  | "saved-candidate"
  | "prepare"
  | "external-cli"
  | "install-or-setup"
  | "custom";

export interface OpenClawProviderMethodView {
  key: string;
  id: string;
  label: string;
  hint?: string;
  kind: OpenClawMethodKind;
  rawKind: string;
  featured: boolean;
  available: boolean;
  unavailableReason?: string;
  action:
    | { type: "auth_wizard"; authChoice: string; authKind: string }
    | { type: "manual_api_key"; authChoice: string; providerId?: string }
    | { type: "direct_api_key"; providerId: string }
    | { type: "activate_candidate"; kind: string; modelRef: string }
    | { type: "prepare_wizard"; authChoice: string }
    | { type: "unavailable" };
}

export interface OpenClawProviderGroupView {
  id: string;
  label: string;
  featured: boolean;
  hasSavedAccess: boolean;
  apiKeySupported: boolean;
  statusSummary: string | null;
  authStatus: OpenClawAuthProviderStatus | null;
  methods: OpenClawProviderMethodView[];
  unavailableMethods: OpenClawUnavailableCandidate[];
  modelCount: number;
  availableModelCount: number;
  catalogOutcome: string | null;
}

function normalizeProviderKey(raw: string | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-") || "other";
}

function resolveDynamicProviderKey(
  knownProviderIds: ReadonlySet<string>,
  brandId: string | undefined,
  optionId: string | undefined,
  groupLabel: string | undefined,
): string {
  if (brandId) return normalizeProviderKey(brandId);
  const groupKey = groupLabel ? normalizeProviderKey(groupLabel) : "";
  if (groupKey && knownProviderIds.has(groupKey)) return groupKey;
  const optKey = optionId ? normalizeProviderKey(optionId) : "";
  if (optKey && knownProviderIds.has(optKey)) return optKey;
  if (optKey) {
    let bestMatch = "";
    for (const candidate of knownProviderIds) {
      if ((optKey === candidate || optKey.startsWith(`${candidate}-`) || optKey.startsWith(`${candidate}_`)) && candidate.length > bestMatch.length) {
        bestMatch = candidate;
      }
    }
    if (bestMatch) return bestMatch;
  }
  return groupKey || optKey || "other";
}

function classifySetupAuthOption(option: OpenClawAuthOption): OpenClawMethodKind {
  if (option.kind === "oauth") return "oauth";
  if (option.kind === "device-code") return "device-code";
  if (option.kind === "custom") return "custom";
  const text = `${option.id} ${option.label} ${option.hint ?? ""}`.toLowerCase();
  if (text.includes("device-code") || text.includes("device code") || text.includes("device login")) {
    return "device-code";
  }
  if (text.includes("oauth") || text.includes("browser") || text.includes("sign in with")) {
    return "oauth";
  }
  if (text.includes("api-key") || text.includes("api key") || text.includes("apikey") || text.includes("setup-token") || text.includes("token")) {
    return "api-key";
  }
  if (text.includes("cli") || text.includes("az login") || text.includes("entra")) {
    return "external-cli";
  }
  return "install-or-setup";
}

/**
 * Builds a dynamic provider list strictly from Gateway responses (`openclaw.setup.detect`,
 * `models.authStatus`, and `models.list`) without hardcoding any providers.
 */
export function buildOpenClawProviderGroups(input: {
  detect: OpenClawSetupDetectResult | null;
  authStatus: OpenClawAuthStatusResult | null;
  modelsList: OpenClawModelsListResult | null;
}): OpenClawProviderGroupView[] {
  const groups = new Map<string, OpenClawProviderGroupView>();

  const ensureGroup = (rawId: string, preferredLabel?: string): OpenClawProviderGroupView => {
    const id = normalizeProviderKey(rawId);
    const existing = groups.get(id);
    if (existing) {
      if (preferredLabel && existing.label === existing.id) {
        existing.label = preferredLabel;
      }
      return existing;
    }
    const created: OpenClawProviderGroupView = {
      id,
      label: preferredLabel?.trim() || id,
      featured: false,
      hasSavedAccess: false,
      apiKeySupported: false,
      statusSummary: null,
      authStatus: null,
      methods: [],
      unavailableMethods: [],
      modelCount: 0,
      availableModelCount: 0,
      catalogOutcome: null,
    };
    groups.set(id, created);
    return created;
  };

  for (const cap of input.authStatus?.providerCapabilities ?? []) {
    const group = ensureGroup(cap.provider, cap.provider);
    if (cap.apiKeySupported) group.apiKeySupported = true;
    if (cap.quickApiKeySetup) {
      group.methods.push({
        key: `direct-key:${cap.provider}`,
        id: cap.provider,
        label: "Clave de API (almacén directo de OpenClaw)",
        hint: "Guarda una clave de API en OpenClaw para este agente sin modificar la selección global.",
        kind: "api-key",
        rawKind: "api-key",
        featured: true,
        available: true,
        action: { type: "direct_api_key", providerId: cap.provider },
      });
    }
  }

  for (const prov of input.authStatus?.providers ?? []) {
    const group = ensureGroup(prov.provider, prov.displayName || prov.provider);
    group.authStatus = prov;
    if (prov.displayName) group.label = prov.displayName;
    const hasProfiles = prov.profiles.length > 0;
    const hasKey = Boolean(prov.apiKey);
    group.hasSavedAccess = group.hasSavedAccess || hasProfiles || hasKey;
    group.statusSummary = prov.status ?? (hasKey ? "static" : hasProfiles ? "ok" : null);
  }

  const knownProviderIds = new Set<string>();
  for (const cap of input.authStatus?.providerCapabilities ?? []) {
    knownProviderIds.add(normalizeProviderKey(cap.provider));
  }
  for (const prov of input.authStatus?.providers ?? []) {
    knownProviderIds.add(normalizeProviderKey(prov.provider));
  }
  for (const model of input.modelsList?.models ?? []) {
    knownProviderIds.add(normalizeProviderKey(model.provider));
  }

  const manualIds = new Set<string>();
  for (const manual of input.detect?.manualProviders ?? []) {
    const providerKey = resolveDynamicProviderKey(knownProviderIds, manual.brandId, manual.id, manual.groupLabel);
    const group = ensureGroup(providerKey, manual.groupLabel || manual.label);
    group.apiKeySupported = true;
    manualIds.add(manual.id);
    group.methods.push({
      key: `manual:${manual.id}`,
      id: manual.id,
      label: manual.label,
      hint: manual.hint,
      kind: "api-key",
      rawKind: "manual-secret",
      featured: true,
      available: true,
      action: { type: "manual_api_key", authChoice: manual.id, providerId: manual.brandId },
    });
  }

  for (const candidate of input.detect?.candidates ?? []) {
    const providerFromRef = candidate.modelRef.includes("/") ? candidate.modelRef.split("/", 1)[0] : "";
    const providerKey = resolveDynamicProviderKey(knownProviderIds, candidate.brandId || providerFromRef, candidate.kind, candidate.label);
    const group = ensureGroup(providerKey, candidate.label);
    if (candidate.recommended) group.featured = true;
    group.methods.push({
      key: `candidate:${candidate.kind}:${candidate.modelRef}`,
      id: `${candidate.kind}:${candidate.modelRef}`,
      label: `${candidate.label} (${candidate.modelRef})`,
      hint: candidate.detail,
      kind: "saved-candidate",
      rawKind: candidate.kind,
      featured: candidate.recommended,
      available: true,
      action: { type: "activate_candidate", kind: candidate.kind, modelRef: candidate.modelRef },
    });
  }

  for (const option of input.detect?.authOptions ?? []) {
    if (manualIds.has(option.id)) continue;
    const providerKey = resolveDynamicProviderKey(knownProviderIds, option.brandId, option.id, option.groupLabel);
    const group = ensureGroup(providerKey, option.groupLabel || option.label);
    if (option.featured) group.featured = true;
    const classified = classifySetupAuthOption(option);
    group.methods.push({
      key: `auth:${option.id}`,
      id: option.id,
      label: option.label,
      hint: option.hint,
      kind: classified,
      rawKind: option.kind,
      featured: option.featured,
      available: true,
      action: { type: "auth_wizard", authChoice: option.id, authKind: option.kind },
    });
  }

  for (const prep of input.detect?.prepareOptions ?? []) {
    const providerKey = resolveDynamicProviderKey(knownProviderIds, prep.brandId, prep.id, prep.label);
    const group = ensureGroup(providerKey, prep.label);
    group.methods.push({
      key: `prepare:${prep.id}`,
      id: prep.id,
      label: prep.actionLabel ? `${prep.label} — ${prep.actionLabel}` : prep.label,
      hint: prep.hint,
      kind: "prepare",
      rawKind: "prepare",
      featured: false,
      available: true,
      action: { type: "prepare_wizard", authChoice: prep.id },
    });
  }

  for (const unavail of input.detect?.unavailableCandidates ?? []) {
    const providerKey = resolveDynamicProviderKey(knownProviderIds, unavail.brandId, unavail.id, unavail.label);
    const group = ensureGroup(providerKey, unavail.label);
    group.unavailableMethods.push(unavail);
  }

  for (const model of input.modelsList?.models ?? []) {
    const group = ensureGroup(model.provider, model.provider);
    group.modelCount += 1;
    if (model.available !== false) group.availableModelCount += 1;
  }

  for (const outcome of input.modelsList?.providerOutcomes ?? []) {
    const group = ensureGroup(outcome.provider, outcome.provider);
    if (!group.catalogOutcome || outcome.status === "auth-rejected" || outcome.status === "unavailable") {
      group.catalogOutcome = outcome.status;
    }
  }

  return [...groups.values()].sort((a, b) =>
    Number(b.hasSavedAccess) - Number(a.hasSavedAccess)
    || Number(b.featured) - Number(a.featured)
    || a.label.localeCompare(b.label, "es"),
  );
}
