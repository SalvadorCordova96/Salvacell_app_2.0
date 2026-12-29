import type { PoolClient } from "pg";
import { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import { hasAnyPermission, MESSAGING_PERMISSIONS } from "@/shared/access";
import {
  agentInstructionVersionSchema,
  channelStatusSchema,
  CUSTOMER_MESSAGING_CONTRACT_VERSION,
  instructionTestResultSchema,
  learnedRuleSchema,
  messagingConfigSnapshotSchema,
  modelProfileSchema,
  operatorMessagingPrefsSchema,
  type AgentInstructionVersion,
  type ChannelPort,
  type ChannelStatus,
  type InstructionTestResult,
  type LearnedRule,
  type MessagingConfigSnapshot,
  type ModelProfile,
  type OperatorMessagingPrefs,
  type ReplyRuntimePort,
} from "@/shared/customer-messaging/contracts";
import {
  createUnconfiguredChannelPort,
  createUnconfiguredReplyRuntimePort,
  getRegisteredChannelPort,
  getRegisteredReplyRuntimePort,
  type ActiveMessagingConfigPort,
} from "@/shared/customer-messaging/ports";
import {
  buildSingleCaseGuidance,
  compileInstructionBundle,
  DEFAULT_DRAFT_TEMPLATE,
  DEFAULT_SELECTABLE_MODEL_PROFILES,
  synthesizeLearnedRule,
} from "./compiler";
import { collectCredentialDiagnostics } from "./credentials";
import { CustomerMessagingConfigError } from "./errors";
import {
  createLearnedRuleInputSchema,
  listRulesQuerySchema,
  publishConfigurationInputSchema,
  rollbackConfigurationInputSchema,
  saveDraftConfigurationInputSchema,
  testConfigurationInputSchema,
  updateLearnedRuleInputSchema,
  updateOperatorPrefsInputSchema,
  type CreateLearnedRuleInput,
  type ListRulesQuery,
  type PublishConfigurationInput,
  type RollbackConfigurationInput,
  type SaveDraftConfigurationInput,
  type TestConfigurationInput,
  type UpdateLearnedRuleInput,
  type UpdateOperatorPrefsInput,
} from "./schemas";

type Row = Record<string, unknown>;

export interface ConfigPreparedStatement {
  bind(...values: unknown[]): ConfigPreparedStatement;
  all(client?: PoolClient): Promise<{ results: Row[]; success: true; meta: { changes: number } }>;
  first(client?: PoolClient): Promise<Row | unknown | null>;
  run(client?: PoolClient): Promise<{ results: Row[]; success: true; meta: { changes: number } }>;
}

export interface ConfigDatabase {
  prepare(sql: string): ConfigPreparedStatement;
  transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T>;
}

export interface ConfigServiceDeps {
  db?: ConfigDatabase;
  channelPort?: ChannelPort;
  replyRuntimePort?: ReplyRuntimePort;
  env?: NodeJS.ProcessEnv;
  checkSecretFile?: (filePath: string) => boolean;
  now?: () => string;
  accountId?: string;
}

export interface RuleRuntimePublicationStatus {
  status: "republished" | "pending_republish" | "no_active_version" | "not_required";
  republished: boolean;
  pendingRepublish: boolean;
  versionNumber: number | null;
  manifestHash: string | null;
  error: string | null;
  message: string;
}

export interface TestConfigurationResponse {
  ok: true;
  testedVersionNumber: number;
  testedVersionStatus: AgentInstructionVersion["status"];
  compiledManifestHash: string;
  sendPerformed: false;
  result: InstructionTestResult;
}

export interface PublishConfigurationResponse {
  ok: true;
  activeVersion: AgentInstructionVersion;
  compiledManifestHash: string;
  runtimeSync: MessagingConfigSnapshot["runtimeSync"];
}

export interface RollbackConfigurationResponse {
  ok: true;
  activeVersion: AgentInstructionVersion;
  targetVersionNumber: number;
  previousActiveVersionNumber: number | null;
  compiledManifestHash: string;
  runtimeSync: MessagingConfigSnapshot["runtimeSync"];
}

export type CreateLearnedRuleResponse =
  | {
      ok: true;
      mode: "single_case_correction";
      persistedPermanentRule: false;
      guidanceForRegeneration: string;
      note: string;
    }
  | {
      ok: true;
      mode: "permanent_rule";
      persistedPermanentRule: true;
      requiresExplicitActivation: true;
      rule: LearnedRule;
      note: string;
    };

export interface UpdateLearnedRuleResponse {
  ok: true;
  action: "activate" | "disable" | "edit";
  rule: LearnedRule;
  runtimePublication: RuleRuntimePublicationStatus;
  note: string;
}

export interface ListLearnedRulesResponse {
  rules: LearnedRule[];
  permissions: {
    canTeach: boolean;
    canConfigure: boolean;
  };
}

const DEFAULT_OPERATOR_PREFS: OperatorMessagingPrefs = {
  panelOpen: true,
  panelWidth: 380,
  muted: true,
  defaultFilter: "all",
  updatedAt: null,
};

const VALID_ACCOUNT_ID = /^[a-zA-Z0-9._-]{1,80}$/;

function resolveDb(deps?: ConfigServiceDeps): ConfigDatabase {
  return (deps?.db ?? getDatabase()) as ConfigDatabase;
}

function resolveNow(deps?: ConfigServiceDeps): string {
  return deps?.now ? deps.now() : new Date().toISOString();
}

function resolveChannelPort(deps?: ConfigServiceDeps): ChannelPort {
  return deps?.channelPort ?? getRegisteredChannelPort() ?? createUnconfiguredChannelPort();
}

function resolveReplyRuntimePort(deps?: ConfigServiceDeps): ReplyRuntimePort {
  return deps?.replyRuntimePort ?? getRegisteredReplyRuntimePort() ?? createUnconfiguredReplyRuntimePort();
}

function resolveAccountId(deps?: ConfigServiceDeps): string {
  const raw = deps?.accountId ?? deps?.env?.SALVACEL_CUSTOMER_WHATSAPP_ACCOUNT_ID ?? process.env.SALVACEL_CUSTOMER_WHATSAPP_ACCOUNT_ID ?? "default";
  const trimmed = raw.trim();
  return VALID_ACCOUNT_ID.test(trimmed) ? trimmed : "default";
}

function canReadConfig(actor: WorkshopActor): boolean {
  return hasAnyPermission(actor.permissions, [
    MESSAGING_PERMISSIONS.read,
    MESSAGING_PERMISSIONS.teach,
    MESSAGING_PERMISSIONS.configure,
  ]);
}

function canTeachRules(actor: WorkshopActor): boolean {
  return hasAnyPermission(actor.permissions, [
    MESSAGING_PERMISSIONS.teach,
    MESSAGING_PERMISSIONS.configure,
  ]);
}

function canConfigureMessaging(actor: WorkshopActor): boolean {
  return hasAnyPermission(actor.permissions, [MESSAGING_PERMISSIONS.configure]);
}

function parseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseModelProfiles(raw: unknown): ModelProfile[] {
  const items = parseJsonArray(raw);
  const valid: ModelProfile[] = [];
  for (const item of items) {
    const parsed = modelProfileSchema.safeParse(item);
    if (parsed.success) valid.push(parsed.data);
  }
  return valid;
}

function mapConfigVersionRow(row: Row): AgentInstructionVersion {
  return agentInstructionVersionSchema.parse({
    id: Number(row.id),
    versionNumber: Number(row.version_number),
    status: String(row.status),
    baseInstructions: String(row.base_instructions ?? ""),
    identityTone: String(row.identity_tone ?? ""),
    workshopHours: String(row.workshop_hours ?? ""),
    publicKnowledge: String(row.public_knowledge ?? ""),
    clarificationRules: String(row.clarification_rules ?? ""),
    escalationRules: String(row.escalation_rules ?? ""),
    modelProfileId: row.model_profile_id === null || row.model_profile_id === undefined
      ? null
      : String(row.model_profile_id),
    modelProfiles: parseModelProfiles(row.model_profiles),
    groupingWindowSeconds: Number(row.grouping_window_seconds),
    maxConcurrency: Number(row.max_concurrency),
    aiTimeoutMs: Number(row.ai_timeout_ms),
    proposalsPaused: Number(row.proposals_paused) === 1 || row.proposals_paused === true,
    compiledManifestHash: row.compiled_manifest_hash === null || row.compiled_manifest_hash === undefined
      ? null
      : String(row.compiled_manifest_hash),
    publishedAt: row.published_at === null || row.published_at === undefined ? null : String(row.published_at),
    publishError: row.publish_error === null || row.publish_error === undefined ? null : String(row.publish_error),
    createdByUserId: row.created_by_user_id === null || row.created_by_user_id === undefined
      ? null
      : Number(row.created_by_user_id),
    publishedByUserId: row.published_by_user_id === null || row.published_by_user_id === undefined
      ? null
      : Number(row.published_by_user_id),
    changeReason: String(row.change_reason ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  });
}

function mapLearnedRuleRow(row: Row): LearnedRule {
  return learnedRuleSchema.parse({
    id: Number(row.id),
    scope: String(row.scope),
    scopeValue: String(row.scope_value ?? ""),
    instructionText: String(row.instruction_text),
    reason: String(row.reason),
    synthesizedRule: String(row.synthesized_rule),
    status: String(row.status),
    version: Number(row.version),
    sourceConversationId: row.source_conversation_id === null || row.source_conversation_id === undefined
      ? null
      : Number(row.source_conversation_id),
    createdByUserId: row.created_by_user_id === null || row.created_by_user_id === undefined
      ? null
      : Number(row.created_by_user_id),
    createdByName: row.created_by_name === null || row.created_by_name === undefined
      ? null
      : String(row.created_by_name),
    activatedByUserId: row.activated_by_user_id === null || row.activated_by_user_id === undefined
      ? null
      : Number(row.activated_by_user_id),
    activatedAt: row.activated_at === null || row.activated_at === undefined ? null : String(row.activated_at),
    disabledByUserId: row.disabled_by_user_id === null || row.disabled_by_user_id === undefined
      ? null
      : Number(row.disabled_by_user_id),
    disabledAt: row.disabled_at === null || row.disabled_at === undefined ? null : String(row.disabled_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  });
}

function mapOperatorPrefsRow(row: Row | null): OperatorMessagingPrefs {
  if (!row) return { ...DEFAULT_OPERATOR_PREFS };
  return operatorMessagingPrefsSchema.parse({
    panelOpen: Number(row.panel_open) === 1 || row.panel_open === true,
    panelWidth: Number(row.panel_width),
    muted: Number(row.muted) === 1 || row.muted === true,
    defaultFilter: String(row.default_filter),
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  });
}

async function writeAuditEntry(
  db: ConfigDatabase,
  client: PoolClient | undefined,
  actor: WorkshopActor,
  entity: string,
  entityId: number | null,
  action: string,
  detail: string,
  now: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_log (entity, entity_id, action, detail, created_at, actor_user_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(entity, entityId, action, detail.slice(0, 500), now, actor.id)
    .run(client);
}

async function loadActiveRules(db: ConfigDatabase, client?: PoolClient): Promise<LearnedRule[]> {
  const result = await db
    .prepare(
      `SELECT r.id, r.scope, r.scope_value, r.instruction_text, r.reason, r.synthesized_rule,
              r.status, r.version, r.source_conversation_id, r.created_by_user_id,
              u.display_name AS created_by_name,
              r.activated_by_user_id, r.activated_at, r.disabled_by_user_id, r.disabled_at,
              r.created_at, r.updated_at
       FROM customer_messaging_learned_rules r
       LEFT JOIN users u ON u.id = r.created_by_user_id
       WHERE r.status = 'active'
       ORDER BY r.id ASC`,
    )
    .all(client);
  return result.results.map(mapLearnedRuleRow);
}

async function loadActiveVersion(db: ConfigDatabase, client?: PoolClient): Promise<AgentInstructionVersion | null> {
  const row = (await db
    .prepare(
      `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
              public_knowledge, clarification_rules, escalation_rules, model_profile_id,
              model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
              proposals_paused, compiled_manifest_hash, published_at, publish_error,
              created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
       FROM customer_messaging_config_versions
       WHERE status = 'active'
       LIMIT 1`,
    )
    .first(client)) as Row | null;
  return row ? mapConfigVersionRow(row) : null;
}

async function loadVersionByNumber(
  db: ConfigDatabase,
  versionNumber: number,
  client?: PoolClient,
): Promise<AgentInstructionVersion | null> {
  const row = (await db
    .prepare(
      `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
              public_knowledge, clarification_rules, escalation_rules, model_profile_id,
              model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
              proposals_paused, compiled_manifest_hash, published_at, publish_error,
              created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
       FROM customer_messaging_config_versions
       WHERE version_number = ?`,
    )
    .bind(versionNumber)
    .first(client)) as Row | null;
  return row ? mapConfigVersionRow(row) : null;
}

async function safeGetChannelStatus(deps?: ConfigServiceDeps): Promise<ChannelStatus> {
  const accountId = resolveAccountId(deps);
  const now = resolveNow(deps);
  try {
    const status = await resolveChannelPort(deps).getStatus({ accountId });
    return channelStatusSchema.parse(status);
  } catch {
    return channelStatusSchema.parse({
      accountId,
      channel: "whatsapp",
      state: "degraded",
      connectedPhone: null,
      lastEventAt: null,
      autoReplyBlocked: true,
      autoReplyControlProof: "No se pudo consultar el canal; las respuestas autónomas permanecen bloqueadas.",
      transportMode: "unconfigured",
      pluginInstalled: null,
      missingCredentials: [],
      diagnostics: "No se pudo consultar el estado del canal WhatsApp en este momento.",
      checkedAt: now,
    });
  }
}

async function evaluateRuntimeSync(
  activeVersion: AgentInstructionVersion | null,
  activeRules: readonly LearnedRule[],
  deps?: ConfigServiceDeps,
): Promise<MessagingConfigSnapshot["runtimeSync"]> {
  const checkedAt = resolveNow(deps);
  let verifyResult: { versionNumber: number | null; manifestHash: string | null; error: string | null };
  try {
    verifyResult = await resolveReplyRuntimePort(deps).verifyPublishedVersion();
  } catch (error) {
    console.error("customer-messaging-config:verify-runtime", error instanceof Error ? error.name : "UnknownError");
    verifyResult = {
      versionNumber: null,
      manifestHash: null,
      error: "No se pudo consultar el runtime. Revisa su conexión y configuración privada en el servidor.",
    };
  }

  if (!activeVersion) {
    return {
      runtimeVersionNumber: verifyResult.versionNumber,
      runtimeManifestHash: verifyResult.manifestHash,
      matchesActiveDatabase: false,
      checkedAt,
      error: verifyResult.error ? "No se pudo consultar el runtime. Revisa su conexión y configuración privada en el servidor." : null,
    };
  }

  const expectedBundle = compileInstructionBundle(activeVersion, activeRules, {
    compiledAt: activeVersion.updatedAt,
  });

  const dbMatchesRuntime =
    verifyResult.error === null
    && activeVersion.compiledManifestHash !== null
    && verifyResult.versionNumber === activeVersion.versionNumber
    && verifyResult.manifestHash === activeVersion.compiledManifestHash
    && verifyResult.manifestHash === expectedBundle.manifestHash;

  let syncError = verifyResult.error
    ? "No se pudo consultar el runtime. Revisa su conexión y configuración privada en el servidor."
    : null;
  if (!syncError && !dbMatchesRuntime) {
    if (verifyResult.versionNumber !== activeVersion.versionNumber) {
      syncError = `El runtime reporta v${verifyResult.versionNumber ?? "ninguna"}, pero la base activa tiene v${activeVersion.versionNumber}.`;
    } else if (verifyResult.manifestHash !== expectedBundle.manifestHash) {
      syncError = "Las reglas activas o el paquete compilado cambiaron respecto al workspace del runtime; republica para sincronizar.";
    } else {
      syncError = "La versión publicada en el runtime no coincide con la versión activa en Salvacel.";
    }
  }

  return {
    runtimeVersionNumber: verifyResult.versionNumber,
    runtimeManifestHash: verifyResult.manifestHash,
    matchesActiveDatabase: dbMatchesRuntime,
    checkedAt,
    error: syncError ? syncError.slice(0, 400) : null,
  };
}

function validateModelProfileSelection(
  modelProfileId: string | null,
  modelProfiles: readonly ModelProfile[],
): void {
  const seen = new Set<string>();
  for (const profile of modelProfiles) {
    if (seen.has(profile.id)) {
      throw new CustomerMessagingConfigError(
        "VALIDATION_ERROR",
        `El perfil de modelo duplicado "${profile.id}" no es válido.`,
      );
    }
    seen.add(profile.id);
  }
  if (modelProfileId === null) return;
  const selected = modelProfiles.find((profile) => profile.id === modelProfileId);
  if (!selected) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "El perfil de modelo seleccionado no existe en la lista de perfiles disponibles.",
    );
  }
  if (!selected.enabled) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "El perfil de modelo seleccionado está deshabilitado.",
    );
  }
}

function mapPgErrorToConfigError(error: unknown): CustomerMessagingConfigError | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const pgCode = String((error as { code?: unknown }).code ?? "");
  if (pgCode === "23505") {
    return new CustomerMessagingConfigError(
      "CONFLICT_REVISION",
      "Otro usuario modificó la configuración al mismo tiempo. Recarga antes de reintentar.",
    );
  }
  if (pgCode === "23503") {
    return new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "La referencia relacionada no existe (por ejemplo, la conversación de origen).",
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// ActiveMessagingConfigPort (E -> A / C)
// ---------------------------------------------------------------------------

export async function getActiveConfigForRuntime(
  deps?: ConfigServiceDeps,
): Promise<{ activeVersion: AgentInstructionVersion | null; activeRules: LearnedRule[] }> {
  const db = resolveDb(deps);
  const [activeVersion, activeRules] = await Promise.all([
    loadActiveVersion(db),
    loadActiveRules(db),
  ]);
  return { activeVersion, activeRules };
}

export function createActiveMessagingConfigPort(deps?: ConfigServiceDeps): ActiveMessagingConfigPort {
  return {
    getActiveConfigForRuntime: () => getActiveConfigForRuntime(deps),
  };
}

// ---------------------------------------------------------------------------
// 1. Snapshot & Operator Panel Preferences
// ---------------------------------------------------------------------------

export async function getConfigurationSnapshot(
  actor: WorkshopActor,
  deps?: ConfigServiceDeps,
): Promise<MessagingConfigSnapshot> {
  if (!canReadConfig(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para consultar la configuración de mensajería.",
    );
  }

  const db = resolveDb(deps);
  const hasConfigure = canConfigureMessaging(actor);

  const [versionsRes, activeRules, prefsRow, channelStatus] = await Promise.all([
    db
      .prepare(
        `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
                public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                proposals_paused, compiled_manifest_hash, published_at, publish_error,
                created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
         FROM customer_messaging_config_versions
         ORDER BY version_number DESC
         LIMIT 50`,
      )
      .all(),
    loadActiveRules(db),
    db
      .prepare(
        `SELECT user_id, panel_open, panel_width, muted, default_filter, updated_at
         FROM customer_messaging_operator_prefs
         WHERE user_id = ?`,
      )
      .bind(actor.id)
      .first() as Promise<Row | null>,
    safeGetChannelStatus(deps),
  ]);

  const historyAll = versionsRes.results.map(mapConfigVersionRow);
  const activeVersion = historyAll.find((item) => item.status === "active") ?? null;
  const draftVersion = historyAll.find((item) => item.status === "draft") ?? null;
  const runtimeSync = await evaluateRuntimeSync(activeVersion, activeRules, deps);
  const credentials = hasConfigure
    ? collectCredentialDiagnostics({ env: deps?.env, checkSecretFile: deps?.checkSecretFile })
    : [];

  return messagingConfigSnapshotSchema.parse({
    contractVersion: CUSTOMER_MESSAGING_CONTRACT_VERSION,
    activeVersion,
    draftVersion: hasConfigure ? draftVersion : null,
    history: hasConfigure ? historyAll : [],
    runtimeSync,
    operatorPrefs: mapOperatorPrefsRow(prefsRow),
    channelStatus,
    credentials,
  });
}

export async function updateOperatorPrefs(
  actor: WorkshopActor,
  rawInput: UpdateOperatorPrefsInput,
  deps?: ConfigServiceDeps,
): Promise<OperatorMessagingPrefs> {
  if (!canReadConfig(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para actualizar preferencias del panel de mensajería.",
    );
  }

  const parsed = updateOperatorPrefsInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Las preferencias del panel no son válidas.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  return db.transaction(async (client) => {
    const existingRow = (await db
      .prepare(
        `SELECT user_id, panel_open, panel_width, muted, default_filter, updated_at
         FROM customer_messaging_operator_prefs
         WHERE user_id = ?`,
      )
      .bind(actor.id)
      .first(client)) as Row | null;
    const current = mapOperatorPrefsRow(existingRow);

    const next: OperatorMessagingPrefs = {
      panelOpen: input.panelOpen ?? current.panelOpen,
      panelWidth: input.panelWidth ?? current.panelWidth,
      muted: input.muted ?? current.muted,
      defaultFilter: input.defaultFilter ?? current.defaultFilter,
      updatedAt: now,
    };

    const saved = (await db
      .prepare(
        `INSERT INTO customer_messaging_operator_prefs (user_id, panel_open, panel_width, muted, default_filter, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           panel_open = EXCLUDED.panel_open,
           panel_width = EXCLUDED.panel_width,
           muted = EXCLUDED.muted,
           default_filter = EXCLUDED.default_filter,
           updated_at = EXCLUDED.updated_at
         RETURNING user_id, panel_open, panel_width, muted, default_filter, updated_at`,
      )
      .bind(
        actor.id,
        next.panelOpen ? 1 : 0,
        next.panelWidth,
        next.muted ? 1 : 0,
        next.defaultFilter,
        now,
      )
      .first(client)) as Row | null;

    return mapOperatorPrefsRow(saved);
  });
}

// ---------------------------------------------------------------------------
// 2. Draft Save (with optimistic concurrency), Test (no send), Publish, Rollback
// ---------------------------------------------------------------------------

export async function saveDraftConfiguration(
  actor: WorkshopActor,
  rawInput: SaveDraftConfigurationInput,
  deps?: ConfigServiceDeps,
): Promise<AgentInstructionVersion> {
  if (!canConfigureMessaging(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para editar la configuración del agente de mensajería.",
    );
  }

  const parsed = saveDraftConfigurationInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Los datos del borrador de configuración no son válidos.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  try {
    return await db.transaction(async (client) => {
      const existingDraftRow = (await db
        .prepare(
          `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
                  public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                  model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                  proposals_paused, compiled_manifest_hash, published_at, publish_error,
                  created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
           FROM customer_messaging_config_versions
           WHERE status = 'draft'
           ORDER BY version_number DESC
           LIMIT 1
           FOR UPDATE`,
        )
        .first(client)) as Row | null;

      const existingDraft = existingDraftRow ? mapConfigVersionRow(existingDraftRow) : null;

      if (existingDraft) {
        if (input.expectedVersionNumber === null) {
          throw new CustomerMessagingConfigError(
            "CONFLICT_REVISION",
            `Ya existe un borrador vigente (v${existingDraft.versionNumber}). Recarga antes de guardar.`,
            {
              details: {
                currentVersionNumber: existingDraft.versionNumber,
                currentUpdatedAt: existingDraft.updatedAt,
              },
            },
          );
        }
        if (
          input.expectedVersionNumber !== undefined
          && input.expectedVersionNumber !== existingDraft.versionNumber
        ) {
          throw new CustomerMessagingConfigError(
            "CONFLICT_REVISION",
            `El borrador cambió a v${existingDraft.versionNumber}. Recarga la configuración antes de sobrescribir.`,
            {
              details: {
                currentVersionNumber: existingDraft.versionNumber,
                currentUpdatedAt: existingDraft.updatedAt,
              },
            },
          );
        }
        if (
          input.expectedUpdatedAt !== undefined
          && input.expectedUpdatedAt !== null
          && input.expectedUpdatedAt !== existingDraft.updatedAt
        ) {
          throw new CustomerMessagingConfigError(
            "CONFLICT_REVISION",
            "Otro usuario actualizó este borrador recientemente. Recarga para revisar los cambios antes de guardar.",
            {
              details: {
                currentVersionNumber: existingDraft.versionNumber,
                currentUpdatedAt: existingDraft.updatedAt,
              },
            },
          );
        }

        const nextProfiles = input.modelProfiles ?? existingDraft.modelProfiles;
        const nextProfileId = input.modelProfileId !== undefined
          ? input.modelProfileId
          : existingDraft.modelProfileId;
        validateModelProfileSelection(nextProfileId, nextProfiles);

        const updatedRow = (await db
          .prepare(
            `UPDATE customer_messaging_config_versions
             SET base_instructions = ?,
                 identity_tone = ?,
                 workshop_hours = ?,
                 public_knowledge = ?,
                 clarification_rules = ?,
                 escalation_rules = ?,
                 model_profile_id = ?,
                 model_profiles = ?::jsonb,
                 grouping_window_seconds = ?,
                 max_concurrency = ?,
                 ai_timeout_ms = ?,
                 proposals_paused = ?,
                 change_reason = ?,
                 publish_error = NULL,
                 updated_at = ?
             WHERE id = ?
             RETURNING id, version_number, status, base_instructions, identity_tone, workshop_hours,
                       public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                       model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                       proposals_paused, compiled_manifest_hash, published_at, publish_error,
                       created_by_user_id, published_by_user_id, change_reason, created_at, updated_at`,
          )
          .bind(
            input.baseInstructions ?? existingDraft.baseInstructions,
            input.identityTone ?? existingDraft.identityTone,
            input.workshopHours ?? existingDraft.workshopHours,
            input.publicKnowledge ?? existingDraft.publicKnowledge,
            input.clarificationRules ?? existingDraft.clarificationRules,
            input.escalationRules ?? existingDraft.escalationRules,
            nextProfileId,
            JSON.stringify(nextProfiles),
            input.groupingWindowSeconds ?? existingDraft.groupingWindowSeconds,
            input.maxConcurrency ?? existingDraft.maxConcurrency,
            input.aiTimeoutMs ?? existingDraft.aiTimeoutMs,
            (input.proposalsPaused ?? existingDraft.proposalsPaused) ? 1 : 0,
            input.changeReason ?? existingDraft.changeReason,
            now,
            existingDraft.id,
          )
          .first(client)) as Row;

        const saved = mapConfigVersionRow(updatedRow);
        await writeAuditEntry(
          db,
          client,
          actor,
          "customer_messaging_config",
          saved.id,
          "config_draft_updated",
          `Borrador v${saved.versionNumber} actualizado (${saved.changeReason || "sin motivo"}).`,
          now,
        );
        return saved;
      }

      // No draft exists yet: check if caller expected a specific existing draft version.
      if (input.expectedVersionNumber !== undefined && input.expectedVersionNumber !== null) {
        throw new CustomerMessagingConfigError(
          "CONFLICT_REVISION",
          `El borrador v${input.expectedVersionNumber} ya fue publicado o reemplazado. Recarga la configuración.`,
        );
      }

      const activeVersion = await loadActiveVersion(db, client);
      const latestRow = (await db
        .prepare(
          `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
                  public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                  model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                  proposals_paused, compiled_manifest_hash, published_at, publish_error,
                  created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
           FROM customer_messaging_config_versions
           ORDER BY version_number DESC
           LIMIT 1`,
        )
        .first(client)) as Row | null;
      const latest = latestRow ? mapConfigVersionRow(latestRow) : null;
      const seed = activeVersion ?? latest;
      const nextVersionNumber = (latest?.versionNumber ?? 0) + 1;

      const baseProfiles = input.modelProfiles
        ?? (seed && seed.modelProfiles.length > 0 ? seed.modelProfiles : [...DEFAULT_SELECTABLE_MODEL_PROFILES]);
      const baseProfileId = input.modelProfileId !== undefined
        ? input.modelProfileId
        : (seed ? seed.modelProfileId : DEFAULT_DRAFT_TEMPLATE.modelProfileId);
      validateModelProfileSelection(baseProfileId, baseProfiles);

      const insertedRow = (await db
        .prepare(
          `INSERT INTO customer_messaging_config_versions (
             version_number, status, base_instructions, identity_tone, workshop_hours,
             public_knowledge, clarification_rules, escalation_rules, model_profile_id,
             model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
             proposals_paused, compiled_manifest_hash, compiled_artifacts, published_at,
             publish_error, created_by_user_id, published_by_user_id, change_reason,
             created_at, updated_at
           )
           VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, ?)
           RETURNING id, version_number, status, base_instructions, identity_tone, workshop_hours,
                     public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                     model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                     proposals_paused, compiled_manifest_hash, published_at, publish_error,
                     created_by_user_id, published_by_user_id, change_reason, created_at, updated_at`,
        )
        .bind(
          nextVersionNumber,
          input.baseInstructions ?? seed?.baseInstructions ?? DEFAULT_DRAFT_TEMPLATE.baseInstructions,
          input.identityTone ?? seed?.identityTone ?? DEFAULT_DRAFT_TEMPLATE.identityTone,
          input.workshopHours ?? seed?.workshopHours ?? DEFAULT_DRAFT_TEMPLATE.workshopHours,
          input.publicKnowledge ?? seed?.publicKnowledge ?? DEFAULT_DRAFT_TEMPLATE.publicKnowledge,
          input.clarificationRules ?? seed?.clarificationRules ?? DEFAULT_DRAFT_TEMPLATE.clarificationRules,
          input.escalationRules ?? seed?.escalationRules ?? DEFAULT_DRAFT_TEMPLATE.escalationRules,
          baseProfileId,
          JSON.stringify(baseProfiles),
          input.groupingWindowSeconds ?? seed?.groupingWindowSeconds ?? DEFAULT_DRAFT_TEMPLATE.groupingWindowSeconds,
          input.maxConcurrency ?? seed?.maxConcurrency ?? DEFAULT_DRAFT_TEMPLATE.maxConcurrency,
          input.aiTimeoutMs ?? seed?.aiTimeoutMs ?? DEFAULT_DRAFT_TEMPLATE.aiTimeoutMs,
          (input.proposalsPaused ?? seed?.proposalsPaused ?? DEFAULT_DRAFT_TEMPLATE.proposalsPaused) ? 1 : 0,
          actor.id,
          input.changeReason ?? `Borrador v${nextVersionNumber}`,
          now,
          now,
        )
        .first(client)) as Row;

      const created = mapConfigVersionRow(insertedRow);
      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_config",
        created.id,
        "config_draft_created",
        `Borrador v${created.versionNumber} creado (${created.changeReason || "sin motivo"}).`,
        now,
      );
      return created;
    });
  } catch (error) {
    if (error instanceof CustomerMessagingConfigError) throw error;
    const mapped = mapPgErrorToConfigError(error);
    if (mapped) throw mapped;
    throw error;
  }
}

export async function testConfiguration(
  actor: WorkshopActor,
  rawInput: TestConfigurationInput,
  deps?: ConfigServiceDeps,
): Promise<TestConfigurationResponse> {
  if (!canConfigureMessaging(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para ejecutar pruebas de instrucciones del agente.",
    );
  }

  const parsed = testConfigurationInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Los parámetros de prueba de instrucciones no son válidos.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  let targetVersion: AgentInstructionVersion | null = null;
  if (input.versionNumber !== undefined && input.versionNumber !== null) {
    targetVersion = await loadVersionByNumber(db, input.versionNumber);
    if (!targetVersion) {
      throw new CustomerMessagingConfigError(
        "NOT_FOUND",
        `No se encontró la versión v${input.versionNumber} para probar.`,
      );
    }
  } else {
    const draftRow = (await db
      .prepare(
        `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
                public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                proposals_paused, compiled_manifest_hash, published_at, publish_error,
                created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
         FROM customer_messaging_config_versions
         WHERE status = 'draft'
         ORDER BY version_number DESC
         LIMIT 1`,
      )
      .first()) as Row | null;
    targetVersion = draftRow ? mapConfigVersionRow(draftRow) : await loadActiveVersion(db);
    if (!targetVersion) {
      throw new CustomerMessagingConfigError(
        "NOT_FOUND",
        "Guarda primero un borrador de instrucciones antes de ejecutar una prueba sin envío.",
      );
    }
  }

  const activeRules = await loadActiveRules(db);
  const bundle = compileInstructionBundle(targetVersion, activeRules, { compiledAt: now });

  const requestedProfileId = input.modelProfileId !== undefined
    ? input.modelProfileId
    : targetVersion.modelProfileId;
  let selectedProfile: ModelProfile | null = null;
  if (requestedProfileId !== null) {
    selectedProfile = targetVersion.modelProfiles.find((p) => p.id === requestedProfileId) ?? null;
    if (!selectedProfile) {
      throw new CustomerMessagingConfigError(
        "VALIDATION_ERROR",
        "El perfil de modelo indicado para la prueba no existe en esta versión.",
      );
    }
  }

  const runtimePort = resolveReplyRuntimePort(deps);
  let testResult: InstructionTestResult;
  try {
    const rawResult = await runtimePort.testInstructions({
      sampleCustomerMessage: input.sampleCustomerMessage,
      sampleOrderStatus: input.sampleOrderStatus,
      bundle,
      modelProfile: selectedProfile,
      timeoutMs: targetVersion.aiTimeoutMs,
    });
    testResult = instructionTestResultSchema.parse(rawResult);
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    console.error("customer-messaging-config:test-runtime", errorName);
    const upper = error instanceof Error ? `${error.name} ${error.message}`.toUpperCase() : "UNKNOWN_ERROR";
    if (upper.includes("NOT_CONFIGURED")) {
      throw new CustomerMessagingConfigError(
        "NOT_CONFIGURED",
        "El runtime de pruebas de IA no está configurado todavía; la atención manual continúa operativa.",
      );
    }
    if (upper.includes("TIMEOUT") || upper.includes("ABORT")) {
      throw new CustomerMessagingConfigError(
        "TIMEOUT",
        "La prueba excedió el tiempo máximo configurado para la IA.",
      );
    }
    throw new CustomerMessagingConfigError(
      "AI_UNAVAILABLE",
      "No se pudo completar la prueba sin envío. Revisa el estado del runtime y su configuración privada en el servidor.",
    );
  }

  await writeAuditEntry(
    db,
    undefined,
    actor,
    "customer_messaging_config",
    targetVersion.id,
    "config_tested",
    `Prueba sin envío de v${targetVersion.versionNumber} (${input.sampleOrderStatus}, perfil: ${selectedProfile?.id ?? "sin_seleccionar"}).`,
    now,
  );

  return {
    ok: true,
    testedVersionNumber: targetVersion.versionNumber,
    testedVersionStatus: targetVersion.status,
    compiledManifestHash: bundle.manifestHash,
    sendPerformed: false,
    result: testResult,
  };
}

async function publishAndVerifyInRuntime(
  bundle: ReturnType<typeof compileInstructionBundle>,
  runtimePort: ReplyRuntimePort,
): Promise<{
  ok: true;
  publishedAt: string | null;
  verify: { versionNumber: number; manifestHash: string };
} | {
  ok: false;
  error: string;
}> {
  let publishResult;
  try {
    publishResult = await runtimePort.publishInstructions(bundle);
  } catch (error) {
    console.error("customer-messaging-config:publish-runtime", error instanceof Error ? error.name : "UnknownError");
    return {
      ok: false,
      error: "El runtime no pudo completar la publicación. Revisa su conexión y configuración privada en el servidor.",
    };
  }

  if (!publishResult.ok || !publishResult.verified) {
    return {
      ok: false,
      error: "El runtime no confirmó la publicación del paquete de instrucciones.",
    };
  }

  if (publishResult.manifestHash !== bundle.manifestHash || publishResult.versionNumber !== bundle.versionNumber) {
    return {
      ok: false,
      error: "El resultado de publicación del runtime no coincide con la versión o hash compilado.",
    };
  }

  let verifyResult;
  try {
    verifyResult = await runtimePort.verifyPublishedVersion();
  } catch (error) {
    console.error("customer-messaging-config:verify-publish", error instanceof Error ? error.name : "UnknownError");
    return {
      ok: false,
      error: "No se pudo verificar la versión publicada en el runtime.",
    };
  }

  if (
    verifyResult.error !== null
    || verifyResult.versionNumber !== bundle.versionNumber
    || verifyResult.manifestHash !== bundle.manifestHash
  ) {
    return {
      ok: false,
      error: verifyResult.error
        ? "No se pudo consultar el runtime. Revisa su conexión y configuración privada en el servidor."
        : `Verificación divergente en runtime (esperado v${bundle.versionNumber}/${bundle.manifestHash.slice(0, 12)}, obtenido v${verifyResult.versionNumber ?? "null"}/${verifyResult.manifestHash?.slice(0, 12) ?? "null"}).`,
    };
  }

  return {
    ok: true,
    publishedAt: publishResult.publishedAt,
    verify: {
      versionNumber: verifyResult.versionNumber,
      manifestHash: verifyResult.manifestHash,
    },
  };
}

export async function publishConfiguration(
  actor: WorkshopActor,
  rawInput: PublishConfigurationInput,
  deps?: ConfigServiceDeps,
): Promise<PublishConfigurationResponse> {
  if (!canConfigureMessaging(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para publicar versiones de instrucciones.",
    );
  }

  const parsed = publishConfigurationInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Los datos de publicación no son válidos.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  let targetVersion: AgentInstructionVersion | null = null;
  if (input.versionNumber !== undefined) {
    targetVersion = await loadVersionByNumber(db, input.versionNumber);
    if (!targetVersion) {
      throw new CustomerMessagingConfigError(
        "NOT_FOUND",
        `No se encontró la versión v${input.versionNumber} para publicar.`,
      );
    }
  } else {
    const draftRow = (await db
      .prepare(
        `SELECT id, version_number, status, base_instructions, identity_tone, workshop_hours,
                public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                proposals_paused, compiled_manifest_hash, published_at, publish_error,
                created_by_user_id, published_by_user_id, change_reason, created_at, updated_at
         FROM customer_messaging_config_versions
         WHERE status = 'draft'
         ORDER BY version_number DESC
         LIMIT 1`,
      )
      .first()) as Row | null;
    targetVersion = draftRow ? mapConfigVersionRow(draftRow) : null;
    if (!targetVersion) {
      throw new CustomerMessagingConfigError(
        "NOT_FOUND",
        "No hay ningún borrador pendiente para publicar.",
      );
    }
  }

  if (targetVersion.status === "archived") {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "Esta versión está archivada. Usa la operación de revertir (rollback) para reactivar una versión anterior.",
    );
  }
  if (
    input.expectedUpdatedAt !== undefined
    && input.expectedUpdatedAt !== null
    && targetVersion.updatedAt !== input.expectedUpdatedAt
  ) {
    throw new CustomerMessagingConfigError(
      "CONFLICT_REVISION",
      "El borrador fue modificado por otro usuario antes de publicar. Recarga y revisa antes de publicar.",
      {
        details: {
          currentVersionNumber: targetVersion.versionNumber,
          currentUpdatedAt: targetVersion.updatedAt,
        },
      },
    );
  }

  const [previousActive, activeRules] = await Promise.all([
    loadActiveVersion(db),
    loadActiveRules(db),
  ]);

  const bundle = compileInstructionBundle(targetVersion, activeRules, { compiledAt: now });
  const runtimePort = resolveReplyRuntimePort(deps);
  const runtimeOutcome = await publishAndVerifyInRuntime(bundle, runtimePort);

  if (!runtimeOutcome.ok) {
    // CRITICAL INVARIANT: On publish/verify failure, preserve previous active version untouched.
    await db.transaction(async (client) => {
      if (targetVersion.status === "active") {
        await db
          .prepare(
            `UPDATE customer_messaging_config_versions
             SET publish_error = ?, updated_at = ?
             WHERE id = ?`,
          )
          .bind(runtimeOutcome.error, now, targetVersion.id)
          .run(client);
      } else {
        await db
          .prepare(
            `UPDATE customer_messaging_config_versions
             SET status = 'failed_publish',
                 compiled_manifest_hash = ?,
                 compiled_artifacts = ?::jsonb,
                 publish_error = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .bind(
            bundle.manifestHash,
            JSON.stringify(bundle.files),
            runtimeOutcome.error,
            now,
            targetVersion.id,
          )
          .run(client);
      }

      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_config",
        targetVersion.id,
        "config_publish_failed",
        `Fallo al publicar v${targetVersion.versionNumber}; se conservó v${previousActive?.versionNumber ?? "ninguna"} (${runtimeOutcome.error}).`,
        now,
      );
    });

    throw new CustomerMessagingConfigError(
      "PUBLISH_FAILED",
      `No se pudo publicar ni verificar la versión v${targetVersion.versionNumber} en el runtime. Se conservó la versión activa anterior.`,
      {
        status: 502,
        details: {
          failedVersionNumber: targetVersion.versionNumber,
          previousActiveVersionNumber: previousActive?.versionNumber ?? null,
          publishError: runtimeOutcome.error,
        },
      },
    );
  }

  const publishedAt = runtimeOutcome.publishedAt ?? now;
  const effectiveReason = input.changeReason?.trim() || targetVersion.changeReason || `Publicación v${targetVersion.versionNumber}`;

  const activated = await db.transaction(async (client) => {
    const lockedTarget = (await db
      .prepare(
        `SELECT id, version_number, status, updated_at
         FROM customer_messaging_config_versions
         WHERE id = ?
         FOR UPDATE`,
      )
      .bind(targetVersion.id)
      .first(client)) as Row | null;

    if (!lockedTarget || String(lockedTarget.updated_at) !== targetVersion.updatedAt) {
      throw new CustomerMessagingConfigError(
        "CONFLICT_REVISION",
        "La versión cambió concurrentemente durante la publicación; verifica el estado actual.",
      );
    }

    if (targetVersion.status !== "active") {
      await db
        .prepare(
          `UPDATE customer_messaging_config_versions
           SET status = 'archived', updated_at = ?
           WHERE status = 'active' AND id <> ?`,
        )
        .bind(now, targetVersion.id)
        .run(client);
    }

    const promotedRow = (await db
      .prepare(
        `UPDATE customer_messaging_config_versions
         SET status = 'active',
             compiled_manifest_hash = ?,
             compiled_artifacts = ?::jsonb,
             published_at = ?,
             publish_error = NULL,
             published_by_user_id = ?,
             change_reason = ?,
             updated_at = ?
         WHERE id = ?
         RETURNING id, version_number, status, base_instructions, identity_tone, workshop_hours,
                   public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                   model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                   proposals_paused, compiled_manifest_hash, published_at, publish_error,
                   created_by_user_id, published_by_user_id, change_reason, created_at, updated_at`,
      )
      .bind(
        bundle.manifestHash,
        JSON.stringify(bundle.files),
        publishedAt,
        actor.id,
        effectiveReason.slice(0, 500),
        now,
        targetVersion.id,
      )
      .first(client)) as Row;

    const promoted = mapConfigVersionRow(promotedRow);
    await writeAuditEntry(
      db,
      client,
      actor,
      "customer_messaging_config",
      promoted.id,
      "config_published",
      `Versión v${promoted.versionNumber} publicada y verificada (hash ${bundle.manifestHash.slice(0, 12)}).`,
      now,
    );
    return promoted;
  });

  return {
    ok: true,
    activeVersion: activated,
    compiledManifestHash: bundle.manifestHash,
    runtimeSync: {
      runtimeVersionNumber: runtimeOutcome.verify.versionNumber,
      runtimeManifestHash: runtimeOutcome.verify.manifestHash,
      matchesActiveDatabase: true,
      checkedAt: now,
      error: null,
    },
  };
}

export async function rollbackConfiguration(
  actor: WorkshopActor,
  rawInput: RollbackConfigurationInput,
  deps?: ConfigServiceDeps,
): Promise<RollbackConfigurationResponse> {
  if (!canConfigureMessaging(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para revertir versiones de instrucciones.",
    );
  }

  const parsed = rollbackConfigurationInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Los parámetros de rollback no son válidos.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  const [targetVersion, previousActive, activeRules] = await Promise.all([
    loadVersionByNumber(db, input.targetVersionNumber),
    loadActiveVersion(db),
    loadActiveRules(db),
  ]);

  if (!targetVersion) {
    throw new CustomerMessagingConfigError(
      "NOT_FOUND",
      `No se encontró la versión v${input.targetVersionNumber} en el historial.`,
    );
  }
  if (targetVersion.status === "draft" && targetVersion.publishedAt === null) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "No se puede revertir a un borrador nunca publicado. Publica el borrador o elige una versión archivada previa.",
    );
  }
  if (previousActive && previousActive.versionNumber === targetVersion.versionNumber) {
    const sync = await evaluateRuntimeSync(previousActive, activeRules, deps);
    if (sync.matchesActiveDatabase) {
      throw new CustomerMessagingConfigError(
        "CONFLICT_REVISION",
        `La versión v${targetVersion.versionNumber} ya es la versión activa y sincronizada en el runtime.`,
      );
    }
  }

  const rollbackReason = `Rollback a v${targetVersion.versionNumber}: ${input.reason}`.slice(0, 500);

  // Create new immutable version row representing this rollback attempt (preserves full history).
  const candidate = await db.transaction(async (client) => {
    const maxRow = (await db
      .prepare(`SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM customer_messaging_config_versions`)
      .first(client)) as Row | null;
    const nextVersionNumber = Number(maxRow?.max_ver ?? 0) + 1;

    const inserted = (await db
      .prepare(
        `INSERT INTO customer_messaging_config_versions (
           version_number, status, base_instructions, identity_tone, workshop_hours,
           public_knowledge, clarification_rules, escalation_rules, model_profile_id,
           model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
           proposals_paused, compiled_manifest_hash, compiled_artifacts, published_at,
           publish_error, created_by_user_id, published_by_user_id, change_reason,
           created_at, updated_at
         )
         VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, ?)
         RETURNING id, version_number, status, base_instructions, identity_tone, workshop_hours,
                   public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                   model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                   proposals_paused, compiled_manifest_hash, published_at, publish_error,
                   created_by_user_id, published_by_user_id, change_reason, created_at, updated_at`,
      )
      .bind(
        nextVersionNumber,
        targetVersion.baseInstructions,
        targetVersion.identityTone,
        targetVersion.workshopHours,
        targetVersion.publicKnowledge,
        targetVersion.clarificationRules,
        targetVersion.escalationRules,
        targetVersion.modelProfileId,
        JSON.stringify(targetVersion.modelProfiles),
        targetVersion.groupingWindowSeconds,
        targetVersion.maxConcurrency,
        targetVersion.aiTimeoutMs,
        targetVersion.proposalsPaused ? 1 : 0,
        actor.id,
        rollbackReason,
        now,
        now,
      )
      .first(client)) as Row;
    return mapConfigVersionRow(inserted);
  });

  const bundle = compileInstructionBundle(candidate, activeRules, { compiledAt: now });
  const runtimePort = resolveReplyRuntimePort(deps);
  const runtimeOutcome = await publishAndVerifyInRuntime(bundle, runtimePort);

  if (!runtimeOutcome.ok) {
    await db.transaction(async (client) => {
      await db
        .prepare(
          `UPDATE customer_messaging_config_versions
           SET status = 'failed_publish',
               compiled_manifest_hash = ?,
               compiled_artifacts = ?::jsonb,
               publish_error = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          bundle.manifestHash,
          JSON.stringify(bundle.files),
          runtimeOutcome.error,
          now,
          candidate.id,
        )
        .run(client);
      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_config",
        candidate.id,
        "config_rollback_failed",
        `Fallo al revertir hacia v${targetVersion.versionNumber} (intento v${candidate.versionNumber}); se conservó v${previousActive?.versionNumber ?? "ninguna"}.`,
        now,
      );
    });

    throw new CustomerMessagingConfigError(
      "PUBLISH_FAILED",
      `No se pudo verificar el rollback hacia v${targetVersion.versionNumber} en el runtime. Se conservó la versión activa anterior.`,
      {
        status: 502,
        details: {
          attemptedVersionNumber: candidate.versionNumber,
          targetVersionNumber: targetVersion.versionNumber,
          previousActiveVersionNumber: previousActive?.versionNumber ?? null,
          publishError: runtimeOutcome.error,
        },
      },
    );
  }

  const publishedAt = runtimeOutcome.publishedAt ?? now;
  const activated = await db.transaction(async (client) => {
    await db
      .prepare(
        `UPDATE customer_messaging_config_versions
         SET status = 'archived', updated_at = ?
         WHERE status = 'active' AND id <> ?`,
      )
      .bind(now, candidate.id)
      .run(client);

    const promotedRow = (await db
      .prepare(
        `UPDATE customer_messaging_config_versions
         SET status = 'active',
             compiled_manifest_hash = ?,
             compiled_artifacts = ?::jsonb,
             published_at = ?,
             publish_error = NULL,
             published_by_user_id = ?,
             updated_at = ?
         WHERE id = ?
         RETURNING id, version_number, status, base_instructions, identity_tone, workshop_hours,
                   public_knowledge, clarification_rules, escalation_rules, model_profile_id,
                   model_profiles, grouping_window_seconds, max_concurrency, ai_timeout_ms,
                   proposals_paused, compiled_manifest_hash, published_at, publish_error,
                   created_by_user_id, published_by_user_id, change_reason, created_at, updated_at`,
      )
      .bind(
        bundle.manifestHash,
        JSON.stringify(bundle.files),
        publishedAt,
        actor.id,
        now,
        candidate.id,
      )
      .first(client)) as Row;

    const promoted = mapConfigVersionRow(promotedRow);
    await writeAuditEntry(
      db,
      client,
      actor,
      "customer_messaging_config",
      promoted.id,
      "config_rollback",
      `Rollback completado: nueva v${promoted.versionNumber} basada en v${targetVersion.versionNumber} (${input.reason}).`,
      now,
    );
    return promoted;
  });

  return {
    ok: true,
    activeVersion: activated,
    targetVersionNumber: targetVersion.versionNumber,
    previousActiveVersionNumber: previousActive?.versionNumber ?? null,
    compiledManifestHash: bundle.manifestHash,
    runtimeSync: {
      runtimeVersionNumber: runtimeOutcome.verify.versionNumber,
      runtimeManifestHash: runtimeOutcome.verify.manifestHash,
      matchesActiveDatabase: true,
      checkedAt: now,
      error: null,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Learned Rules (Single-Case Correction vs Permanent Rule Governance)
// ---------------------------------------------------------------------------

export async function listLearnedRules(
  actor: WorkshopActor,
  rawQuery?: Partial<ListRulesQuery> | URLSearchParams,
  deps?: ConfigServiceDeps,
): Promise<ListLearnedRulesResponse> {
  if (!canReadConfig(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para consultar reglas aprendidas.",
    );
  }

  let queryInput: Record<string, unknown> = {};
  if (rawQuery instanceof URLSearchParams) {
    for (const [key, value] of rawQuery.entries()) {
      queryInput[key] = value;
    }
  } else if (rawQuery && typeof rawQuery === "object") {
    queryInput = { ...rawQuery };
  }

  const parsed = listRulesQuerySchema.safeParse(queryInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "Los filtros de consulta de reglas no son válidos.",
    );
  }
  const { status, scope } = parsed.data;
  const db = resolveDb(deps);

  const conditions: string[] = [];
  const params: unknown[] = [];
  if (status !== "all") {
    conditions.push("r.status = ?");
    params.push(status);
  }
  if (scope !== "all") {
    conditions.push("r.scope = ?");
    params.push(scope);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const rows = await db
    .prepare(
      `SELECT r.id, r.scope, r.scope_value, r.instruction_text, r.reason, r.synthesized_rule,
              r.status, r.version, r.source_conversation_id, r.created_by_user_id,
              u.display_name AS created_by_name,
              r.activated_by_user_id, r.activated_at, r.disabled_by_user_id, r.disabled_at,
              r.created_at, r.updated_at
       FROM customer_messaging_learned_rules r
       LEFT JOIN users u ON u.id = r.created_by_user_id
       ${whereClause}
       ORDER BY CASE r.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, r.id DESC`,
    )
    .bind(...params)
    .all();

  return {
    rules: rows.results.map(mapLearnedRuleRow),
    permissions: {
      canTeach: canTeachRules(actor),
      canConfigure: canConfigureMessaging(actor),
    },
  };
}

export async function createLearnedRule(
  actor: WorkshopActor,
  rawInput: CreateLearnedRuleInput,
  deps?: ConfigServiceDeps,
): Promise<CreateLearnedRuleResponse> {
  if (!canTeachRules(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para enseñar o crear reglas del agente (requiere messaging.teach).",
    );
  }

  const parsed = createLearnedRuleInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Los datos para enseñar la regla no son válidos.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  // Explicit distinction: single-case correction NEVER persists a permanent global rule.
  if (input.mode === "single_case_correction") {
    const guidanceForRegeneration = buildSingleCaseGuidance({
      scope: input.scope,
      scopeValue: input.scopeValue,
      instructionText: input.instructionText,
      reason: input.reason,
    });

    await writeAuditEntry(
      db,
      undefined,
      actor,
      "customer_messaging_rule",
      input.sourceConversationId ?? null,
      "learned_rule_single_case_guidance",
      `Corrección puntual sin regla permanente (${input.reason}).`,
      now,
    );

    return {
      ok: true,
      mode: "single_case_correction",
      persistedPermanentRule: false,
      guidanceForRegeneration,
      note: "Corrección puntual únicamente para este caso. No se creó ninguna regla permanente ni se reentrenó el modelo; usa esta guía para regenerar la respuesta en la conversación.",
    };
  }

  // Permanent rule: requires scopeValue for brand/repair_type and always starts in 'draft'.
  if ((input.scope === "brand" || input.scope === "repair_type") && !input.scopeValue.trim()) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      "Indica el valor específico de la marca o tipo de reparación para este ámbito.",
    );
  }

  const synthesizedRule = synthesizeLearnedRule({
    scope: input.scope,
    scopeValue: input.scopeValue,
    instructionText: input.instructionText,
  });

  try {
    const createdRule = await db.transaction(async (client) => {
      const inserted = (await db
        .prepare(
          `INSERT INTO customer_messaging_learned_rules (
             scope, scope_value, instruction_text, reason, synthesized_rule,
             status, version, source_conversation_id, created_by_user_id,
             activated_by_user_id, activated_at, disabled_by_user_id, disabled_at,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, 'draft', 1, ?, ?, NULL, NULL, NULL, NULL, ?, ?)
           RETURNING id, scope, scope_value, instruction_text, reason, synthesized_rule,
                     status, version, source_conversation_id, created_by_user_id,
                     activated_by_user_id, activated_at, disabled_by_user_id, disabled_at,
                     created_at, updated_at`,
        )
        .bind(
          input.scope,
          input.scopeValue,
          input.instructionText,
          input.reason,
          synthesizedRule,
          input.sourceConversationId ?? null,
          actor.id,
          now,
          now,
        )
        .first(client)) as Row;

      const rule = mapLearnedRuleRow({
        ...inserted,
        created_by_name: actor.displayName,
      });

      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_rule",
        rule.id,
        "learned_rule_created",
        `Regla permanente #${rule.id} creada en borrador (${rule.scope}${rule.scopeValue ? `:${rule.scopeValue}` : ""}).`,
        now,
      );

      return rule;
    });

    return {
      ok: true,
      mode: "permanent_rule",
      persistedPermanentRule: true,
      requiresExplicitActivation: true,
      rule: createdRule,
      note: "Regla permanente guardada en borrador. Revisa la regla sintetizada y actívala explícitamente para compilarla en las instrucciones (nunca reentrena el modelo).",
    };
  } catch (error) {
    if (error instanceof CustomerMessagingConfigError) throw error;
    const mapped = mapPgErrorToConfigError(error);
    if (mapped) throw mapped;
    throw error;
  }
}

async function syncActiveVersionAfterRuleChange(
  db: ConfigDatabase,
  actor: WorkshopActor,
  now: string,
  deps?: ConfigServiceDeps,
): Promise<RuleRuntimePublicationStatus> {
  const activeVersion = await loadActiveVersion(db);
  if (!activeVersion) {
    return {
      status: "no_active_version",
      republished: false,
      pendingRepublish: false,
      versionNumber: null,
      manifestHash: null,
      error: null,
      message: "No hay todavía una versión de instrucciones activa; la regla se incluirá al publicar por primera vez.",
    };
  }

  const activeRules = await loadActiveRules(db);
  const bundle = compileInstructionBundle(activeVersion, activeRules, { compiledAt: now });
  const runtimePort = resolveReplyRuntimePort(deps);
  const outcome = await publishAndVerifyInRuntime(bundle, runtimePort);

  if (outcome.ok) {
    await db.transaction(async (client) => {
      await db
        .prepare(
          `UPDATE customer_messaging_config_versions
           SET compiled_manifest_hash = ?,
               compiled_artifacts = ?::jsonb,
               published_at = ?,
               publish_error = NULL,
               updated_at = ?
           WHERE id = ? AND status = 'active'`,
        )
        .bind(
          bundle.manifestHash,
          JSON.stringify(bundle.files),
          outcome.publishedAt ?? now,
          now,
          activeVersion.id,
        )
        .run(client);
      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_config",
        activeVersion.id,
        "config_republished_for_rule_change",
        `Versión activa v${activeVersion.versionNumber} republicada tras cambio en reglas activas (hash ${bundle.manifestHash.slice(0, 12)}).`,
        now,
      );
    });

    return {
      status: "republished",
      republished: true,
      pendingRepublish: false,
      versionNumber: activeVersion.versionNumber,
      manifestHash: bundle.manifestHash,
      error: null,
      message: `Reglas sincronizadas: la versión activa v${activeVersion.versionNumber} se republicó y verificó en el runtime.`,
    };
  }

  return {
    status: "pending_republish",
    republished: false,
    pendingRepublish: true,
    versionNumber: activeVersion.versionNumber,
    manifestHash: null,
    error: outcome.error,
    message: `Cambio guardado en Salvacel, pero la republicación automática en el runtime quedó pendiente (${outcome.error}). Republica desde Configuración cuando el runtime esté disponible.`,
  };
}

export async function updateLearnedRule(
  actor: WorkshopActor,
  ruleId: number,
  rawInput: UpdateLearnedRuleInput,
  deps?: ConfigServiceDeps,
): Promise<UpdateLearnedRuleResponse> {
  if (!canTeachRules(actor)) {
    throw new CustomerMessagingConfigError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para administrar reglas aprendidas (requiere messaging.teach).",
    );
  }
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) {
    throw new CustomerMessagingConfigError("VALIDATION_ERROR", "El identificador de regla no es válido.");
  }

  const parsed = updateLearnedRuleInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingConfigError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "La acción sobre la regla aprendida no es válida.",
    );
  }
  const input = parsed.data;
  const db = resolveDb(deps);
  const now = resolveNow(deps);

  const { updatedRule, needsRuntimeSync } = await db.transaction(async (client) => {
    const existingRow = (await db
      .prepare(
        `SELECT r.id, r.scope, r.scope_value, r.instruction_text, r.reason, r.synthesized_rule,
                r.status, r.version, r.source_conversation_id, r.created_by_user_id,
                u.display_name AS created_by_name,
                r.activated_by_user_id, r.activated_at, r.disabled_by_user_id, r.disabled_at,
                r.created_at, r.updated_at
         FROM customer_messaging_learned_rules r
         LEFT JOIN users u ON u.id = r.created_by_user_id
         WHERE r.id = ?
         FOR UPDATE OF r`,
      )
      .bind(ruleId)
      .first(client)) as Row | null;

    if (!existingRow) {
      throw new CustomerMessagingConfigError("NOT_FOUND", `No se encontró la regla aprendida #${ruleId}.`);
    }
    const existing = mapLearnedRuleRow(existingRow);

    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw new CustomerMessagingConfigError(
        "CONFLICT_REVISION",
        `La regla #${ruleId} cambió a la versión v${existing.version}. Recarga antes de aplicar esta acción.`,
        { details: { currentVersion: existing.version, currentStatus: existing.status } },
      );
    }

    if (input.action === "activate") {
      if (existing.status === "active") {
        throw new CustomerMessagingConfigError(
          "CONFLICT_REVISION",
          `La regla #${ruleId} ya se encuentra activa.`,
        );
      }

      const row = (await db
        .prepare(
          `UPDATE customer_messaging_learned_rules
           SET status = 'active',
               activated_by_user_id = ?,
               activated_at = ?,
               disabled_by_user_id = NULL,
               disabled_at = NULL,
               updated_at = ?
           WHERE id = ?
           RETURNING id, scope, scope_value, instruction_text, reason, synthesized_rule,
                     status, version, source_conversation_id, created_by_user_id,
                     activated_by_user_id, activated_at, disabled_by_user_id, disabled_at,
                     created_at, updated_at`,
        )
        .bind(actor.id, now, now, ruleId)
        .first(client)) as Row;

      const rule = mapLearnedRuleRow({ ...row, created_by_name: existing.createdByName });
      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_rule",
        rule.id,
        "learned_rule_activated",
        `Regla #${rule.id} (v${rule.version}) activada explícitamente por ${actor.displayName}.`,
        now,
      );
      return { updatedRule: rule, needsRuntimeSync: true };
    }

    if (input.action === "disable") {
      if (existing.status === "disabled") {
        throw new CustomerMessagingConfigError(
          "CONFLICT_REVISION",
          `La regla #${ruleId} ya está desactivada.`,
        );
      }

      // Preserve activated_by_user_id / activated_at for audit history while marking disabled_by/at.
      const row = (await db
        .prepare(
          `UPDATE customer_messaging_learned_rules
           SET status = 'disabled',
               disabled_by_user_id = ?,
               disabled_at = ?,
               updated_at = ?
           WHERE id = ?
           RETURNING id, scope, scope_value, instruction_text, reason, synthesized_rule,
                     status, version, source_conversation_id, created_by_user_id,
                     activated_by_user_id, activated_at, disabled_by_user_id, disabled_at,
                     created_at, updated_at`,
        )
        .bind(actor.id, now, now, ruleId)
        .first(client)) as Row;

      const rule = mapLearnedRuleRow({ ...row, created_by_name: existing.createdByName });
      await writeAuditEntry(
        db,
        client,
        actor,
        "customer_messaging_rule",
        rule.id,
        "learned_rule_disabled",
        `Regla #${rule.id} (v${rule.version}) desactivada (${input.reason || "sin motivo adicional"}).`,
        now,
      );
      return { updatedRule: rule, needsRuntimeSync: existing.status === "active" };
    }

    // action === "edit": increment version, re-synthesize, return to draft for explicit re-activation.
    const nextScope = input.scope ?? existing.scope;
    const nextScopeValue = input.scopeValue ?? existing.scopeValue;
    if ((nextScope === "brand" || nextScope === "repair_type") && !nextScopeValue.trim()) {
      throw new CustomerMessagingConfigError(
        "VALIDATION_ERROR",
        "Indica la marca o tipo de reparación para este ámbito.",
      );
    }
    const nextInstruction = input.instructionText ?? existing.instructionText;
    const nextReason = input.reason ?? existing.reason;
    const nextSynthesized = synthesizeLearnedRule({
      scope: nextScope,
      scopeValue: nextScopeValue,
      instructionText: nextInstruction,
    });
    const nextVersion = existing.version + 1;

    const row = (await db
      .prepare(
        `UPDATE customer_messaging_learned_rules
         SET scope = ?,
             scope_value = ?,
             instruction_text = ?,
             reason = ?,
             synthesized_rule = ?,
             status = 'draft',
             version = ?,
             updated_at = ?
         WHERE id = ?
         RETURNING id, scope, scope_value, instruction_text, reason, synthesized_rule,
                   status, version, source_conversation_id, created_by_user_id,
                   activated_by_user_id, activated_at, disabled_by_user_id, disabled_at,
                   created_at, updated_at`,
      )
      .bind(
        nextScope,
        nextScopeValue,
        nextInstruction,
        nextReason,
        nextSynthesized,
        nextVersion,
        now,
        ruleId,
      )
      .first(client)) as Row;

    const rule = mapLearnedRuleRow({ ...row, created_by_name: existing.createdByName });
    await writeAuditEntry(
      db,
      client,
      actor,
      "customer_messaging_rule",
      rule.id,
      "learned_rule_edited",
      `Regla #${rule.id} editada a v${rule.version} y devuelta a borrador para re-activación explícita.`,
      now,
    );
    return { updatedRule: rule, needsRuntimeSync: existing.status === "active" };
  });

  const runtimePublication: RuleRuntimePublicationStatus = needsRuntimeSync
    ? await syncActiveVersionAfterRuleChange(db, actor, now, deps)
    : {
        status: "not_required",
        republished: false,
        pendingRepublish: false,
        versionNumber: null,
        manifestHash: null,
        error: null,
        message: "La regla está en borrador o no estaba activa; el paquete publicado no requirió cambios.",
      };

  const noteByAction: Record<"activate" | "disable" | "edit", string> = {
    activate: "Regla activada explícitamente para compilación de instrucciones (no reentrena el modelo).",
    disable: "Regla desactivada de forma reversible conservando su historial y autoría.",
    edit: "Regla actualizada a una nueva versión en borrador; requiere confirmación y activación explícita antes de aplicarse.",
  };

  return {
    ok: true,
    action: input.action,
    rule: updatedRule,
    runtimePublication,
    note: noteByAction[input.action],
  };
}
