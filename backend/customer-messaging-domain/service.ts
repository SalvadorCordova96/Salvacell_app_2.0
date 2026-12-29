import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { getDatabase } from "@/db";
import { validateAndSanitizeProposalOutput } from "@/backend/agent/customer-messaging";
import type { WorkshopActor } from "@/backend/http/auth";
import { canReadData } from "@/shared/access";
import {
  MESSAGING_LIMITS,
  agentProposalCallbackSchema,
  approveAndSendRequestSchema,
  approveAndSendResponseSchema,
  approvedSendIntentSchema,
  assignConversationRequestSchema,
  authorizedOrderReferenceSchema,
  channelSendResultSchema,
  channelStatusSchema,
  confirmCustomerRequestSchema,
  conversationEventSchema,
  conversationEventsPageSchema,
  conversationEventsQuerySchema,
  conversationListPageSchema,
  conversationListQuerySchema,
  conversationMessagesPageSchema,
  conversationSchema,
  messageSchema,
  messagesPageQuerySchema,
  normalizeCustomerPhone,
  normalizedChannelEventSchema,
  replyProposalSchema,
  requestProposalSchema,
  resolveConversationRequestSchema,
  type AgentProposalCallback,
  type ApproveAndSendRequest,
  type ApproveAndSendResponse,
  type AssignConversationRequest,
  type AuthorizedOrderReference,
  type ChannelPort,
  type ChannelSendResult,
  type ChannelStatus,
  type ConfirmCustomerRequest,
  type Conversation,
  type ConversationEvent,
  type ConversationEventType,
  type ConversationEventsPage,
  type ConversationListPage,
  type ConversationMessagesPage,
  type CustomerCandidate,
  type DeliveryState,
  type IdentityStatus,
  type Message,
  type NormalizedChannelEvent,
  type ProposalStatus,
  type ReplyProposal,
  type RequestProposalInput,
  type ResolveConversationRequest,
} from "@/shared/customer-messaging/contracts";
import {
  createUnconfiguredChannelPort,
  getRegisteredChannelPort,
  type ActiveMessagingConfigPort,
  type DomainIngressPort,
} from "@/shared/customer-messaging/ports";
import {
  createDomainContextPort,
  loadAuthorizedOrdersForConfirmedCustomer,
} from "./context-port";
import { CustomerMessagingDomainError, isPgUniqueViolation } from "./errors";
import {
  buildMessagePreview,
  classifyPhoneCandidates,
  decodeCursorPayload,
  encodeCursorPayload,
  hashFilterParts,
  loadActiveRuntimeConfig,
  parseAttachments,
  parseJsonArray,
  parseJsonObject,
  parsePositiveIntIds,
  resolveDeliveryReceiptTransition,
  type MessagingDatabase,
  type OutboundJobState,
} from "./helpers";

export interface CustomerMessagingServiceDeps {
  db?: MessagingDatabase;
  channelPort?: ChannelPort | null;
  activeConfigPort?: ActiveMessagingConfigPort | null;
  now?: () => Date;
}

export interface DispatchOutboundJobResult {
  jobId: number;
  messageId: number;
  conversationId: number;
  dispatched: boolean;
  deliveryState: DeliveryState;
  reconcileRequired: boolean;
  externalMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const ACTIVE_PROPOSAL_STATUSES_FOR_UI = new Set<ProposalStatus>([
  "queued",
  "analyzing",
  "ready",
  "needs_clarification",
  "stale",
  "failed",
]);

const PENDING_PROPOSAL_STATUSES = new Set<ProposalStatus>([
  "queued",
  "analyzing",
  "ready",
  "needs_clarification",
]);

function nowIso(deps?: CustomerMessagingServiceDeps): string {
  return (deps?.now ? deps.now() : new Date()).toISOString();
}

function resolveChannelPort(deps?: CustomerMessagingServiceDeps): ChannelPort {
  if (deps?.channelPort !== undefined && deps.channelPort !== null) {
    return deps.channelPort;
  }
  return getRegisteredChannelPort() ?? createUnconfiguredChannelPort();
}

function escapeIlike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

async function emitConversationEvent(
  client: PoolClient,
  input: {
    conversationId: number | null;
    eventType: ConversationEventType;
    conversationRevision: number | null;
    payload: Record<string, unknown>;
    now: string;
  },
): Promise<number> {
  const result = await client.query<{ seq: number }>(
    `INSERT INTO customer_conversation_events
       (conversation_id, event_type, conversation_revision, payload, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING seq`,
    [
      input.conversationId,
      input.eventType,
      input.conversationRevision,
      JSON.stringify(input.payload),
      input.now,
    ],
  );
  return Number(result.rows[0].seq);
}

async function recordAuditLog(
  client: PoolClient,
  input: {
    entity: string;
    entityId: number | null;
    action: string;
    detail: string;
    actorUserId: number | null;
    now: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (entity, entity_id, action, detail, created_at, actor_user_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.entity, input.entityId, input.action, input.detail.slice(0, 500), input.now, input.actorUserId],
  );
}

async function ensureMessagingAccount(
  client: PoolClient,
  accountKey: string,
  channel: "whatsapp",
  now: string,
): Promise<{ id: number; accountKey: string }> {
  const existing = await client.query<{ id: number; account_key: string }>(
    `SELECT id, account_key FROM customer_messaging_accounts WHERE account_key = $1`,
    [accountKey],
  );
  if (existing.rows[0]) {
    return { id: Number(existing.rows[0].id), accountKey: String(existing.rows[0].account_key) };
  }
  const inserted = await client.query<{ id: number; account_key: string }>(
    `INSERT INTO customer_messaging_accounts
       (account_key, channel, display_name, status, last_event_at, created_at, updated_at)
     VALUES ($1, $2, $3, 'disconnected', $4, $4, $4)
     ON CONFLICT (account_key) DO UPDATE SET updated_at = EXCLUDED.updated_at
     RETURNING id, account_key`,
    [accountKey, channel, `WhatsApp ${accountKey}`.slice(0, 80), now],
  );
  return { id: Number(inserted.rows[0].id), accountKey: String(inserted.rows[0].account_key) };
}

export async function findMatchingCustomerIdsByPhone(
  client: PoolClient,
  normalizedPhone: string,
): Promise<number[]> {
  if (!normalizedPhone || normalizedPhone.length < 7) return [];
  const rows = await client.query<{ id: number; phone: string; phone_additional: string }>(
    `SELECT id, phone, phone_additional
     FROM customers
     WHERE RIGHT(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = $1
        OR RIGHT(regexp_replace(phone_additional, '[^0-9]', '', 'g'), 10) = $1
     ORDER BY id ASC
     LIMIT 50`,
    [normalizedPhone],
  );

  const matchedIds: number[] = [];
  for (const row of rows.rows) {
    const primary = normalizeCustomerPhone(String(row.phone ?? ""));
    const secondary = normalizeCustomerPhone(String(row.phone_additional ?? ""));
    if (primary === normalizedPhone || secondary === normalizedPhone) {
      matchedIds.push(Number(row.id));
      if (matchedIds.length >= 20) break;
    }
  }
  return matchedIds;
}

async function markProposalsStaleBeforeRevision(
  client: PoolClient,
  conversationId: number,
  newRevision: number,
  now: string,
  excludeProposalId?: number | null,
): Promise<number[]> {
  const result = await client.query<{ id: number }>(
    `UPDATE customer_reply_proposals
     SET status = 'stale',
         lease_token = NULL,
         finished_at = COALESCE(finished_at, $1),
         updated_at = $1
     WHERE conversation_id = $2
       AND base_revision < $3
       AND status IN ('queued', 'analyzing', 'ready', 'needs_clarification')
       AND ($4::integer IS NULL OR id <> $4)
     RETURNING id`,
    [now, conversationId, newRevision, excludeProposalId ?? null],
  );
  return result.rows.map((row) => Number(row.id));
}

function mapMessageRow(row: Record<string, unknown>): Message {
  return messageSchema.parse({
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    accountId: Number(row.account_id),
    externalMessageId: row.external_message_id == null ? null : String(row.external_message_id),
    direction: row.direction,
    origin: row.origin,
    bodyText: String(row.body_text ?? ""),
    attachments: parseAttachments(row.attachments),
    deliveryState: row.delivery_state,
    actorUserId: row.actor_user_id == null ? null : Number(row.actor_user_id),
    actorDisplayName: row.actor_display_name == null ? null : String(row.actor_display_name),
    proposalId: row.proposal_id == null ? null : Number(row.proposal_id),
    idempotencyKey: row.idempotency_key == null ? null : String(row.idempotency_key),
    reconcileRequired: Number(row.reconcile_required) === 1,
    errorCode: row.error_code == null ? null : String(row.error_code),
    errorMessage: row.error_message == null ? null : String(row.error_message),
    occurredAt: String(row.occurred_at),
    createdAt: String(row.created_at),
  });
}

function mapProposalRow(row: Record<string, unknown>, includeAuthorizedReferences: boolean): ReplyProposal {
  const doubts = parseJsonArray(row.doubts)
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.slice(0, 300))
    .slice(0, 10);

  const authorizedReferences: AuthorizedOrderReference[] = [];
  if (includeAuthorizedReferences) {
    for (const item of parseJsonArray(row.authorized_references)) {
      const parsed = authorizedOrderReferenceSchema.safeParse(item);
      if (parsed.success) {
        authorizedReferences.push(parsed.data);
        if (authorizedReferences.length >= 20) break;
      }
    }
  }

  return replyProposalSchema.parse({
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    baseRevision: Number(row.base_revision),
    runId: String(row.run_id),
    status: row.status,
    draftText: String(row.draft_text ?? ""),
    explanation: String(row.explanation ?? ""),
    doubts,
    authorizedReferences,
    sourceMessageIds: parsePositiveIntIds(row.source_message_ids, 30),
    instructionVersionId: row.instruction_version_id == null ? null : Number(row.instruction_version_id),
    modelProfileId: row.model_profile_id == null ? null : String(row.model_profile_id),
    errorCode: row.error_code == null ? null : String(row.error_code),
    errorMessage: row.error_message == null ? null : String(row.error_message),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  });
}

async function hydrateConversations(
  client: PoolClient,
  rows: Record<string, unknown>[],
  permissions: readonly string[],
): Promise<Conversation[]> {
  if (rows.length === 0) return [];

  const canReadCustomers = canReadData("customers", permissions);
  const canReadOrders = canReadData("orders", permissions);

  const conversationIds = rows.map((row) => Number(row.id));
  const candidateIdSet = new Set<number>();
  if (canReadCustomers) {
    for (const row of rows) {
      for (const id of parsePositiveIntIds(row.candidate_customer_ids, 20)) {
        candidateIdSet.add(id);
      }
      if (row.identity_status === "confirmed" && row.customer_id != null) {
        candidateIdSet.add(Number(row.customer_id));
      }
    }
  }

  const candidateById = new Map<number, CustomerCandidate>();
  if (canReadCustomers && candidateIdSet.size > 0) {
    const candidateIds = [...candidateIdSet];
    const customerRows = await client.query<Record<string, unknown>>(
      `SELECT
         c.id,
         c.first_name,
         c.last_name,
         c.phone,
         c.phone_additional,
         ${canReadOrders
           ? `(SELECT COUNT(*)::integer FROM orders o WHERE o.customer_id = c.id AND o.status NOT IN ('entregada', 'cancelada'))`
           : `0::integer`} AS open_orders_count
       FROM customers c
       WHERE c.id = ANY($1::integer[])`,
      [candidateIds],
    );
    for (const row of customerRows.rows) {
      const id = Number(row.id);
      const displayName = `${String(row.first_name ?? "").trim()} ${String(row.last_name ?? "").trim()}`.trim() || `Cliente #${id}`;
      candidateById.set(id, {
        customerId: id,
        displayName: displayName.slice(0, 200),
        phone: String(row.phone ?? "").slice(0, 64),
        phoneAdditional: String(row.phone_additional ?? "").slice(0, 64),
        openOrdersCount: Math.max(0, Number(row.open_orders_count ?? 0)),
      });
    }
  }

  const latestProposals = await client.query<{
    conversation_id: number;
    status: ProposalStatus;
    base_revision: number;
  }>(
    `SELECT DISTINCT ON (conversation_id)
       conversation_id, status, base_revision
     FROM customer_reply_proposals
     WHERE conversation_id = ANY($1::integer[])
     ORDER BY conversation_id, id DESC`,
    [conversationIds],
  );
  const latestProposalByConv = new Map<number, { status: ProposalStatus; baseRevision: number }>();
  for (const row of latestProposals.rows) {
    latestProposalByConv.set(Number(row.conversation_id), {
      status: row.status,
      baseRevision: Number(row.base_revision),
    });
  }

  const reconcileRows = await client.query<{ conversation_id: number }>(
    `SELECT DISTINCT conversation_id FROM customer_messages
       WHERE conversation_id = ANY($1::integer[]) AND reconcile_required = 1
     UNION
     SELECT DISTINCT conversation_id FROM customer_outbound_jobs
       WHERE conversation_id = ANY($1::integer[]) AND reconcile_required = 1`,
    [conversationIds],
  );
  const reconcileSet = new Set(reconcileRows.rows.map((row) => Number(row.conversation_id)));

  return rows.map((row) => {
    const convId = Number(row.id);
    const identityStatus = String(row.identity_status) as IdentityStatus;
    const confirmed = identityStatus === "confirmed" && row.customer_id != null;
    const confirmedCustomerId = confirmed ? Number(row.customer_id) : null;
    const rawCandidateIds = parsePositiveIntIds(row.candidate_customer_ids, 20);

    const candidates: CustomerCandidate[] = canReadCustomers
      ? rawCandidateIds
        .map((id) => candidateById.get(id))
        .filter((item): item is CustomerCandidate => Boolean(item))
      : [];

    const confirmedCustomerName = confirmed && confirmedCustomerId !== null && canReadCustomers
      ? (candidateById.get(confirmedCustomerId)?.displayName
        ?? (`${String(row.customer_first_name ?? "").trim()} ${String(row.customer_last_name ?? "").trim()}`.trim() || null))
      : null;

    const latestProposal = latestProposalByConv.get(convId) ?? null;
    const revision = Number(row.revision);
    const activeProposalStatus: ProposalStatus | null = latestProposal && ACTIVE_PROPOSAL_STATUSES_FOR_UI.has(latestProposal.status)
      ? latestProposal.status
      : null;
    const hasPendingProposal = Boolean(
      latestProposal
      && PENDING_PROPOSAL_STATUSES.has(latestProposal.status)
      && latestProposal.baseRevision === revision,
    );

    return conversationSchema.parse({
      id: convId,
      accountId: Number(row.account_id),
      accountKey: String(row.account_key),
      channel: "whatsapp",
      externalChatId: String(row.external_chat_id),
      contactPhoneRaw: String(row.contact_phone_raw ?? ""),
      contactPhoneNormalized: String(row.contact_phone_normalized ?? ""),
      contactDisplayName: String(row.contact_display_name ?? ""),
      customerId: confirmedCustomerId,
      customerName: confirmedCustomerName,
      identityStatus,
      candidates,
      status: row.status,
      assignedUserId: row.assigned_user_id == null ? null : Number(row.assigned_user_id),
      assignedDisplayName: row.assigned_display_name == null ? null : String(row.assigned_display_name),
      unreadCount: Number(row.unread_count ?? 0),
      revision,
      lastMessageAt: row.last_message_at == null ? null : String(row.last_message_at),
      lastMessagePreview: String(row.last_message_preview ?? ""),
      lastInboundAt: row.last_inbound_at == null ? null : String(row.last_inbound_at),
      hasPendingProposal,
      activeProposalStatus,
      hasReconciliationPending: reconcileSet.has(convId),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    });
  });
}

async function loadSingleHydratedConversation(
  client: PoolClient,
  conversationId: number,
  permissions: readonly string[],
): Promise<Conversation | null> {
  const result = await client.query<Record<string, unknown>>(
    `SELECT
       c.*,
       a.account_key,
       u.display_name AS assigned_display_name,
       cust.first_name AS customer_first_name,
       cust.last_name AS customer_last_name
     FROM customer_conversations c
     JOIN customer_messaging_accounts a ON a.id = c.account_id
     LEFT JOIN users u ON u.id = c.assigned_user_id
     LEFT JOIN customers cust ON cust.id = c.customer_id
     WHERE c.id = $1`,
    [conversationId],
  );
  if (!result.rows[0]) return null;
  const hydrated = await hydrateConversations(client, result.rows, permissions);
  return hydrated[0] ?? null;
}

async function loadGlobalCounters(client: PoolClient): Promise<{ pendingCount: number; unreadCount: number }> {
  const counters = await client.query<{ pending_count: number; unread_count: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'pending_reply')::integer AS pending_count,
       COALESCE(SUM(unread_count), 0)::integer AS unread_count
     FROM customer_conversations`,
  );
  return {
    pendingCount: Math.max(0, Number(counters.rows[0]?.pending_count ?? 0)),
    unreadCount: Math.max(0, Number(counters.rows[0]?.unread_count ?? 0)),
  };
}

// ---------------------------------------------------------------------------
// 1. DomainIngressPort: ingestNormalizedEvent
// ---------------------------------------------------------------------------

export async function ingestNormalizedEvent(
  rawEvent: NormalizedChannelEvent,
  deps: CustomerMessagingServiceDeps = {},
): Promise<{
  deduplicated: boolean;
  conversationId: number | null;
  messageId: number | null;
  revision: number | null;
}> {
  const parsed = normalizedChannelEventSchema.safeParse(rawEvent);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError(
      "VALIDATION_ERROR",
      "El evento normalizado del canal no cumple el contrato.",
      { details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) } },
    );
  }
  const event = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  if (event.type === "connection_state") {
    return db.transaction(async (client: PoolClient) => {
      const account = await ensureMessagingAccount(client, event.accountKey, event.channel, now);
      await client.query(
        `UPDATE customer_messaging_accounts
         SET status = $1,
             phone_e164 = COALESCE($2, phone_e164),
             last_event_at = $3,
             updated_at = $4
         WHERE id = $5`,
        [event.state, event.connectedPhone ?? null, event.occurredAt, now, account.id],
      );
      await emitConversationEvent(client, {
        conversationId: null,
        eventType: "channel_status_updated",
        conversationRevision: null,
        payload: {
          accountKey: event.accountKey,
          state: event.state,
          connectedPhone: event.connectedPhone ?? null,
          reason: event.reason ?? null,
          occurredAt: event.occurredAt,
        },
        now,
      });
      return { deduplicated: false, conversationId: null, messageId: null, revision: null };
    });
  }

  if (event.type === "delivery_receipt") {
    return db.transaction(async (client: PoolClient) => {
      const account = await ensureMessagingAccount(client, event.accountKey, event.channel, now);
      await client.query(
        `UPDATE customer_messaging_accounts SET last_event_at = $1, updated_at = $2 WHERE id = $3`,
        [event.occurredAt, now, account.id],
      );

      const msgResult = await client.query<Record<string, unknown>>(
        `SELECT m.*, c.revision AS conv_revision
         FROM customer_messages m
         JOIN customer_conversations c ON c.id = m.conversation_id
         WHERE m.account_id = $1 AND m.external_message_id = $2
         FOR UPDATE OF m`,
        [account.id, event.externalMessageId],
      );

      const jobResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM customer_outbound_jobs
         WHERE account_id = $1 AND external_message_id = $2
         FOR UPDATE`,
        [account.id, event.externalMessageId],
      );

      const msgRow = msgResult.rows[0] ?? null;
      const jobRow = jobResult.rows[0] ?? null;

      if (!msgRow && !jobRow) {
        return { deduplicated: true, conversationId: null, messageId: null, revision: null };
      }

      const conversationId = Number(msgRow?.conversation_id ?? jobRow?.conversation_id);
      const messageId = Number(msgRow?.id ?? jobRow?.message_id);
      const convRevision = msgRow?.conv_revision != null
        ? Number(msgRow.conv_revision)
        : Number(
          (await client.query<{ revision: number }>(
            `SELECT revision FROM customer_conversations WHERE id = $1`,
            [conversationId],
          )).rows[0]?.revision ?? 0,
        );

      let applied = false;
      let reconciled = false;
      let finalState: DeliveryState = (msgRow?.delivery_state ?? jobRow?.state ?? event.state) as DeliveryState;
      const previousState = finalState;
      const receiptRecord = {
        state: event.state,
        occurredAt: event.occurredAt,
        errorCode: event.errorCode ?? null,
        errorMessage: event.errorMessage ?? null,
        receivedAt: now,
      };

      if (msgRow) {
        const currentMsgState = String(msgRow.delivery_state) as DeliveryState;
        const transition = resolveDeliveryReceiptTransition(currentMsgState, event.state);
        if (transition.apply) {
          applied = true;
          reconciled = reconciled || transition.reconciled;
          finalState = transition.nextState as DeliveryState;
          await client.query(
            `UPDATE customer_messages
             SET delivery_state = $1::text,
                 reconcile_required = 0,
                 error_code = CASE WHEN $1::text = 'failed' THEN COALESCE($2::text, error_code) ELSE NULL END,
                 error_message = CASE WHEN $1::text = 'failed' THEN COALESCE($3::text, error_message) ELSE NULL END,
                 provider_receipt = $4::jsonb,
                 updated_at = $5
             WHERE id = $6`,
            [
              transition.nextState,
              event.errorCode ?? null,
              event.errorMessage ?? null,
              JSON.stringify(receiptRecord),
              now,
              Number(msgRow.id),
            ],
          );
        } else if (Number(msgRow.reconcile_required) === 1 && currentMsgState === event.state) {
          applied = true;
          reconciled = true;
          await client.query(
            `UPDATE customer_messages
             SET reconcile_required = 0, provider_receipt = $1::jsonb, updated_at = $2
             WHERE id = $3`,
            [JSON.stringify(receiptRecord), now, Number(msgRow.id)],
          );
        }
      }

      if (jobRow) {
        const currentJobState = String(jobRow.state) as OutboundJobState;
        const transition = resolveDeliveryReceiptTransition(currentJobState, event.state);
        if (transition.apply) {
          applied = true;
          reconciled = reconciled || transition.reconciled;
          finalState = transition.nextState as DeliveryState;
          await client.query(
            `UPDATE customer_outbound_jobs
             SET state = $1::text,
                 reconcile_required = 0,
                 lease_token = NULL,
                 last_error_code = CASE WHEN $1::text = 'failed' THEN COALESCE($2::text, last_error_code) ELSE NULL END,
                 last_error_message = CASE WHEN $1::text = 'failed' THEN COALESCE($3::text, last_error_message) ELSE NULL END,
                 updated_at = $4
             WHERE id = $5`,
            [
              transition.nextState,
              event.errorCode ?? null,
              event.errorMessage ?? null,
              now,
              Number(jobRow.id),
            ],
          );
        } else if (Number(jobRow.reconcile_required) === 1 && currentJobState === event.state) {
          applied = true;
          reconciled = true;
          await client.query(
            `UPDATE customer_outbound_jobs
             SET reconcile_required = 0, lease_token = NULL, updated_at = $1
             WHERE id = $2`,
            [now, Number(jobRow.id)],
          );
        }
      }

      if (!applied) {
        return { deduplicated: true, conversationId, messageId, revision: convRevision };
      }

      await emitConversationEvent(client, {
        conversationId,
        eventType: "delivery_updated",
        conversationRevision: convRevision,
        payload: {
          messageId,
          outboundJobId: jobRow ? Number(jobRow.id) : null,
          externalMessageId: event.externalMessageId,
          previousState,
          deliveryState: finalState,
          reconciled,
        },
        now,
      });

      return { deduplicated: false, conversationId, messageId, revision: convRevision };
    });
  }

  // message_received or outbound_sync
  const activeConfig = await loadActiveRuntimeConfig({
    db,
    activeConfigPort: deps.activeConfigPort,
  });

  return db.transaction(async (client: PoolClient) => {
    const account = await ensureMessagingAccount(client, event.accountKey, event.channel, now);
    await client.query(
      `UPDATE customer_messaging_accounts SET last_event_at = $1, updated_at = $2 WHERE id = $3`,
      [event.occurredAt, now, account.id],
    );

    // Fast idempotency check before mutating conversation state.
    const existingMsg = await client.query<{
      id: number;
      conversation_id: number;
      delivery_state: DeliveryState;
      reconcile_required: number;
    }>(
      `SELECT id, conversation_id, delivery_state, reconcile_required
       FROM customer_messages
       WHERE account_id = $1 AND external_message_id = $2`,
      [account.id, event.externalMessageId],
    );

    if (existingMsg.rows[0]) {
      const existing = existingMsg.rows[0];
      const convRow = await client.query<{ revision: number }>(
        `SELECT revision FROM customer_conversations WHERE id = $1`,
        [existing.conversation_id],
      );
      const rev = Number(convRow.rows[0]?.revision ?? 0);

      // If an outbound_sync echo arrives for a previously 'unknown' outbound message,
      // treat the echo as confirmation and clear reconcile_required.
      if (event.type === "outbound_sync" && (existing.delivery_state === "unknown" || existing.reconcile_required === 1)) {
        await client.query(
          `UPDATE customer_messages
           SET delivery_state = CASE WHEN delivery_state = 'unknown' THEN 'accepted_by_channel' ELSE delivery_state END,
               reconcile_required = 0,
               error_code = NULL,
               error_message = NULL,
               updated_at = $1
           WHERE id = $2`,
          [now, existing.id],
        );
        await client.query(
          `UPDATE customer_outbound_jobs
           SET state = CASE WHEN state = 'unknown' THEN 'accepted_by_channel' ELSE state END,
               reconcile_required = 0,
               lease_token = NULL,
               last_error_code = NULL,
               last_error_message = NULL,
               updated_at = $1
           WHERE message_id = $2`,
          [now, existing.id],
        );
        await emitConversationEvent(client, {
          conversationId: Number(existing.conversation_id),
          eventType: "delivery_updated",
          conversationRevision: rev,
          payload: {
            messageId: Number(existing.id),
            externalMessageId: event.externalMessageId,
            deliveryState: "accepted_by_channel",
            reconciled: true,
          },
          now,
        });
      }

      return {
        deduplicated: true,
        conversationId: Number(existing.conversation_id),
        messageId: Number(existing.id),
        revision: rev,
      };
    }

    const isInbound = event.type === "message_received";
    const phoneRaw = isInbound ? event.senderPhoneRaw : event.recipientPhoneRaw;
    const phoneNormalized = normalizeCustomerPhone(
      (isInbound ? event.senderPhoneNormalized : event.recipientPhoneNormalized) || phoneRaw,
    );
    const displayName = isInbound ? event.senderDisplayName.trim() : "";

    // Find or create the conversation row, acquiring a row lock so concurrent
    // events for the same chat serialize cleanly.
    let convRow = (await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_conversations
       WHERE account_id = $1 AND external_chat_id = $2
       FOR UPDATE`,
      [account.id, event.externalChatId],
    )).rows[0];

    if (!convRow) {
      const insertedConv = await client.query<Record<string, unknown>>(
        `INSERT INTO customer_conversations (
           account_id, external_chat_id, contact_phone_raw, contact_phone_normalized,
           contact_display_name, identity_status, candidate_customer_ids, status,
           unread_count, revision, last_message_at, last_message_preview, last_inbound_at,
           pending_grouping_until, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, 'unmatched', '[]'::jsonb, $6, 0, 0, NULL, '', NULL, NULL, $7, $7)
         ON CONFLICT (account_id, external_chat_id) DO NOTHING
         RETURNING *`,
        [
          account.id,
          event.externalChatId,
          phoneRaw,
          phoneNormalized,
          displayName,
          isInbound ? "pending_reply" : "open",
          now,
        ],
      );
      convRow = insertedConv.rows[0]
        ?? (await client.query<Record<string, unknown>>(
          `SELECT * FROM customer_conversations
           WHERE account_id = $1 AND external_chat_id = $2
           FOR UPDATE`,
          [account.id, event.externalChatId],
        )).rows[0];
    }

    const conversationId = Number(convRow.id);

    // Insert message with partial-unique conflict protection against concurrent duplicates.
    const insertedMsg = await client.query<{ id: number }>(
      `INSERT INTO customer_messages (
         conversation_id, account_id, external_message_id, direction, origin,
         body_text, attachments, delivery_state, actor_user_id, proposal_id,
         idempotency_key, provider_receipt, reconcile_required, error_code, error_message,
         occurred_at, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, NULL, NULL, NULL, NULL, 0, NULL, NULL, $9, $10, $10)
       ON CONFLICT (account_id, external_message_id) WHERE external_message_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        conversationId,
        account.id,
        event.externalMessageId,
        isInbound ? "inbound" : "outbound",
        isInbound ? "customer" : "phone_sync",
        event.bodyText,
        JSON.stringify(event.attachments),
        isInbound ? "received" : "accepted_by_channel",
        event.occurredAt,
        now,
      ],
    );

    if (!insertedMsg.rows[0]) {
      const concurrentExisting = await client.query<{ id: number; conversation_id: number }>(
        `SELECT id, conversation_id FROM customer_messages
         WHERE account_id = $1 AND external_message_id = $2`,
        [account.id, event.externalMessageId],
      );
      return {
        deduplicated: true,
        conversationId: Number(concurrentExisting.rows[0]?.conversation_id ?? conversationId),
        messageId: Number(concurrentExisting.rows[0]?.id ?? 0) || null,
        revision: Number(convRow.revision),
      };
    }

    const messageId = Number(insertedMsg.rows[0].id);
    const currentIdentityStatus = String(convRow.identity_status) as IdentityStatus;
    const currentCustomerId = convRow.customer_id == null ? null : Number(convRow.customer_id);
    const matchedCustomerIds = await findMatchingCustomerIdsByPhone(client, phoneNormalized);
    const resolvedIdentity = classifyPhoneCandidates(
      currentIdentityStatus,
      currentCustomerId,
      matchedCustomerIds,
    );

    const newRevision = Number(convRow.revision) + 1;
    const preview = buildMessagePreview(event.bodyText, event.attachments);
    const previousLastMessageAt = convRow.last_message_at == null ? null : String(convRow.last_message_at);
    const isNewerOrFirst = !previousLastMessageAt || event.occurredAt >= previousLastMessageAt;
    const nextLastMessageAt = isNewerOrFirst ? event.occurredAt : previousLastMessageAt;
    const nextLastMessagePreview = isNewerOrFirst ? preview : String(convRow.last_message_preview ?? "");
    const previousLastInboundAt = convRow.last_inbound_at == null ? null : String(convRow.last_inbound_at);
    const nextLastInboundAt = isInbound
      ? (!previousLastInboundAt || event.occurredAt >= previousLastInboundAt ? event.occurredAt : previousLastInboundAt)
      : previousLastInboundAt;

    const nextPendingGroupingUntil = isInbound && !activeConfig.proposalsPaused
      ? new Date(Date.parse(now) + activeConfig.groupingWindowSeconds * 1000).toISOString()
      : null;

    await client.query(
      `UPDATE customer_conversations
       SET contact_phone_raw = CASE WHEN length($1) > 0 THEN $1 ELSE contact_phone_raw END,
           contact_phone_normalized = CASE WHEN length($2) > 0 THEN $2 ELSE contact_phone_normalized END,
           contact_display_name = CASE WHEN length($3) > 0 THEN $3 ELSE contact_display_name END,
           customer_id = $4,
           identity_status = $5,
           candidate_customer_ids = $6::jsonb,
           status = CASE WHEN $7::boolean THEN 'pending_reply' ELSE status END,
           unread_count = CASE WHEN $7::boolean THEN unread_count + 1 ELSE unread_count END,
           revision = $8,
           last_message_at = $9,
           last_message_preview = $10,
           last_inbound_at = $11,
           pending_grouping_until = $12,
           updated_at = $13
       WHERE id = $14`,
      [
        phoneRaw,
        phoneNormalized,
        displayName,
        resolvedIdentity.customerId,
        resolvedIdentity.identityStatus,
        JSON.stringify(resolvedIdentity.candidateCustomerIds),
        isInbound,
        newRevision,
        nextLastMessageAt,
        nextLastMessagePreview,
        nextLastInboundAt,
        nextPendingGroupingUntil,
        now,
        conversationId,
      ],
    );

    const staleProposalIds = await markProposalsStaleBeforeRevision(client, conversationId, newRevision, now);
    if (staleProposalIds.length > 0) {
      await emitConversationEvent(client, {
        conversationId,
        eventType: "proposal_updated",
        conversationRevision: newRevision,
        payload: {
          staleProposalIds,
          status: "stale",
          reason: isInbound ? "new_inbound_message" : "phone_outbound_sync",
        },
        now,
      });
    }

    await emitConversationEvent(client, {
      conversationId,
      eventType: isInbound ? "message_received" : "message_sent",
      conversationRevision: newRevision,
      payload: {
        messageId,
        direction: isInbound ? "inbound" : "outbound",
        origin: isInbound ? "customer" : "phone_sync",
        preview,
        hasAttachments: event.attachments.length > 0,
        identityStatus: resolvedIdentity.identityStatus,
        staleProposalIds,
      },
      now,
    });

    return {
      deduplicated: false,
      conversationId,
      messageId,
      revision: newRevision,
    };
  });
}

export function createDomainIngressPort(deps: CustomerMessagingServiceDeps = {}): DomainIngressPort {
  return {
    ingestNormalizedEvent: (event) => ingestNormalizedEvent(event, deps),
  };
}

// ---------------------------------------------------------------------------
// 2. Reads: listConversations, getConversationMessages
// ---------------------------------------------------------------------------

export async function listConversations(
  actor: WorkshopActor,
  rawQuery: Record<string, unknown> | URLSearchParams,
  deps: CustomerMessagingServiceDeps = {},
): Promise<ConversationListPage> {
  const queryObj = rawQuery instanceof URLSearchParams
    ? Object.fromEntries(rawQuery.entries())
    : rawQuery;
  const parsed = conversationListQuerySchema.safeParse(queryObj);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError(
      "VALIDATION_ERROR",
      "Los parámetros de consulta de conversaciones no son válidos.",
    );
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const canReadCustomers = canReadData("customers", actor.permissions);
  const filterHash = hashFilterParts([
    input.status,
    input.assignedTo,
    input.assignedTo === "me" ? actor.id : null,
    input.query,
    canReadCustomers,
  ]);

  let cursorSortAt: string | null = null;
  let cursorId: number | null = null;
  if (input.cursor) {
    const decoded = decodeCursorPayload(input.cursor);
    if (
      typeof decoded.sortAt !== "string"
      || typeof decoded.id !== "number"
      || !Number.isSafeInteger(decoded.id)
      || decoded.id < 1
      || decoded.filterHash !== filterHash
    ) {
      throw new CustomerMessagingDomainError(
        "VALIDATION_ERROR",
        "El cursor de conversaciones no corresponde a estos filtros; actualiza la lista.",
      );
    }
    cursorSortAt = decoded.sortAt;
    cursorId = decoded.id;
  }

  return db.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");

    const whereParts: string[] = [];
    const values: unknown[] = [];

    if (input.status !== "all") {
      values.push(input.status);
      whereParts.push(`c.status = $${values.length}`);
    }

    if (input.assignedTo === "me") {
      values.push(actor.id);
      whereParts.push(`c.assigned_user_id = $${values.length}`);
    } else if (input.assignedTo === "unassigned") {
      whereParts.push(`c.assigned_user_id IS NULL`);
    }

    if (input.query) {
      const pattern = `%${escapeIlike(input.query)}%`;
      values.push(pattern);
      const paramIndex = values.length;
      const phoneDigits = normalizeCustomerPhone(input.query);
      const searchClauses = [
        `c.contact_display_name ILIKE $${paramIndex} ESCAPE '!'`,
        `c.contact_phone_raw ILIKE $${paramIndex} ESCAPE '!'`,
        `c.contact_phone_normalized ILIKE $${paramIndex} ESCAPE '!'`,
        `c.last_message_preview ILIKE $${paramIndex} ESCAPE '!'`,
      ];
      if (phoneDigits.length >= 4) {
        values.push(`%${phoneDigits}%`);
        searchClauses.push(`c.contact_phone_normalized LIKE $${values.length}`);
      }
      if (canReadCustomers) {
        searchClauses.push(
          `(c.identity_status = 'confirmed' AND (cust.first_name ILIKE $${paramIndex} ESCAPE '!' OR cust.last_name ILIKE $${paramIndex} ESCAPE '!'))`,
        );
      }
      whereParts.push(`(${searchClauses.join(" OR ")})`);
    }

    const baseWhere = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
    const countResult = await client.query<{ count: number }>(
      `SELECT COUNT(*)::integer AS count
       FROM customer_conversations c
       LEFT JOIN customers cust ON cust.id = c.customer_id
       ${baseWhere}`,
      values,
    );

    const pageValues = [...values];
    const pageWhereParts = [...whereParts];
    if (cursorSortAt !== null && cursorId !== null) {
      pageValues.push(cursorSortAt, cursorId);
      const sortIdx = pageValues.length - 1;
      const idIdx = pageValues.length;
      pageWhereParts.push(`(COALESCE(c.last_message_at, c.created_at), c.id) < ($${sortIdx}::text, $${idIdx}::integer)`);
    }
    pageValues.push(input.limit + 1);
    const pageWhere = pageWhereParts.length > 0 ? `WHERE ${pageWhereParts.join(" AND ")}` : "";

    const rows = await client.query<Record<string, unknown>>(
      `SELECT
         c.*,
         a.account_key,
         u.display_name AS assigned_display_name,
         cust.first_name AS customer_first_name,
         cust.last_name AS customer_last_name,
         COALESCE(c.last_message_at, c.created_at) AS sort_at
       FROM customer_conversations c
       JOIN customer_messaging_accounts a ON a.id = c.account_id
       LEFT JOIN users u ON u.id = c.assigned_user_id
       LEFT JOIN customers cust ON cust.id = c.customer_id
       ${pageWhere}
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC
       LIMIT $${pageValues.length}`,
      pageValues,
    );

    const hasMore = rows.rows.length > input.limit;
    const selected = rows.rows.slice(0, input.limit);
    const items = await hydrateConversations(client, selected, actor.permissions);
    const counters = await loadGlobalCounters(client);

    const last = selected.at(-1);
    const nextCursor = hasMore && last
      ? encodeCursorPayload({
        sortAt: String(last.sort_at),
        id: Number(last.id),
        filterHash,
      })
      : null;

    return conversationListPageSchema.parse({
      items,
      total: Math.max(0, Number(countResult.rows[0]?.count ?? 0)),
      pendingCount: counters.pendingCount,
      unreadCount: counters.unreadCount,
      nextCursor,
    });
  });
}

export async function getConversationMessages(
  actor: WorkshopActor,
  conversationId: number,
  rawQuery: Record<string, unknown> | URLSearchParams,
  deps: CustomerMessagingServiceDeps = {},
): Promise<ConversationMessagesPage> {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
  }
  const queryObj = rawQuery instanceof URLSearchParams
    ? Object.fromEntries(rawQuery.entries())
    : rawQuery;
  const parsed = messagesPageQuerySchema.safeParse(queryObj);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "Los parámetros de paginación de mensajes no son válidos.");
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();

  let cursorOccurredAt: string | null = null;
  let cursorId: number | null = null;
  if (input.cursor) {
    const decoded = decodeCursorPayload(input.cursor);
    if (
      typeof decoded.occurredAt !== "string"
      || typeof decoded.id !== "number"
      || !Number.isSafeInteger(decoded.id)
      || decoded.id < 1
      || Number(decoded.conversationId) !== conversationId
    ) {
      throw new CustomerMessagingDomainError(
        "VALIDATION_ERROR",
        "El cursor de mensajes no es válido para esta conversación.",
      );
    }
    cursorOccurredAt = decoded.occurredAt;
    cursorId = decoded.id;
  }

  return db.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");

    const conversation = await loadSingleHydratedConversation(client, conversationId, actor.permissions);
    if (!conversation) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
    }

    const values: unknown[] = [conversationId];
    let cursorSql = "";
    if (cursorOccurredAt !== null && cursorId !== null) {
      values.push(cursorOccurredAt, cursorId);
      cursorSql = ` AND (m.occurred_at, m.id) < ($2::text, $3::integer)`;
    }
    values.push(input.limit + 1);

    const messageRows = await client.query<Record<string, unknown>>(
      `SELECT m.*, u.display_name AS actor_display_name
       FROM customer_messages m
       LEFT JOIN users u ON u.id = m.actor_user_id
       WHERE m.conversation_id = $1${cursorSql}
       ORDER BY m.occurred_at DESC, m.id DESC
       LIMIT $${values.length}`,
      values,
    );

    const hasMore = messageRows.rows.length > input.limit;
    const selectedDesc = messageRows.rows.slice(0, input.limit);
    const oldestReturned = selectedDesc.at(-1);
    const messages = selectedDesc.slice().reverse().map(mapMessageRow);

    const canReadOrdersAndCustomers = canReadData("orders", actor.permissions)
      && canReadData("customers", actor.permissions);

    const latestProposalResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_reply_proposals
       WHERE conversation_id = $1
       ORDER BY id DESC
       LIMIT 1`,
      [conversationId],
    );
    const latestProposalRow = latestProposalResult.rows[0] ?? null;
    const activeProposal = latestProposalRow && ACTIVE_PROPOSAL_STATUSES_FOR_UI.has(String(latestProposalRow.status) as ProposalStatus)
      ? mapProposalRow(latestProposalRow, canReadOrdersAndCustomers && conversation.identityStatus === "confirmed")
      : null;

    // SECURITY: authorizedOrders are returned ONLY when identity is confirmed AND
    // the session actor holds both orders and customers read permissions.
    const authorizedOrders = conversation.identityStatus === "confirmed"
      && conversation.customerId !== null
      && canReadOrdersAndCustomers
      ? await loadAuthorizedOrdersForConfirmedCustomer(client, conversation.customerId, { limit: 10 })
      : [];

    const nextCursor = hasMore && oldestReturned
      ? encodeCursorPayload({
        conversationId,
        occurredAt: String(oldestReturned.occurred_at),
        id: Number(oldestReturned.id),
      })
      : null;

    return conversationMessagesPageSchema.parse({
      conversation,
      messages,
      activeProposal,
      authorizedOrders,
      nextCursor,
    });
  });
}

// ---------------------------------------------------------------------------
// 3. Mutations: confirmCustomer, assignConversation, resolveConversation
// ---------------------------------------------------------------------------

export async function confirmCustomer(
  actor: WorkshopActor,
  conversationId: number,
  rawInput: ConfirmCustomerRequest,
  deps: CustomerMessagingServiceDeps = {},
): Promise<{ ok: true; conversation: Conversation; authorizedOrders: AuthorizedOrderReference[] }> {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
  }
  const parsed = confirmCustomerRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La solicitud de confirmación de cliente no es válida.");
  }
  const input = parsed.data;
  if (input.customerId !== null && !canReadData("customers", actor.permissions)) {
    throw new CustomerMessagingDomainError(
      "FORBIDDEN",
      "Tu cuenta no tiene permiso para consultar o vincular perfiles de clientes.",
    );
  }

  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  return db.transaction(async (client: PoolClient) => {
    const convResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    const conv = convResult.rows[0];
    if (!conv) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
    }
    const currentRevision = Number(conv.revision);
    if (currentRevision !== input.expectedRevision) {
      throw new CustomerMessagingDomainError(
        "CONFLICT_REVISION",
        "La conversación cambió; actualiza antes de confirmar el perfil.",
        { details: { currentRevision } },
      );
    }

    let nextIdentityStatus: IdentityStatus;
    let nextCustomerId: number | null;
    let nextCandidateIds: number[];

    if (input.customerId !== null) {
      const cust = await client.query<{ id: number }>(
        `SELECT id FROM customers WHERE id = $1`,
        [input.customerId],
      );
      if (!cust.rows[0]) {
        throw new CustomerMessagingDomainError("NOT_FOUND", "El cliente seleccionado no existe.");
      }
      const existingCandidates = parsePositiveIntIds(conv.candidate_customer_ids, 20);
      nextIdentityStatus = "confirmed";
      nextCustomerId = input.customerId;
      nextCandidateIds = existingCandidates.includes(input.customerId)
        ? existingCandidates
        : [input.customerId, ...existingCandidates].slice(0, 20);
    } else {
      const phoneNorm = normalizeCustomerPhone(String(conv.contact_phone_normalized || conv.contact_phone_raw || ""));
      const matched = await findMatchingCustomerIdsByPhone(client, phoneNorm);
      const classified = classifyPhoneCandidates(null, null, matched);
      nextIdentityStatus = classified.identityStatus;
      nextCustomerId = null;
      nextCandidateIds = classified.candidateCustomerIds;
    }

    const newRevision = currentRevision + 1;
    await client.query(
      `UPDATE customer_conversations
       SET customer_id = $1,
           identity_status = $2,
           candidate_customer_ids = $3::jsonb,
           revision = $4,
           updated_at = $5
       WHERE id = $6`,
      [nextCustomerId, nextIdentityStatus, JSON.stringify(nextCandidateIds), newRevision, now, conversationId],
    );

    const staleProposalIds = await markProposalsStaleBeforeRevision(client, conversationId, newRevision, now);
    if (staleProposalIds.length > 0) {
      await emitConversationEvent(client, {
        conversationId,
        eventType: "proposal_updated",
        conversationRevision: newRevision,
        payload: { staleProposalIds, status: "stale", reason: "customer_identity_changed" },
        now,
      });
    }

    await emitConversationEvent(client, {
      conversationId,
      eventType: "conversation_updated",
      conversationRevision: newRevision,
      payload: {
        action: input.customerId !== null ? "customer_confirmed" : "customer_cleared",
        identityStatus: nextIdentityStatus,
        customerId: nextCustomerId,
        actorUserId: actor.id,
      },
      now,
    });

    await recordAuditLog(client, {
      entity: "customer_conversation",
      entityId: conversationId,
      action: input.customerId !== null ? "confirm_customer" : "clear_customer",
      detail: JSON.stringify({ customerId: nextCustomerId, identityStatus: nextIdentityStatus, revision: newRevision }),
      actorUserId: actor.id,
      now,
    });

    const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
    const canReadOrdersAndCustomers = canReadData("orders", actor.permissions) && canReadData("customers", actor.permissions);
    const authorizedOrders = nextIdentityStatus === "confirmed" && nextCustomerId !== null && canReadOrdersAndCustomers
      ? await loadAuthorizedOrdersForConfirmedCustomer(client, nextCustomerId, { limit: 10 })
      : [];

    return { ok: true, conversation, authorizedOrders };
  });
}

export async function assignConversation(
  actor: WorkshopActor,
  conversationId: number,
  rawInput: AssignConversationRequest,
  deps: CustomerMessagingServiceDeps = {},
): Promise<{ ok: true; conversation: Conversation }> {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
  }
  const parsed = assignConversationRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La solicitud de asignación no es válida.");
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  return db.transaction(async (client: PoolClient) => {
    const convResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    const conv = convResult.rows[0];
    if (!conv) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
    }
    const currentRevision = Number(conv.revision);
    if (currentRevision !== input.expectedRevision) {
      throw new CustomerMessagingDomainError(
        "CONFLICT_REVISION",
        "La conversación cambió; actualiza antes de cambiar al responsable.",
        { details: { currentRevision } },
      );
    }

    if (input.assignedUserId !== null) {
      const targetUser = await client.query<{ id: number }>(
        `SELECT id FROM users WHERE id = $1 AND active = 1`,
        [input.assignedUserId],
      );
      if (!targetUser.rows[0]) {
        throw new CustomerMessagingDomainError("NOT_FOUND", "El usuario responsable no existe o está inactivo.");
      }
    }

    const newRevision = currentRevision + 1;
    await client.query(
      `UPDATE customer_conversations
       SET assigned_user_id = $1,
           revision = $2,
           updated_at = $3
       WHERE id = $4`,
      [input.assignedUserId, newRevision, now, conversationId],
    );

    const staleProposalIds = await markProposalsStaleBeforeRevision(client, conversationId, newRevision, now);
    if (staleProposalIds.length > 0) {
      await emitConversationEvent(client, {
        conversationId,
        eventType: "proposal_updated",
        conversationRevision: newRevision,
        payload: { staleProposalIds, status: "stale", reason: "assignment_changed" },
        now,
      });
    }

    await emitConversationEvent(client, {
      conversationId,
      eventType: "conversation_updated",
      conversationRevision: newRevision,
      payload: {
        action: "assigned",
        assignedUserId: input.assignedUserId,
        actorUserId: actor.id,
      },
      now,
    });

    await recordAuditLog(client, {
      entity: "customer_conversation",
      entityId: conversationId,
      action: "assign_conversation",
      detail: JSON.stringify({ assignedUserId: input.assignedUserId, revision: newRevision }),
      actorUserId: actor.id,
      now,
    });

    const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
    return { ok: true, conversation };
  });
}

export async function resolveConversation(
  actor: WorkshopActor,
  conversationId: number,
  rawInput: ResolveConversationRequest,
  deps: CustomerMessagingServiceDeps = {},
): Promise<{ ok: true; conversation: Conversation }> {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
  }
  const parsed = resolveConversationRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La solicitud de cambio de estado no es válida.");
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  return db.transaction(async (client: PoolClient) => {
    const convResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    const conv = convResult.rows[0];
    if (!conv) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
    }
    const currentRevision = Number(conv.revision);
    if (currentRevision !== input.expectedRevision) {
      throw new CustomerMessagingDomainError(
        "CONFLICT_REVISION",
        "La conversación cambió; actualiza antes de modificar su estado.",
        { details: { currentRevision } },
      );
    }

    const currentStatus = String(conv.status);
    const statusChanged = currentStatus !== input.status;
    const markRead = input.markRead === true || input.status === "resolved";
    const nextUnread = markRead ? 0 : Number(conv.unread_count ?? 0);
    // Pure mark-as-read without changing status preserves revision so an active
    // ready proposal stays approvable when an operator opens an unread thread.
    const newRevision = statusChanged ? currentRevision + 1 : currentRevision;
    const clearGrouping = input.status === "resolved";

    await client.query(
      `UPDATE customer_conversations
       SET status = $1,
           unread_count = $2,
           revision = $3,
           pending_grouping_until = CASE WHEN $4::boolean THEN NULL ELSE pending_grouping_until END,
           updated_at = $5
       WHERE id = $6`,
      [input.status, nextUnread, newRevision, clearGrouping, now, conversationId],
    );

    if (statusChanged) {
      const staleProposalIds = await markProposalsStaleBeforeRevision(client, conversationId, newRevision, now);
      if (staleProposalIds.length > 0) {
        await emitConversationEvent(client, {
          conversationId,
          eventType: "proposal_updated",
          conversationRevision: newRevision,
          payload: { staleProposalIds, status: "stale", reason: "conversation_status_changed" },
          now,
        });
      }
    }

    await emitConversationEvent(client, {
      conversationId,
      eventType: "conversation_updated",
      conversationRevision: newRevision,
      payload: {
        action: statusChanged ? "status_changed" : "marked_read",
        status: input.status,
        unreadCount: nextUnread,
        actorUserId: actor.id,
      },
      now,
    });

    await recordAuditLog(client, {
      entity: "customer_conversation",
      entityId: conversationId,
      action: statusChanged ? "resolve_conversation" : "mark_conversation_read",
      detail: JSON.stringify({ status: input.status, markRead, revision: newRevision }),
      actorUserId: actor.id,
      now,
    });

    const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
    return { ok: true, conversation };
  });
}

// ---------------------------------------------------------------------------
// 4. Proposals: requestProposal & receiveAgentProposalCallback
// ---------------------------------------------------------------------------

export async function requestProposal(
  actor: WorkshopActor,
  conversationId: number,
  rawInput: RequestProposalInput,
  deps: CustomerMessagingServiceDeps = {},
): Promise<{
  ok: true;
  action: RequestProposalInput["action"];
  proposalsPaused: boolean;
  message: string | null;
  conversation: Conversation;
  proposal: ReplyProposal | null;
}> {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
  }
  const parsed = requestProposalSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La solicitud de propuesta no es válida.");
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);
  const activeConfig = await loadActiveRuntimeConfig({
    db,
    activeConfigPort: deps.activeConfigPort,
  });

  return db.transaction(async (client: PoolClient) => {
    const convResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    const conv = convResult.rows[0];
    if (!conv) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
    }
    const currentRevision = Number(conv.revision);
    if (currentRevision !== input.expectedRevision) {
      throw new CustomerMessagingDomainError(
        "CONFLICT_REVISION",
        "La conversación cambió; actualiza antes de gestionar propuestas.",
        { details: { currentRevision } },
      );
    }

    if (input.action === "discard") {
      if (input.discardProposalId != null) {
        const updated = await client.query<{ id: number; status: string }>(
          `UPDATE customer_reply_proposals
           SET status = 'discarded',
               lease_token = NULL,
               finished_at = COALESCE(finished_at, $1),
               updated_at = $1
           WHERE id = $2
             AND conversation_id = $3
             AND status IN ('queued', 'analyzing', 'ready', 'needs_clarification', 'stale', 'failed')
           RETURNING id, status`,
          [now, input.discardProposalId, conversationId],
        );
        if (!updated.rows[0]) {
          throw new CustomerMessagingDomainError(
            "NOT_FOUND",
            "No se encontró una propuesta descartable con ese identificador.",
          );
        }
      } else {
        await client.query(
          `UPDATE customer_reply_proposals
           SET status = 'discarded',
               lease_token = NULL,
               finished_at = COALESCE(finished_at, $1),
               updated_at = $1
           WHERE conversation_id = $2
             AND status IN ('queued', 'analyzing', 'ready', 'needs_clarification', 'stale', 'failed')`,
          [now, conversationId],
        );
      }

      await client.query(
        `UPDATE customer_conversations SET pending_grouping_until = NULL, updated_at = $1 WHERE id = $2`,
        [now, conversationId],
      );

      await emitConversationEvent(client, {
        conversationId,
        eventType: "proposal_updated",
        conversationRevision: currentRevision,
        payload: { action: "discard", discardProposalId: input.discardProposalId ?? null, actorUserId: actor.id },
        now,
      });

      await recordAuditLog(client, {
        entity: "customer_conversation",
        entityId: conversationId,
        action: "discard_proposal",
        detail: JSON.stringify({ discardProposalId: input.discardProposalId ?? null }),
        actorUserId: actor.id,
        now,
      });

      const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
      return {
        ok: true,
        action: "discard",
        proposalsPaused: activeConfig.proposalsPaused,
        message: "Propuesta descartada.",
        conversation,
        proposal: null,
      };
    }

    // generate / regenerate
    if (activeConfig.proposalsPaused) {
      const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
      return {
        ok: true,
        action: input.action,
        proposalsPaused: true,
        message: "Las propuestas de IA están pausadas en configuración; puedes responder manualmente.",
        conversation,
        proposal: null,
      };
    }

    const selectedOrderId = input.selectedOrderId ?? null;
    if (selectedOrderId !== null) {
      if (String(conv.identity_status) !== "confirmed" || conv.customer_id == null) {
        throw new CustomerMessagingDomainError(
          "AMBIGUOUS_CUSTOMER",
          "Confirma primero el cliente de la conversación antes de seleccionar una orden.",
        );
      }
      if (!canReadData("orders", actor.permissions) || !canReadData("customers", actor.permissions)) {
        throw new CustomerMessagingDomainError(
          "FORBIDDEN",
          "Tu cuenta no tiene permiso para asociar órdenes a la propuesta.",
        );
      }
      const orderCheck = await client.query<{ id: number }>(
        `SELECT id FROM orders WHERE id = $1 AND customer_id = $2`,
        [selectedOrderId, Number(conv.customer_id)],
      );
      if (!orderCheck.rows[0]) {
        throw new CustomerMessagingDomainError(
          "NOT_FOUND",
          "La orden seleccionada no pertenece al cliente confirmado de esta conversación.",
        );
      }
    }

    // Invalidate previous open proposals before enqueuing a new one.
    await client.query(
      `UPDATE customer_reply_proposals
       SET status = CASE WHEN $3::integer IS NOT NULL AND id = $3 THEN 'discarded' ELSE 'stale' END,
           lease_token = NULL,
           finished_at = COALESCE(finished_at, $1),
           updated_at = $1
       WHERE conversation_id = $2
         AND status IN ('queued', 'analyzing', 'ready', 'needs_clarification', 'stale')`,
      [now, conversationId, input.discardProposalId ?? null],
    );

    const recentInbound = await client.query<{ id: number }>(
      `SELECT id FROM customer_messages
       WHERE conversation_id = $1 AND direction = 'inbound'
       ORDER BY occurred_at DESC, id DESC
       LIMIT 10`,
      [conversationId],
    );
    const sourceMessageIds = recentInbound.rows.map((row) => Number(row.id)).reverse();
    const runId = randomUUID();

    const inserted = await client.query<Record<string, unknown>>(
      `INSERT INTO customer_reply_proposals (
         conversation_id, base_revision, run_id, status, draft_text, explanation,
         doubts, authorized_references, source_message_ids, instruction_version_id,
         model_profile_id, operator_guidance, selected_order_id, attempts,
         lease_token, next_attempt_at, started_at, finished_at, error_code, error_message,
         created_at, updated_at
       )
       VALUES (
         $1, $2, $3, 'queued', '', '',
         '[]'::jsonb, '[]'::jsonb, $4::jsonb, $5,
         $6, $7, $8, 0,
         NULL, $9, NULL, NULL, NULL, NULL,
         $9, $9
       )
       RETURNING *`,
      [
        conversationId,
        currentRevision,
        runId,
        JSON.stringify(sourceMessageIds),
        activeConfig.instructionVersionId,
        activeConfig.modelProfileId,
        input.guidance ?? null,
        selectedOrderId,
        now,
      ],
    );

    await client.query(
      `UPDATE customer_conversations SET pending_grouping_until = NULL, updated_at = $1 WHERE id = $2`,
      [now, conversationId],
    );

    const canReadOrdersAndCustomers = canReadData("orders", actor.permissions) && canReadData("customers", actor.permissions);
    const proposal = mapProposalRow(inserted.rows[0], canReadOrdersAndCustomers && String(conv.identity_status) === "confirmed");

    await emitConversationEvent(client, {
      conversationId,
      eventType: "proposal_updated",
      conversationRevision: currentRevision,
      payload: {
        action: input.action,
        proposalId: proposal.id,
        runId: proposal.runId,
        status: proposal.status,
        baseRevision: proposal.baseRevision,
      },
      now,
    });

    await recordAuditLog(client, {
      entity: "customer_reply_proposal",
      entityId: proposal.id,
      action: input.action === "regenerate" ? "regenerate_proposal" : "request_proposal",
      detail: JSON.stringify({ conversationId, baseRevision: currentRevision, selectedOrderId }),
      actorUserId: actor.id,
      now,
    });

    const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
    return {
      ok: true,
      action: input.action,
      proposalsPaused: false,
      message: null,
      conversation,
      proposal,
    };
  });
}

export async function receiveAgentProposalCallback(
  rawInput: AgentProposalCallback,
  deps: CustomerMessagingServiceDeps = {},
): Promise<{ ok: true; stale: boolean; proposal: ReplyProposal }> {
  const parsed = agentProposalCallbackSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError(
      "VALIDATION_ERROR",
      "El resultado de propuesta del agente no cumple el contrato.",
      { details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) } },
    );
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  // Pre-compute authorized context outside the write lock when valid, then re-verify
  // conversation revision atomically inside the write transaction.
  const contextPort = createDomainContextPort({
    db,
    activeConfigPort: deps.activeConfigPort,
  });

  const preflight = await db.prepare(
    `SELECT id, conversation_id, base_revision, status, selected_order_id FROM customer_reply_proposals WHERE run_id = ?`,
  ).bind(input.runId).first() as Record<string, unknown> | null;

  if (!preflight) {
    throw new CustomerMessagingDomainError("NOT_FOUND", "La ejecución de propuesta no existe o expiró.");
  }
  if (Number(preflight.conversation_id) !== input.conversationId) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La conversación del resultado no coincide con la ejecución.");
  }

  const authorizedContext = await contextPort.buildAuthorizedContext({
    conversationId: input.conversationId,
    selectedOrderId: preflight.selected_order_id == null ? null : Number(preflight.selected_order_id),
  });
  const guardedOutput = validateAndSanitizeProposalOutput(input, authorizedContext);
  const safeProposal = guardedOutput.proposal;
  const allowedOrdersById = new Map<number, AuthorizedOrderReference>(
    authorizedContext.authorizedOrders.map((order) => [order.orderId, order]),
  );

  return db.transaction(async (client: PoolClient) => {
    const propResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_reply_proposals WHERE run_id = $1 FOR UPDATE`,
      [input.runId],
    );
    const prop = propResult.rows[0];
    if (!prop) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La ejecución de propuesta no existe o expiró.");
    }
    if (Number(prop.conversation_id) !== input.conversationId) {
      throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La conversación del resultado no coincide con la ejecución.");
    }
    if (Number(prop.base_revision) !== input.baseRevision) {
      throw new CustomerMessagingDomainError("VALIDATION_ERROR", "La revisión base del resultado no coincide con la ejecución.");
    }
    const existingStatus = String(prop.status) as ProposalStatus;
    if (existingStatus === "approved" || existingStatus === "discarded") {
      throw new CustomerMessagingDomainError(
        "CONFLICT_REVISION",
        "La propuesta ya fue aprobada o descartada y no acepta resultados tardíos.",
      );
    }

    const convResult = await client.query<Record<string, unknown>>(
      `SELECT id, revision, identity_status, customer_id FROM customer_conversations WHERE id = $1 FOR UPDATE`,
      [input.conversationId],
    );
    const conv = convResult.rows[0];
    if (!conv) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
    }

    const currentRevision = Number(conv.revision);
    if (existingStatus === "stale" || currentRevision !== input.baseRevision) {
      const staleRow = (await client.query<Record<string, unknown>>(
        `UPDATE customer_reply_proposals
         SET status = 'stale',
             lease_token = NULL,
             finished_at = COALESCE(finished_at, $1),
             updated_at = $1
         WHERE id = $2
         RETURNING *`,
        [now, Number(prop.id)],
      )).rows[0];

      await emitConversationEvent(client, {
        conversationId: input.conversationId,
        eventType: "proposal_updated",
        conversationRevision: currentRevision,
        payload: {
          proposalId: Number(prop.id),
          runId: input.runId,
          status: "stale",
          baseRevision: input.baseRevision,
        },
        now,
      });

      return { ok: true, stale: true, proposal: mapProposalRow(staleRow, false) };
    }

    // SECURITY: Re-validate every orderId claimed by the AI against DomainContextPort
    // and ensure identity is still confirmed in this transaction snapshot.
    const identityConfirmedNow = String(conv.identity_status) === "confirmed" && conv.customer_id != null;
    const verifiedReferences: AuthorizedOrderReference[] = [];
    const seenOrderIds = new Set<number>();
    let droppedUnauthorizedRef = false;

    if (identityConfirmedNow && authorizedContext.conversationRevision === currentRevision) {
      for (const orderId of safeProposal.usedOrderIds) {
        if (seenOrderIds.has(orderId)) continue;
        const allowedOrder = allowedOrdersById.get(orderId);
        if (allowedOrder) {
          seenOrderIds.add(orderId);
          verifiedReferences.push(allowedOrder);
        } else {
          droppedUnauthorizedRef = true;
        }
      }
    } else if (safeProposal.usedOrderIds.length > 0) {
      droppedUnauthorizedRef = true;
    }

    const finalDoubts = [...safeProposal.doubts];
    if (guardedOutput.violations.includes("unauthorized_order_id") && finalDoubts.length < 10) {
      finalDoubts.push("La propuesta incluyó referencias de orden no autorizadas; se descartaron antes de mostrarse.");
    }
    if (droppedUnauthorizedRef && finalDoubts.length < 10) {
      finalDoubts.push("Se descartaron referencias de orden no autorizadas para esta conversación; verifica manualmente.");
    }

    const updatedRow = (await client.query<Record<string, unknown>>(
      `UPDATE customer_reply_proposals
       SET status = $1,
           draft_text = $2,
           explanation = $3,
           doubts = $4::jsonb,
           authorized_references = $5::jsonb,
           instruction_version_id = COALESCE($6, instruction_version_id),
           model_profile_id = COALESCE($7, model_profile_id),
           error_code = $8,
           error_message = $9,
           lease_token = NULL,
           finished_at = $10,
           updated_at = $10
       WHERE id = $11
       RETURNING *`,
      [
        safeProposal.status,
        safeProposal.draftText,
        safeProposal.explanation,
        JSON.stringify(finalDoubts.slice(0, 10)),
        JSON.stringify(verifiedReferences),
        safeProposal.instructionVersionId,
        safeProposal.modelProfileId,
        safeProposal.errorCode,
        safeProposal.errorMessage,
        now,
        Number(prop.id),
      ],
    )).rows[0];

    const proposal = mapProposalRow(updatedRow, true);
    await emitConversationEvent(client, {
      conversationId: input.conversationId,
      eventType: "proposal_updated",
      conversationRevision: currentRevision,
      payload: {
        proposalId: proposal.id,
        runId: proposal.runId,
        status: proposal.status,
        baseRevision: proposal.baseRevision,
      },
      now,
    });

    return { ok: true, stale: false, proposal };
  });
}

// ---------------------------------------------------------------------------
// 5. Approval & Transactional Outbox + Bounded Channel Dispatch
// ---------------------------------------------------------------------------

export interface ClaimedOutboundJob {
  job: Record<string, unknown>;
  leaseToken: string;
  accountKey: string;
  externalChatId: string;
  conversationRevision: number;
}

export async function executeClaimedOutboundJob(
  claimed: ClaimedOutboundJob,
  deps: CustomerMessagingServiceDeps = {},
): Promise<DispatchOutboundJobResult> {
  const db = deps.db ?? getDatabase();
  const channelPort = resolveChannelPort(deps);
  const { job, leaseToken } = claimed;
  const outboundJobId = Number(job.id);
  const approvedByUserId = job.approved_by_user_id == null ? null : Number(job.approved_by_user_id);

  // Step 2: Invoke ChannelPort OUTSIDE any database transaction or lock.
  let channelResult: ChannelSendResult;
  if (approvedByUserId === null || !Number.isSafeInteger(approvedByUserId) || approvedByUserId < 1) {
    channelResult = {
      status: "failed",
      externalMessageId: null,
      acceptedAt: null,
      retryable: false,
      simulated: false,
      errorCode: "FORBIDDEN",
      errorMessage: "No se pudo verificar el usuario que aprobó el envío; requiere nueva aprobación.",
    };
  } else {
    try {
      const intent = approvedSendIntentSchema.parse({
        outboundJobId,
        accountKey: claimed.accountKey,
        conversationId: Number(job.conversation_id),
        externalChatId: claimed.externalChatId,
        recipientPhone: String(job.recipient_phone),
        finalText: String(job.final_text),
        idempotencyKey: String(job.idempotency_key),
        approvedByUserId,
        approvedAt: String(job.approved_at),
      });
      const raw = await channelPort.sendApprovedMessage(intent);
      const validated = channelSendResultSchema.safeParse(raw);
      if (validated.success) {
        channelResult = validated.data;
      } else {
        channelResult = {
          status: "unknown",
          externalMessageId: null,
          acceptedAt: null,
          retryable: false,
          simulated: false,
          errorCode: "CHANNEL_UNAVAILABLE",
          errorMessage: "El adaptador del canal devolvió una respuesta inválida; requiere conciliación.",
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Error desconocido al enviar al canal.";
      const isNotConfigured = message.includes("NOT_CONFIGURED");
      const isAbort = error instanceof Error && error.name === "AbortError";
      channelResult = {
        status: isNotConfigured ? "failed" : "unknown",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: false,
        errorCode: isNotConfigured ? "NOT_CONFIGURED" : (isAbort ? "TIMEOUT" : "CHANNEL_UNAVAILABLE"),
        errorMessage: isNotConfigured
          ? message.slice(0, 500)
          : "No se obtuvo confirmación definitiva del canal; requiere conciliación antes de reenviar.",
      };
    }
  }

  // Step 3: Persist honest channel result guarded by lease_token.
  const finishNow = nowIso(deps);
  const attempts = Number(job.attempts);
  const maxAttempts = Number(job.max_attempts);

  return db.transaction(async (client: PoolClient) => {
    const currentJob = (await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_outbound_jobs WHERE id = $1 FOR UPDATE`,
      [outboundJobId],
    )).rows[0];
    const currentMsg = (await client.query<Record<string, unknown>>(
      `SELECT * FROM customer_messages WHERE id = $1 FOR UPDATE`,
      [Number(job.message_id)],
    )).rows[0];

    if (!currentJob || currentJob.lease_token !== leaseToken) {
      return {
        jobId: outboundJobId,
        messageId: Number(job.message_id),
        conversationId: Number(job.conversation_id),
        dispatched: true,
        deliveryState: String(currentMsg?.delivery_state ?? currentJob?.state ?? "unknown") as DeliveryState,
        reconcileRequired: Number(currentJob?.reconcile_required ?? 0) === 1,
        externalMessageId: currentJob?.external_message_id == null ? null : String(currentJob.external_message_id),
        errorCode: currentJob?.last_error_code == null ? null : String(currentJob.last_error_code),
        errorMessage: currentJob?.last_error_message == null ? null : String(currentJob.last_error_message),
      };
    }

    let nextJobState: OutboundJobState;
    let nextMessageState: DeliveryState;
    let reconcileRequired = 0;
    let nextAttemptAt: string | null = null;
    let errorCode: string | null = channelResult.errorCode ?? null;
    let errorMessage: string | null = channelResult.errorMessage ?? null;

    if (channelResult.status === "accepted_by_channel") {
      nextJobState = "accepted_by_channel";
      nextMessageState = "accepted_by_channel";
      reconcileRequired = 0;
      errorCode = null;
      errorMessage = null;
    } else if (channelResult.status === "unknown") {
      nextJobState = "unknown";
      nextMessageState = "unknown";
      reconcileRequired = 1;
      errorCode = errorCode || "TIMEOUT";
      errorMessage = errorMessage || "Sin confirmación del canal; pendiente de conciliación.";
    } else if (channelResult.retryable && attempts < maxAttempts) {
      nextJobState = "approved";
      nextMessageState = "queued";
      reconcileRequired = 0;
      nextAttemptAt = new Date(Date.parse(finishNow) + attempts * 15_000).toISOString();
    } else {
      nextJobState = "failed";
      nextMessageState = "failed";
      reconcileRequired = 0;
    }

    const existingMsgState = String(currentMsg.delivery_state) as DeliveryState;
    if (existingMsgState === "delivered" || existingMsgState === "read") {
      nextMessageState = existingMsgState;
      nextJobState = existingMsgState;
      reconcileRequired = 0;
      errorCode = null;
      errorMessage = null;
    }

    const externalMessageId = channelResult.externalMessageId
      ?? (currentJob.external_message_id == null ? null : String(currentJob.external_message_id));

    if (externalMessageId !== null) {
      // Remove any premature phone_sync echo for the exact same externalMessageId
      // before binding it to the authoritative approved outbound message.
      await client.query(
        `DELETE FROM customer_messages
         WHERE account_id = $1
           AND external_message_id = $2
           AND id <> $3
           AND origin = 'phone_sync'`,
        [Number(job.account_id), externalMessageId, Number(job.message_id)],
      );
    }

    await client.query(
      `UPDATE customer_outbound_jobs
       SET state = $1,
           external_message_id = COALESCE($2::text, external_message_id),
           reconcile_required = $3,
           lease_token = NULL,
           next_attempt_at = $4,
           last_error_code = $5,
           last_error_message = $6,
           updated_at = $7
       WHERE id = $8`,
      [
        nextJobState,
        externalMessageId,
        reconcileRequired,
        nextAttemptAt,
        errorCode,
        errorMessage,
        finishNow,
        outboundJobId,
      ],
    );

    await client.query(
      `UPDATE customer_messages
       SET delivery_state = $1,
           external_message_id = COALESCE($2::text, external_message_id),
           reconcile_required = $3,
           error_code = $4,
           error_message = $5,
           updated_at = $6
       WHERE id = $7`,
      [
        nextMessageState,
        externalMessageId,
        reconcileRequired,
        errorCode,
        errorMessage,
        finishNow,
        Number(job.message_id),
      ],
    );

    await emitConversationEvent(client, {
      conversationId: Number(job.conversation_id),
      eventType: "delivery_updated",
      conversationRevision: claimed.conversationRevision,
      payload: {
        messageId: Number(job.message_id),
        outboundJobId,
        externalMessageId,
        deliveryState: nextMessageState,
        reconcileRequired: reconcileRequired === 1,
        retryScheduled: nextAttemptAt !== null,
        errorCode,
      },
      now: finishNow,
    });

    return {
      jobId: outboundJobId,
      messageId: Number(job.message_id),
      conversationId: Number(job.conversation_id),
      dispatched: true,
      deliveryState: nextMessageState,
      reconcileRequired: reconcileRequired === 1,
      externalMessageId,
      errorCode,
      errorMessage,
    };
  });
}

export async function dispatchOutboundJobById(
  outboundJobId: number,
  deps: CustomerMessagingServiceDeps = {},
): Promise<DispatchOutboundJobResult> {
  const db = deps.db ?? getDatabase();
  const startNow = nowIso(deps);
  const leaseToken = randomUUID();

  const claimed = await db.transaction(async (client: PoolClient) => {
    const jobResult = await client.query<Record<string, unknown>>(
      `UPDATE customer_outbound_jobs
       SET state = 'sending',
           attempts = attempts + 1,
           lease_token = $1,
           started_at = $2,
           updated_at = $2
       WHERE id = $3
         AND state = 'approved'
         AND reconcile_required = 0
         AND attempts < max_attempts
       RETURNING *`,
      [leaseToken, startNow, outboundJobId],
    );

    if (!jobResult.rows[0]) {
      const existing = await client.query<Record<string, unknown>>(
        `SELECT j.*, m.delivery_state AS message_delivery_state, m.reconcile_required AS message_reconcile_required
         FROM customer_outbound_jobs j
         JOIN customer_messages m ON m.id = j.message_id
         WHERE j.id = $1`,
        [outboundJobId],
      );
      return { claimed: false as const, existing: existing.rows[0] ?? null };
    }

    const job = jobResult.rows[0];
    const context = (await client.query<{
      account_key: string;
      external_chat_id: string;
      revision: number;
    }>(
      `SELECT a.account_key, c.external_chat_id, c.revision
       FROM customer_conversations c
       JOIN customer_messaging_accounts a ON a.id = c.account_id
       WHERE c.id = $1`,
      [Number(job.conversation_id)],
    )).rows[0];

    await client.query(
      `UPDATE customer_messages
       SET delivery_state = 'sending', updated_at = $1
       WHERE id = $2 AND delivery_state = 'queued'`,
      [startNow, Number(job.message_id)],
    );

    return {
      claimed: true as const,
      payload: {
        job,
        leaseToken,
        accountKey: String(context.account_key),
        externalChatId: String(context.external_chat_id),
        conversationRevision: Number(context.revision),
      } satisfies ClaimedOutboundJob,
    };
  });

  if (!claimed.claimed) {
    if (!claimed.existing) {
      throw new CustomerMessagingDomainError("NOT_FOUND", "El trabajo de envío no existe.");
    }
    const row = claimed.existing;
    return {
      jobId: Number(row.id),
      messageId: Number(row.message_id),
      conversationId: Number(row.conversation_id),
      dispatched: false,
      deliveryState: String(row.message_delivery_state ?? row.state) as DeliveryState,
      reconcileRequired: Number(row.reconcile_required) === 1 || Number(row.message_reconcile_required) === 1,
      externalMessageId: row.external_message_id == null ? null : String(row.external_message_id),
      errorCode: row.last_error_code == null ? null : String(row.last_error_code),
      errorMessage: row.last_error_message == null ? null : String(row.last_error_message),
    };
  }

  return executeClaimedOutboundJob(claimed.payload, deps);
}

export async function approveAndSend(
  actor: WorkshopActor,
  conversationId: number,
  rawInput: ApproveAndSendRequest,
  deps: CustomerMessagingServiceDeps & { dispatchImmediately?: boolean } = {},
): Promise<ApproveAndSendResponse> {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
  }
  const parsed = approveAndSendRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError(
      "VALIDATION_ERROR",
      "Los datos de aprobación y envío no son válidos.",
      { details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) } },
    );
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  // Phase 1: Durable transactional approval + outbox job creation.
  let phase1:
    | { deduplicated: true; outboundJobId: number; messageId: number }
    | { deduplicated: false; outboundJobId: number; messageId: number };

  try {
    phase1 = await db.transaction(async (client: PoolClient) => {
      // Check idempotency first so retries return the prior approval cleanly.
      const existingJobRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customer_outbound_jobs WHERE idempotency_key = $1 FOR UPDATE`,
        [input.idempotencyKey],
      );
      const existingJob = existingJobRes.rows[0];
      if (existingJob) {
        if (Number(existingJob.conversation_id) !== conversationId) {
          throw new CustomerMessagingDomainError(
            "DUPLICATE_APPROVAL",
            "La clave de idempotencia ya fue utilizada en otra conversación.",
          );
        }
        const sameText = String(existingJob.final_text) === input.finalText;
        const samePhone = normalizeCustomerPhone(String(existingJob.recipient_phone))
          === normalizeCustomerPhone(input.expectedRecipientPhone);
        if (!sameText || !samePhone) {
          throw new CustomerMessagingDomainError(
            "DUPLICATE_APPROVAL",
            "La clave de idempotencia ya fue utilizada con un texto o destinatario distinto.",
          );
        }
        return {
          deduplicated: true as const,
          outboundJobId: Number(existingJob.id),
          messageId: Number(existingJob.message_id),
        };
      }

      // Lock conversation to serialize concurrent approvers.
      const convResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM customer_conversations WHERE id = $1 FOR UPDATE`,
        [conversationId],
      );
      const conv = convResult.rows[0];
      if (!conv) {
        throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
      }

      const currentRevision = Number(conv.revision);
      if (currentRevision !== input.expectedRevision) {
        throw new CustomerMessagingDomainError(
          "CONFLICT_REVISION",
          "La conversación cambió mientras revisabas; actualiza antes de aprobar y enviar.",
          { details: { currentRevision } },
        );
      }

      const expectedNorm = normalizeCustomerPhone(input.expectedRecipientPhone);
      const actualNorm = normalizeCustomerPhone(
        String(conv.contact_phone_normalized || conv.contact_phone_raw || ""),
      );
      if (!expectedNorm || !actualNorm || expectedNorm !== actualNorm) {
        throw new CustomerMessagingDomainError(
          "VALIDATION_ERROR",
          "El destinatario mostrado no coincide con el teléfono de esta conversación.",
        );
      }

      if (input.proposalId !== null) {
        const propResult = await client.query<Record<string, unknown>>(
          `SELECT * FROM customer_reply_proposals WHERE id = $1 FOR UPDATE`,
          [input.proposalId],
        );
        const prop = propResult.rows[0];
        if (!prop || Number(prop.conversation_id) !== conversationId) {
          throw new CustomerMessagingDomainError("NOT_FOUND", "La propuesta indicada no pertenece a esta conversación.");
        }
        const propStatus = String(prop.status) as ProposalStatus;
        if (propStatus === "approved") {
          throw new CustomerMessagingDomainError(
            "DUPLICATE_APPROVAL",
            "Esta propuesta ya fue aprobada previamente.",
          );
        }
        if (propStatus === "stale" || propStatus === "discarded" || propStatus === "failed") {
          throw new CustomerMessagingDomainError(
            "CONFLICT_REVISION",
            "La propuesta está obsoleta o descartada; revisa los mensajes recientes antes de enviar.",
          );
        }
        if (propStatus === "queued" || propStatus === "analyzing") {
          throw new CustomerMessagingDomainError(
            "CONFLICT_REVISION",
            "La propuesta todavía se está generando; espera a que esté lista o envía una respuesta manual.",
          );
        }
        if (Number(prop.base_revision) !== currentRevision) {
          throw new CustomerMessagingDomainError(
            "CONFLICT_REVISION",
            "La propuesta corresponde a una revisión anterior de la conversación.",
            { details: { proposalBaseRevision: Number(prop.base_revision), currentRevision } },
          );
        }
      }

      const origin = input.proposalId !== null ? "operator_assisted" : "operator_manual";
      const recipientPhone = String(conv.contact_phone_raw || input.expectedRecipientPhone).slice(0, 64);

      const insertedMsg = await client.query<{ id: number }>(
        `INSERT INTO customer_messages (
           conversation_id, account_id, external_message_id, direction, origin,
           body_text, attachments, delivery_state, actor_user_id, proposal_id,
           idempotency_key, provider_receipt, reconcile_required, error_code, error_message,
           occurred_at, created_at, updated_at
         )
         VALUES (
           $1, $2, NULL, 'outbound', $3,
           $4, '[]'::jsonb, 'queued', $5, $6,
           $7, NULL, 0, NULL, NULL,
           $8, $8, $8
         )
         RETURNING id`,
        [
          conversationId,
          Number(conv.account_id),
          origin,
          input.finalText,
          actor.id,
          input.proposalId,
          input.idempotencyKey,
          now,
        ],
      );
      const messageId = Number(insertedMsg.rows[0].id);

      const insertedJob = await client.query<{ id: number }>(
        `INSERT INTO customer_outbound_jobs (
           conversation_id, message_id, proposal_id, account_id, expected_revision,
           recipient_phone, final_text, idempotency_key, approved_by_user_id, approved_at,
           state, attempts, max_attempts, lease_token, started_at, next_attempt_at,
           external_message_id, last_error_code, last_error_message, reconcile_required,
           created_at, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           'approved', 0, $11, NULL, NULL, $10,
           NULL, NULL, NULL, 0,
           $10, $10
         )
         RETURNING id`,
        [
          conversationId,
          messageId,
          input.proposalId,
          Number(conv.account_id),
          input.expectedRevision,
          recipientPhone,
          input.finalText,
          input.idempotencyKey,
          actor.id,
          now,
          MESSAGING_LIMITS.maxOutboundAttempts,
        ],
      );
      const outboundJobId = Number(insertedJob.rows[0].id);

      if (input.proposalId !== null) {
        await client.query(
          `UPDATE customer_reply_proposals
           SET status = 'approved',
               lease_token = NULL,
               finished_at = COALESCE(finished_at, $1),
               updated_at = $1
           WHERE id = $2`,
          [now, input.proposalId],
        );
      }

      const newRevision = currentRevision + 1;
      await markProposalsStaleBeforeRevision(client, conversationId, newRevision, now, input.proposalId);

      const preview = buildMessagePreview(input.finalText, []);
      await client.query(
        `UPDATE customer_conversations
         SET revision = $1,
             status = 'open',
             unread_count = 0,
             last_message_at = $2,
             last_message_preview = $3,
             pending_grouping_until = NULL,
             updated_at = $2
         WHERE id = $4`,
        [newRevision, now, preview, conversationId],
      );

      await recordAuditLog(client, {
        entity: "customer_outbound_job",
        entityId: outboundJobId,
        action: "approve_and_send",
        detail: JSON.stringify({
          conversationId,
          messageId,
          proposalId: input.proposalId,
          origin,
          expectedRevision: input.expectedRevision,
          newRevision,
        }),
        actorUserId: actor.id,
        now,
      });

      await emitConversationEvent(client, {
        conversationId,
        eventType: "message_sent",
        conversationRevision: newRevision,
        payload: {
          messageId,
          outboundJobId,
          origin,
          deliveryState: "queued",
          actorUserId: actor.id,
        },
        now,
      });

      return { deduplicated: false as const, outboundJobId, messageId };
    });
  } catch (error) {
    // Handle race where two identical idempotencyKey requests hit simultaneously.
    if (isPgUniqueViolation(error)) {
      const existing = await db.prepare(
        `SELECT id, conversation_id, message_id, final_text, recipient_phone
         FROM customer_outbound_jobs WHERE idempotency_key = ?`,
      ).bind(input.idempotencyKey).first() as Record<string, unknown> | null;
      if (
        existing
        && Number(existing.conversation_id) === conversationId
        && String(existing.final_text) === input.finalText
        && normalizeCustomerPhone(String(existing.recipient_phone)) === normalizeCustomerPhone(input.expectedRecipientPhone)
      ) {
        phase1 = {
          deduplicated: true,
          outboundJobId: Number(existing.id),
          messageId: Number(existing.message_id),
        };
      } else {
        throw new CustomerMessagingDomainError(
          "DUPLICATE_APPROVAL",
          "Se detectó una aprobación duplicada concurrente.",
          { cause: error },
        );
      }
    } else {
      throw error;
    }
  }

  // Phase 2: Bounded dispatch via ChannelPort (skipped if deduplicated or disabled by test option).
  const shouldDispatch = !phase1.deduplicated && deps.dispatchImmediately !== false;
  if (shouldDispatch) {
    await dispatchOutboundJobById(phase1.outboundJobId, deps);
  }

  // Reload fresh hydrated state so caller sees the real post-dispatch deliveryState.
  return db.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const conversation = (await loadSingleHydratedConversation(client, conversationId, actor.permissions))!;
    const msgRow = (await client.query<Record<string, unknown>>(
      `SELECT m.*, u.display_name AS actor_display_name
       FROM customer_messages m
       LEFT JOIN users u ON u.id = m.actor_user_id
       WHERE m.id = $1`,
      [phase1.messageId],
    )).rows[0];
    const jobRow = (await client.query<{ state: string; reconcile_required: number }>(
      `SELECT state, reconcile_required FROM customer_outbound_jobs WHERE id = $1`,
      [phase1.outboundJobId],
    )).rows[0];

    const message = mapMessageRow(msgRow);
    return approveAndSendResponseSchema.parse({
      ok: true,
      deduplicated: phase1.deduplicated,
      conversation,
      message,
      outboundJobId: phase1.outboundJobId,
      deliveryState: message.deliveryState,
      reconcileRequired: message.reconcileRequired || Number(jobRow?.reconcile_required ?? 0) === 1,
    });
  });
}

// ---------------------------------------------------------------------------
// 6. Incremental Events: listEvents (cursor polling, compatible with future SSE)
// ---------------------------------------------------------------------------

async function safeGetChannelStatus(deps: CustomerMessagingServiceDeps, now: string): Promise<ChannelStatus> {
  const channelPort = resolveChannelPort(deps);
  try {
    const status = await channelPort.getStatus({ accountId: "default" });
    return channelStatusSchema.parse(status);
  } catch {
    return channelStatusSchema.parse({
      accountId: "default",
      channel: "whatsapp",
      state: "degraded",
      connectedPhone: null,
      lastEventAt: null,
      autoReplyBlocked: true,
      autoReplyControlProof: "No se pudo consultar el estado del canal; envío autónomo permanece bloqueado.",
      transportMode: channelPort.kind === "openclaw_gateway" ? "openclaw_gateway" : "unconfigured",
      pluginInstalled: null,
      missingCredentials: [],
      diagnostics: "Error al consultar el adaptador de canal.",
      checkedAt: now,
    });
  }
}

export async function listEvents(
  _actor: WorkshopActor,
  rawQuery: Record<string, unknown> | URLSearchParams,
  deps: CustomerMessagingServiceDeps = {},
): Promise<ConversationEventsPage> {
  const queryObj = rawQuery instanceof URLSearchParams
    ? Object.fromEntries(rawQuery.entries())
    : rawQuery;
  const parsed = conversationEventsQuerySchema.safeParse(queryObj);
  if (!parsed.success) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "Los parámetros de eventos no son válidos.");
  }
  const input = parsed.data;
  const db = deps.db ?? getDatabase();
  const now = nowIso(deps);

  const [dbResult, channelStatus] = await Promise.all([
    db.transaction(async (client: PoolClient) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const eventRows = await client.query<Record<string, unknown>>(
        `SELECT seq, conversation_id, event_type, conversation_revision, payload, created_at
         FROM customer_conversation_events
         WHERE seq > $1
         ORDER BY seq ASC
         LIMIT $2`,
        [input.cursor, input.limit + 1],
      );
      const counters = await loadGlobalCounters(client);
      return { rows: eventRows.rows, counters };
    }),
    safeGetChannelStatus(deps, now),
  ]);

  const hasMore = dbResult.rows.length > input.limit;
  const selected = dbResult.rows.slice(0, input.limit);
  const events: ConversationEvent[] = selected.map((row) =>
    conversationEventSchema.parse({
      seq: Number(row.seq),
      conversationId: row.conversation_id == null ? null : Number(row.conversation_id),
      eventType: row.event_type,
      conversationRevision: row.conversation_revision == null ? null : Number(row.conversation_revision),
      payload: parseJsonObject(row.payload),
      createdAt: String(row.created_at),
    }),
  );

  const nextCursor = events.length > 0 ? events[events.length - 1].seq : input.cursor;

  return conversationEventsPageSchema.parse({
    cursor: input.cursor,
    nextCursor,
    hasMore,
    events,
    pendingCount: dbResult.counters.pendingCount,
    unreadCount: dbResult.counters.unreadCount,
    channelStatus,
    serverTime: now,
  });
}
