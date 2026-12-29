import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { getDatabase } from "@/db";
import {
  MESSAGING_LIMITS,
  agentInstructionVersionSchema,
  attachmentMetadataSchema,
  learnedRuleSchema,
  modelProfileSchema,
  type AgentInstructionVersion,
  type AttachmentMetadata,
  type DeliveryState,
  type IdentityStatus,
  type LearnedRule,
  type ModelProfile,
} from "@/shared/customer-messaging/contracts";
import {
  getRegisteredActiveMessagingConfigPort,
  type ActiveMessagingConfigPort,
} from "@/shared/customer-messaging/ports";
import { CustomerMessagingDomainError } from "./errors";

export type MessagingDatabase = ReturnType<typeof getDatabase>;

export type ActiveRuntimeConfig = {
  activeVersion: AgentInstructionVersion | null;
  activeRules: LearnedRule[];
  groupingWindowSeconds: number;
  maxConcurrency: number;
  aiTimeoutMs: number;
  proposalsPaused: boolean;
  modelProfileId: string | null;
  selectedModelProfile: ModelProfile | null;
  instructionVersionId: number | null;
  instructionVersionNumber: number | null;
  instructionManifestHash: string | null;
};

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const int = Math.trunc(num);
  if (int < min) return min;
  if (int > max) return max;
  return int;
}

export function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function parsePositiveIntIds(value: unknown, max: number): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const item of parseJsonArray(value)) {
    const id = Number(item);
    if (Number.isSafeInteger(id) && id >= 1 && !seen.has(id)) {
      seen.add(id);
      result.push(id);
      if (result.length >= max) break;
    }
  }
  return result;
}

export function parseAttachments(value: unknown): AttachmentMetadata[] {
  const result: AttachmentMetadata[] = [];
  for (const item of parseJsonArray(value)) {
    const parsed = attachmentMetadataSchema.safeParse(item);
    if (parsed.success) {
      result.push(parsed.data);
      if (result.length >= MESSAGING_LIMITS.maxAttachmentsPerMessage) break;
    }
  }
  return result;
}

export function buildMessagePreview(bodyText: string, attachments: readonly AttachmentMetadata[]): string {
  const cleaned = bodyText.replace(/\s+/g, " ").trim();
  if (cleaned) return cleaned.slice(0, 300);
  if (attachments.length === 1) {
    const first = attachments[0];
    const label = first.fileName ? `${first.kind}: ${first.fileName}` : first.kind;
    return `[Adjunto ${label}]`.slice(0, 300);
  }
  if (attachments.length > 1) {
    return `[${attachments.length} adjuntos]`;
  }
  return "";
}

export function summarizeAttachmentForContext(attachment: AttachmentMetadata): string {
  const parts = [`Adjunto (${attachment.kind})`];
  if (attachment.fileName) parts.push(attachment.fileName);
  if (attachment.caption) parts.push(`"${attachment.caption.slice(0, 80)}"`);
  return parts.join(" · ").slice(0, 160);
}

export function formatOrderFolio(orderId: number, prefix = "SC"): string {
  const cleanPrefix = (prefix || "SC").trim().slice(0, 12) || "SC";
  return `${cleanPrefix}-${String(orderId).padStart(6, "0")}`;
}

export function classifyPhoneCandidates(
  existingIdentityStatus: IdentityStatus | null,
  existingCustomerId: number | null,
  matchedCandidateIds: readonly number[],
): {
  identityStatus: IdentityStatus;
  customerId: number | null;
  candidateCustomerIds: number[];
} {
  const dedupedMatches: number[] = [];
  const seen = new Set<number>();
  for (const id of matchedCandidateIds) {
    if (Number.isSafeInteger(id) && id >= 1 && !seen.has(id)) {
      seen.add(id);
      dedupedMatches.push(id);
      if (dedupedMatches.length >= 20) break;
    }
  }

  if (existingIdentityStatus === "confirmed" && existingCustomerId !== null) {
    const combined = seen.has(existingCustomerId)
      ? dedupedMatches
      : [existingCustomerId, ...dedupedMatches].slice(0, 20);
    return {
      identityStatus: "confirmed",
      customerId: existingCustomerId,
      candidateCustomerIds: combined,
    };
  }

  if (dedupedMatches.length >= 2) {
    return {
      identityStatus: "ambiguous",
      customerId: null,
      candidateCustomerIds: dedupedMatches,
    };
  }

  // Even a single phone match stays unmatched (with 1 suggested candidate) until
  // an authorized operator confirms the customer profile explicitly.
  return {
    identityStatus: "unmatched",
    customerId: null,
    candidateCustomerIds: dedupedMatches,
  };
}

export type OutboundJobState =
  | "approved"
  | "sending"
  | "accepted_by_channel"
  | "delivered"
  | "read"
  | "failed"
  | "unknown";

export type DeliveryReceiptState = "accepted_by_channel" | "delivered" | "read" | "failed";

const POSITIVE_RANK: Record<string, number> = {
  approved: 1,
  queued: 1,
  sending: 2,
  accepted_by_channel: 3,
  delivered: 4,
  read: 5,
};

export function resolveDeliveryReceiptTransition(
  currentState: DeliveryState | OutboundJobState,
  incomingState: DeliveryReceiptState,
): { apply: boolean; nextState: DeliveryReceiptState | DeliveryState | OutboundJobState; reconciled: boolean } {
  if (currentState === "read") {
    return { apply: false, nextState: currentState, reconciled: false };
  }
  if (currentState === "delivered") {
    if (incomingState === "read") {
      return { apply: true, nextState: "read", reconciled: false };
    }
    return { apply: false, nextState: currentState, reconciled: false };
  }
  if (currentState === "unknown") {
    return { apply: true, nextState: incomingState, reconciled: true };
  }
  if (currentState === "failed") {
    if (incomingState === "accepted_by_channel" || incomingState === "delivered" || incomingState === "read") {
      return { apply: true, nextState: incomingState, reconciled: true };
    }
    return { apply: false, nextState: currentState, reconciled: false };
  }
  if (incomingState === "failed") {
    return { apply: true, nextState: "failed", reconciled: false };
  }
  const currentRank = POSITIVE_RANK[currentState] ?? 0;
  const incomingRank = POSITIVE_RANK[incomingState] ?? 0;
  if (incomingRank > currentRank) {
    return { apply: true, nextState: incomingState, reconciled: false };
  }
  return { apply: false, nextState: currentState, reconciled: false };
}

export function hashFilterParts(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function encodeCursorPayload(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursorPayload(raw: string): Record<string, unknown> {
  try {
    const text = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("cursor_not_object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new CustomerMessagingDomainError(
      "VALIDATION_ERROR",
      "El marcador de paginación no es válido; actualiza la lista.",
    );
  }
}

export function readSecretFromEnvFile(envVar: string): string {
  const filePath = process.env[envVar];
  if (!filePath || !filePath.trim()) return "";
  try {
    return readFileSync(filePath.trim(), "utf8").trim();
  } catch {
    return "";
  }
}

export function extractBearerToken(authorizationHeader: string | null): string {
  if (!authorizationHeader) return "";
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match ? match[1] : "";
}

export function constantTimeSecretMatches(expected: string, supplied: string): boolean {
  if (expected.length < 32 || supplied.length === 0) return false;
  const left = createHash("sha256").update(expected, "utf8").digest();
  const right = createHash("sha256").update(supplied, "utf8").digest();
  return timingSafeEqual(left, right);
}

function mapConfigVersionRow(row: Record<string, unknown>): AgentInstructionVersion | null {
  const rawProfiles = parseJsonArray(row.model_profiles);
  const profiles: ModelProfile[] = [];
  for (const item of rawProfiles) {
    const parsed = modelProfileSchema.safeParse(item);
    if (parsed.success) profiles.push(parsed.data);
  }
  const candidate = {
    id: Number(row.id),
    versionNumber: Number(row.version_number),
    status: row.status,
    baseInstructions: String(row.base_instructions ?? ""),
    identityTone: String(row.identity_tone ?? ""),
    workshopHours: String(row.workshop_hours ?? ""),
    publicKnowledge: String(row.public_knowledge ?? ""),
    clarificationRules: String(row.clarification_rules ?? ""),
    escalationRules: String(row.escalation_rules ?? ""),
    modelProfileId: row.model_profile_id == null ? null : String(row.model_profile_id),
    modelProfiles: profiles.slice(0, 12),
    groupingWindowSeconds: clampInt(
      row.grouping_window_seconds,
      MESSAGING_LIMITS.minGroupingWindowSeconds,
      MESSAGING_LIMITS.maxGroupingWindowSeconds,
      MESSAGING_LIMITS.defaultGroupingWindowSeconds,
    ),
    maxConcurrency: clampInt(
      row.max_concurrency,
      MESSAGING_LIMITS.minMaxConcurrency,
      MESSAGING_LIMITS.maxMaxConcurrency,
      MESSAGING_LIMITS.defaultMaxConcurrency,
    ),
    aiTimeoutMs: clampInt(
      row.ai_timeout_ms,
      MESSAGING_LIMITS.minAiTimeoutMs,
      MESSAGING_LIMITS.maxAiTimeoutMs,
      MESSAGING_LIMITS.defaultAiTimeoutMs,
    ),
    proposalsPaused: Number(row.proposals_paused) === 1,
    compiledManifestHash: row.compiled_manifest_hash == null ? null : String(row.compiled_manifest_hash),
    publishedAt: row.published_at == null ? null : String(row.published_at),
    publishError: row.publish_error == null ? null : String(row.publish_error),
    createdByUserId: row.created_by_user_id == null ? null : Number(row.created_by_user_id),
    publishedByUserId: row.published_by_user_id == null ? null : Number(row.published_by_user_id),
    changeReason: String(row.change_reason ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
  const parsed = agentInstructionVersionSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function mapLearnedRuleRow(row: Record<string, unknown>): LearnedRule | null {
  const candidate = {
    id: Number(row.id),
    scope: row.scope,
    scopeValue: String(row.scope_value ?? ""),
    instructionText: String(row.instruction_text ?? ""),
    reason: String(row.reason ?? ""),
    synthesizedRule: String(row.synthesized_rule ?? ""),
    status: row.status,
    version: Number(row.version ?? 1),
    sourceConversationId: row.source_conversation_id == null ? null : Number(row.source_conversation_id),
    createdByUserId: row.created_by_user_id == null ? null : Number(row.created_by_user_id),
    createdByName: row.created_by_name == null ? null : String(row.created_by_name),
    activatedByUserId: row.activated_by_user_id == null ? null : Number(row.activated_by_user_id),
    activatedAt: row.activated_at == null ? null : String(row.activated_at),
    disabledByUserId: row.disabled_by_user_id == null ? null : Number(row.disabled_by_user_id),
    disabledAt: row.disabled_at == null ? null : String(row.disabled_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
  const parsed = learnedRuleSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export async function loadActiveRuntimeConfig(options?: {
  db?: MessagingDatabase;
  client?: PoolClient;
  activeConfigPort?: ActiveMessagingConfigPort | null;
}): Promise<ActiveRuntimeConfig> {
  const port = options?.activeConfigPort !== undefined
    ? options.activeConfigPort
    : getRegisteredActiveMessagingConfigPort();

  let activeVersion: AgentInstructionVersion | null = null;
  let activeRules: LearnedRule[] = [];

  if (port) {
    const result = await port.getActiveConfigForRuntime();
    activeVersion = result.activeVersion;
    activeRules = result.activeRules.filter((rule) => rule.status === "active").slice(0, 50);
  } else {
    const db = options?.db ?? getDatabase();
    const versionRow = options?.client
      ? (await options.client.query<Record<string, unknown>>(
        `SELECT * FROM customer_messaging_config_versions WHERE status = 'active' ORDER BY version_number DESC LIMIT 1`,
      )).rows[0] ?? null
      : await db.prepare(
        `SELECT * FROM customer_messaging_config_versions WHERE status = 'active' ORDER BY version_number DESC LIMIT 1`,
      ).first() as Record<string, unknown> | null;

    if (versionRow) {
      activeVersion = mapConfigVersionRow(versionRow);
    }

    const ruleRows = options?.client
      ? (await options.client.query<Record<string, unknown>>(
        `SELECT r.*, u.display_name AS created_by_name
         FROM customer_messaging_learned_rules r
         LEFT JOIN users u ON u.id = r.created_by_user_id
         WHERE r.status = 'active'
         ORDER BY r.id DESC
         LIMIT 50`,
      )).rows
      : (await db.prepare(
        `SELECT r.*, u.display_name AS created_by_name
         FROM customer_messaging_learned_rules r
         LEFT JOIN users u ON u.id = r.created_by_user_id
         WHERE r.status = 'active'
         ORDER BY r.id DESC
         LIMIT 50`,
      ).all()).results;

    for (const row of ruleRows) {
      const mapped = mapLearnedRuleRow(row);
      if (mapped) activeRules.push(mapped);
    }
  }

  const groupingWindowSeconds = clampInt(
    activeVersion?.groupingWindowSeconds,
    MESSAGING_LIMITS.minGroupingWindowSeconds,
    MESSAGING_LIMITS.maxGroupingWindowSeconds,
    MESSAGING_LIMITS.defaultGroupingWindowSeconds,
  );
  const maxConcurrency = clampInt(
    activeVersion?.maxConcurrency,
    MESSAGING_LIMITS.minMaxConcurrency,
    MESSAGING_LIMITS.maxMaxConcurrency,
    MESSAGING_LIMITS.defaultMaxConcurrency,
  );
  const aiTimeoutMs = clampInt(
    activeVersion?.aiTimeoutMs,
    MESSAGING_LIMITS.minAiTimeoutMs,
    MESSAGING_LIMITS.maxAiTimeoutMs,
    MESSAGING_LIMITS.defaultAiTimeoutMs,
  );
  const proposalsPaused = Boolean(activeVersion?.proposalsPaused);
  const modelProfileId = activeVersion?.modelProfileId ?? null;
  const selectedModelProfile = activeVersion && modelProfileId
    ? activeVersion.modelProfiles.find((profile) => profile.id === modelProfileId && profile.enabled) ?? null
    : null;

  return {
    activeVersion,
    activeRules,
    groupingWindowSeconds,
    maxConcurrency,
    aiTimeoutMs,
    proposalsPaused,
    modelProfileId,
    selectedModelProfile,
    instructionVersionId: activeVersion?.id ?? null,
    instructionVersionNumber: activeVersion?.versionNumber ?? null,
    instructionManifestHash: activeVersion?.compiledManifestHash ?? null,
  };
}
