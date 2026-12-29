import {
  normalizeCustomerPhone,
  type Conversation,
  type ReplyProposal,
} from "@/shared/customer-messaging/contracts";
import type {
  AssignedFilter,
  ConversationDraftEntry,
  ConversationStatusFilter,
  InboxUiPersistedState,
} from "./types";

export const INBOX_MIN_WIDTH = 300;
export const INBOX_MAX_WIDTH = 600;
export const INBOX_DEFAULT_WIDTH = 400;

const STORAGE_VERSION = "v1";
const STORAGE_KEY_PREFIX = `salvacel:customer-messaging:${STORAGE_VERSION}:actor:`;
const MAX_STORED_DRAFTS_PER_ACTOR = 60;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type ActorInboxSnapshot = {
  version: typeof STORAGE_VERSION;
  ui: InboxUiPersistedState;
  drafts: Record<string, ConversationDraftEntry>;
};

const memoryCache = new Map<number, ActorInboxSnapshot>();

export function clampInboxWidth(width: number | undefined): number {
  if (typeof width !== "number" || !Number.isFinite(width)) {
    return INBOX_DEFAULT_WIDTH;
  }
  return Math.min(INBOX_MAX_WIDTH, Math.max(INBOX_MIN_WIDTH, Math.round(width)));
}

export function createDefaultUiState(
  defaultFilter: ConversationStatusFilter = "all",
  defaultWidth?: number,
): InboxUiPersistedState {
  return {
    selectedConversationId: null,
    statusFilter: defaultFilter,
    assignedFilter: "all",
    searchQuery: "",
    panelWidth: clampInboxWidth(defaultWidth),
    mobilePane: "list",
  };
}

export function createEmptyDraft(
  conversationId: number,
  nowIso = new Date().toISOString(),
): ConversationDraftEntry {
  return {
    conversationId,
    text: "",
    mode: "manual",
    sourceProposalId: null,
    sourceProposalBaseRevision: null,
    humanEdited: false,
    staleReason: null,
    staleAtRevision: null,
    conflictNotice: null,
    conflictRequiresReview: false,
    guidanceText: "",
    selectedOrderId: null,
    pendingIdempotencyKey: null,
    pendingAttemptSignature: null,
    updatedAt: nowIso,
  };
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function storageKeyForActor(actorId: number): string {
  return `${STORAGE_KEY_PREFIX}${actorId}`;
}

function isValidStatusFilter(value: unknown): value is ConversationStatusFilter {
  return value === "all" || value === "open" || value === "pending_reply" || value === "resolved";
}

function isValidAssignedFilter(value: unknown): value is AssignedFilter {
  return value === "all" || value === "me" || value === "unassigned";
}

function sanitizeDraft(raw: unknown): ConversationDraftEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  const conversationId = Number(candidate.conversationId);
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return null;
  return {
    conversationId,
    text: typeof candidate.text === "string" ? candidate.text : "",
    mode: candidate.mode === "assisted" ? "assisted" : "manual",
    sourceProposalId:
      typeof candidate.sourceProposalId === "number" && Number.isSafeInteger(candidate.sourceProposalId)
        ? candidate.sourceProposalId
        : null,
    sourceProposalBaseRevision:
      typeof candidate.sourceProposalBaseRevision === "number" &&
      Number.isSafeInteger(candidate.sourceProposalBaseRevision)
        ? candidate.sourceProposalBaseRevision
        : null,
    humanEdited: Boolean(candidate.humanEdited),
    staleReason: typeof candidate.staleReason === "string" ? candidate.staleReason : null,
    staleAtRevision:
      typeof candidate.staleAtRevision === "number" && Number.isSafeInteger(candidate.staleAtRevision)
        ? candidate.staleAtRevision
        : null,
    conflictNotice: typeof candidate.conflictNotice === "string" ? candidate.conflictNotice : null,
    conflictRequiresReview: Boolean(candidate.conflictRequiresReview),
    guidanceText: typeof candidate.guidanceText === "string" ? candidate.guidanceText : "",
    selectedOrderId:
      typeof candidate.selectedOrderId === "number" && Number.isSafeInteger(candidate.selectedOrderId)
        ? candidate.selectedOrderId
        : null,
    pendingIdempotencyKey:
      typeof candidate.pendingIdempotencyKey === "string" ? candidate.pendingIdempotencyKey : null,
    pendingAttemptSignature:
      typeof candidate.pendingAttemptSignature === "string" ? candidate.pendingAttemptSignature : null,
    updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : new Date().toISOString(),
  };
}

function sanitizeSnapshot(
  raw: unknown,
  defaultFilter: ConversationStatusFilter,
  defaultWidth?: number,
): ActorInboxSnapshot {
  const fallback: ActorInboxSnapshot = {
    version: STORAGE_VERSION,
    ui: createDefaultUiState(defaultFilter, defaultWidth),
    drafts: {},
  };
  if (!raw || typeof raw !== "object") return fallback;
  const parsed = raw as Record<string, unknown>;
  if (parsed.version !== STORAGE_VERSION) return fallback;

  const uiRaw = (parsed.ui && typeof parsed.ui === "object" ? parsed.ui : {}) as Record<string, unknown>;
  const ui: InboxUiPersistedState = {
    selectedConversationId:
      typeof uiRaw.selectedConversationId === "number" && Number.isSafeInteger(uiRaw.selectedConversationId)
        ? uiRaw.selectedConversationId
        : null,
    statusFilter: isValidStatusFilter(uiRaw.statusFilter) ? uiRaw.statusFilter : defaultFilter,
    assignedFilter: isValidAssignedFilter(uiRaw.assignedFilter) ? uiRaw.assignedFilter : "all",
    searchQuery: typeof uiRaw.searchQuery === "string" ? uiRaw.searchQuery.slice(0, 120) : "",
    panelWidth: clampInboxWidth(
      typeof uiRaw.panelWidth === "number" ? uiRaw.panelWidth : defaultWidth,
    ),
    mobilePane: uiRaw.mobilePane === "thread" ? "thread" : "list",
  };

  const drafts: Record<string, ConversationDraftEntry> = {};
  if (parsed.drafts && typeof parsed.drafts === "object") {
    for (const [key, value] of Object.entries(parsed.drafts as Record<string, unknown>)) {
      const clean = sanitizeDraft(value);
      if (clean) {
        drafts[key] = clean;
      }
    }
  }

  return { version: STORAGE_VERSION, ui, drafts };
}

function pruneDrafts(
  drafts: Record<string, ConversationDraftEntry>,
): Record<string, ConversationDraftEntry> {
  const entries = Object.entries(drafts);
  if (entries.length <= MAX_STORED_DRAFTS_PER_ACTOR) return drafts;
  entries.sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt));
  return Object.fromEntries(entries.slice(0, MAX_STORED_DRAFTS_PER_ACTOR));
}

function persistSnapshot(
  actorId: number,
  snapshot: ActorInboxSnapshot,
  storage?: StorageLike | null,
): void {
  const normalized: ActorInboxSnapshot = {
    ...snapshot,
    drafts: pruneDrafts(snapshot.drafts),
  };
  memoryCache.set(actorId, normalized);
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    target.setItem(storageKeyForActor(actorId), JSON.stringify(normalized));
  } catch {
    // Graceful degradation when sessionStorage is restricted or full; memoryCache remains authoritative.
  }
}

export function loadActorInboxSnapshot(
  actorId: number,
  options?: {
    defaultFilter?: ConversationStatusFilter;
    defaultWidth?: number;
    storage?: StorageLike | null;
  },
): ActorInboxSnapshot {
  const defaultFilter = options?.defaultFilter ?? "all";
  const defaultWidth = options?.defaultWidth;
  const cached = memoryCache.get(actorId);
  const target = options?.storage === undefined ? getDefaultStorage() : options.storage;

  if (target) {
    try {
      const rawText = target.getItem(storageKeyForActor(actorId));
      if (rawText) {
        const parsed = JSON.parse(rawText) as unknown;
        const clean = sanitizeSnapshot(parsed, defaultFilter, defaultWidth);
        memoryCache.set(actorId, clean);
        return clean;
      }
    } catch {
      // Ignore corrupt sessionStorage entry and fall back to memory or defaults.
    }
  }

  if (cached) {
    return cached;
  }

  const initial: ActorInboxSnapshot = {
    version: STORAGE_VERSION,
    ui: createDefaultUiState(defaultFilter, defaultWidth),
    drafts: {},
  };
  memoryCache.set(actorId, initial);
  return initial;
}

export function saveInboxUiState(
  actorId: number,
  patch: Partial<InboxUiPersistedState>,
  storage?: StorageLike | null,
): InboxUiPersistedState {
  const current = loadActorInboxSnapshot(actorId, { storage });
  const nextUi: InboxUiPersistedState = {
    ...current.ui,
    ...patch,
    panelWidth: clampInboxWidth(patch.panelWidth ?? current.ui.panelWidth),
  };
  persistSnapshot(actorId, { ...current, ui: nextUi }, storage);
  return nextUi;
}

export function getConversationDraft(
  actorId: number,
  conversationId: number,
  storage?: StorageLike | null,
): ConversationDraftEntry | null {
  const snapshot = loadActorInboxSnapshot(actorId, { storage });
  return snapshot.drafts[String(conversationId)] ?? null;
}

export function saveConversationDraft(
  actorId: number,
  draft: ConversationDraftEntry,
  storage?: StorageLike | null,
): ConversationDraftEntry {
  const current = loadActorInboxSnapshot(actorId, { storage });
  const nextDraft: ConversationDraftEntry = {
    ...draft,
    updatedAt: draft.updatedAt || new Date().toISOString(),
  };
  persistSnapshot(
    actorId,
    {
      ...current,
      drafts: {
        ...current.drafts,
        [String(draft.conversationId)]: nextDraft,
      },
    },
    storage,
  );
  return nextDraft;
}

export function clearConversationDraft(
  actorId: number,
  conversationId: number,
  storage?: StorageLike | null,
): void {
  const current = loadActorInboxSnapshot(actorId, { storage });
  if (!(String(conversationId) in current.drafts)) return;
  const nextDrafts = { ...current.drafts };
  delete nextDrafts[String(conversationId)];
  persistSnapshot(actorId, { ...current, drafts: nextDrafts }, storage);
}

export function resetInboxStoreForTests(actorId?: number, storage?: StorageLike | null): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (typeof actorId === "number") {
    memoryCache.delete(actorId);
    try {
      target?.removeItem(storageKeyForActor(actorId));
    } catch {
      // ignore
    }
    return;
  }
  for (const id of memoryCache.keys()) {
    try {
      target?.removeItem(storageKeyForActor(id));
    } catch {
      // ignore
    }
  }
  memoryCache.clear();
}

export function computeAttemptSignature(input: {
  conversationId: number;
  expectedRevision: number;
  proposalId: number | null;
  recipientPhone: string;
  finalText: string;
}): string {
  const phoneNorm = normalizeCustomerPhone(input.recipientPhone) || input.recipientPhone.trim();
  return [
    String(input.conversationId),
    String(input.expectedRevision),
    input.proposalId === null ? "manual" : `p${input.proposalId}`,
    phoneNorm,
    input.finalText.trim(),
  ].join("|");
}

function generateEntropyToken(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function resolveStableIdempotencyKey(input: {
  existingDraft: ConversationDraftEntry | null;
  actorId: number;
  conversationId: number;
  expectedRevision: number;
  proposalId: number | null;
  recipientPhone: string;
  finalText: string;
}): { idempotencyKey: string; attemptSignature: string; reused: boolean } {
  const attemptSignature = computeAttemptSignature({
    conversationId: input.conversationId,
    expectedRevision: input.expectedRevision,
    proposalId: input.proposalId,
    recipientPhone: input.recipientPhone,
    finalText: input.finalText,
  });

  if (
    input.existingDraft?.pendingIdempotencyKey &&
    input.existingDraft.pendingAttemptSignature === attemptSignature
  ) {
    return {
      idempotencyKey: input.existingDraft.pendingIdempotencyKey,
      attemptSignature,
      reused: true,
    };
  }

  const rawKey = `inbox-a${input.actorId}-c${input.conversationId}-r${input.expectedRevision}-${generateEntropyToken()}`;
  return {
    idempotencyKey: rawKey.slice(0, 160),
    attemptSignature,
    reused: false,
  };
}

/**
 * Reconciles a persisted human draft with newly loaded conversation/proposal state.
 * Invariant: NEVER erases or overwrites `existingDraft.text` when `existingDraft.humanEdited` is true.
 */
export function reconcileDraftWithThread(input: {
  existingDraft: ConversationDraftEntry | null;
  conversation: Conversation;
  activeProposal: ReplyProposal | null;
  previousSeenRevision: number | null;
  nowIso?: string;
}): ConversationDraftEntry {
  const { existingDraft, conversation, activeProposal, previousSeenRevision } = input;
  const nowIso = input.nowIso ?? new Date().toISOString();
  const base = existingDraft ?? createEmptyDraft(conversation.id, nowIso);

  const revisionAdvanced =
    (previousSeenRevision !== null && conversation.revision > previousSeenRevision) ||
    (base.sourceProposalBaseRevision !== null &&
      conversation.revision > base.sourceProposalBaseRevision);

  const proposalIsCurrentReady =
    activeProposal !== null &&
    (activeProposal.status === "ready" || activeProposal.status === "needs_clarification") &&
    activeProposal.baseRevision === conversation.revision;

  const proposalIsStale =
    activeProposal !== null &&
    (activeProposal.status === "stale" || activeProposal.baseRevision < conversation.revision);

  // Case 1: Human has actively edited non-empty text -> NEVER overwrite their text.
  if (base.humanEdited && base.text.trim().length > 0) {
    let staleReason = base.staleReason;
    let staleAtRevision = base.staleAtRevision;
    let sourceProposalId = base.sourceProposalId;
    const sourceProposalBaseRevision = base.sourceProposalBaseRevision;

    if (revisionAdvanced || proposalIsStale) {
      staleReason =
        "Llegó un mensaje o actualización nueva mientras editabas. Revisa el hilo antes de enviar; tu borrador se conservó intacto.";
      staleAtRevision = conversation.revision;
      if (
        sourceProposalBaseRevision !== null &&
        sourceProposalBaseRevision !== conversation.revision
      ) {
        sourceProposalId = null;
      }
    }

    // If the proposal we originally based our edit on was discarded or failed, switch to manual mode while keeping human text.
    if (
      sourceProposalId !== null &&
      (!activeProposal ||
        activeProposal.id !== sourceProposalId ||
        activeProposal.status === "discarded" ||
        activeProposal.status === "stale" ||
        activeProposal.status === "failed")
    ) {
      sourceProposalId = null;
    }

    return {
      ...base,
      conversationId: conversation.id,
      mode: sourceProposalId !== null ? "assisted" : "manual",
      sourceProposalId,
      sourceProposalBaseRevision:
        sourceProposalId !== null ? sourceProposalBaseRevision : base.sourceProposalBaseRevision,
      staleReason,
      staleAtRevision,
      updatedAt: nowIso,
    };
  }

  // Case 2: No human edits yet -> adopt current ready/clarification proposal if available.
  if (proposalIsCurrentReady && activeProposal) {
    return {
      ...base,
      conversationId: conversation.id,
      text: activeProposal.draftText,
      mode: "assisted",
      sourceProposalId: activeProposal.id,
      sourceProposalBaseRevision: activeProposal.baseRevision,
      humanEdited: false,
      staleReason: null,
      staleAtRevision: null,
      pendingIdempotencyKey: null,
      pendingAttemptSignature: null,
      updatedAt: nowIso,
    };
  }

  // Case 3: Proposal is stale and operator hasn't edited -> keep visible text if any, flag stale clearly.
  if (proposalIsStale && activeProposal) {
    return {
      ...base,
      conversationId: conversation.id,
      text: base.text || activeProposal.draftText,
      mode: "manual",
      sourceProposalId: null,
      sourceProposalBaseRevision: activeProposal.baseRevision,
      humanEdited: false,
      staleReason:
        "La propuesta anterior quedó pendiente de revisión por actividad nueva en la conversación.",
      staleAtRevision: conversation.revision,
      updatedAt: nowIso,
    };
  }

  // Case 4: No ready proposal (discarded, failed, analyzing, queued, paused, or none).
  // Keep empty text (or untouched state), never lose guidanceText or selectedOrderId.
  return {
    ...base,
    conversationId: conversation.id,
    text: base.humanEdited ? base.text : "",
    mode: "manual",
    sourceProposalId: null,
    sourceProposalBaseRevision: null,
    staleReason: base.humanEdited ? base.staleReason : null,
    staleAtRevision: base.humanEdited ? base.staleAtRevision : null,
    updatedAt: nowIso,
  };
}
