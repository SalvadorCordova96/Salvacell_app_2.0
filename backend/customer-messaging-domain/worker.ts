import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { getDatabase } from "@/db";
import {
  MESSAGING_LIMITS,
  runtimeProposalInputSchema,
  type ReplyRuntimePort,
} from "@/shared/customer-messaging/contracts";
import {
  createUnconfiguredReplyRuntimePort,
  getRegisteredReplyRuntimePort,
} from "@/shared/customer-messaging/ports";
import { createDomainContextPort } from "./context-port";
import {
  loadActiveRuntimeConfig,
  type ActiveRuntimeConfig,
  type MessagingDatabase,
} from "./helpers";
import {
  executeClaimedOutboundJob,
  receiveAgentProposalCallback,
  type ClaimedOutboundJob,
  type CustomerMessagingServiceDeps,
} from "./service";

export interface CustomerMessagingWorkerDeps extends CustomerMessagingServiceDeps {
  replyRuntimePort?: ReplyRuntimePort | null;
  callbackUrl?: string;
  proposalLeaseMs?: number;
  outboundLeaseMs?: number;
  retryBackoffMs?: number;
  pollIntervalMs?: number;
}

export interface CustomerMessagingWorkerTickResult {
  promotedConversations: number;
  recoveredExpiredProposalLeases: number;
  reconciledExpiredOutboundLeases: number;
  sweptStaleProposals: number;
  processedProposals: number;
  processedOutboundJobs: number;
  proposalsPaused: boolean;
}

export interface CustomerMessagingWorkerStatus {
  running: boolean;
  tickInFlight: boolean;
  lastTickAt: string | null;
  lastError: string | null;
  lastSummary: CustomerMessagingWorkerTickResult | null;
}

type WorkerState = {
  timer: NodeJS.Timeout | null;
  tickInFlight: boolean;
  lastTickAt: string | null;
  lastError: string | null;
  lastSummary: CustomerMessagingWorkerTickResult | null;
};

const workerStateKey = Symbol.for("salvacel.customer-messaging-worker");
type WorkerGlobal = typeof globalThis & { [workerStateKey]?: WorkerState };

function getWorkerState(): WorkerState {
  const shared = globalThis as WorkerGlobal;
  if (!shared[workerStateKey]) {
    shared[workerStateKey] = {
      timer: null,
      tickInFlight: false,
      lastTickAt: null,
      lastError: null,
      lastSummary: null,
    };
  }
  return shared[workerStateKey];
}

function resolveReplyRuntimePort(deps: CustomerMessagingWorkerDeps): ReplyRuntimePort {
  if (deps.replyRuntimePort !== undefined && deps.replyRuntimePort !== null) {
    return deps.replyRuntimePort;
  }
  return getRegisteredReplyRuntimePort() ?? createUnconfiguredReplyRuntimePort();
}

function nowDate(deps: CustomerMessagingWorkerDeps): Date {
  return deps.now ? deps.now() : new Date();
}

async function emitEvent(
  client: PoolClient,
  input: {
    conversationId: number | null;
    eventType: "proposal_updated" | "delivery_updated";
    conversationRevision: number | null;
    payload: Record<string, unknown>;
    now: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO customer_conversation_events
       (conversation_id, event_type, conversation_revision, payload, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5)`,
    [input.conversationId, input.eventType, input.conversationRevision, JSON.stringify(input.payload), input.now],
  );
}

async function recoverLeasesAndSweepStale(
  db: MessagingDatabase,
  now: Date,
  proposalLeaseMs: number,
  outboundLeaseMs: number,
): Promise<{
  recoveredExpiredProposalLeases: number;
  reconciledExpiredOutboundLeases: number;
  sweptStaleProposals: number;
}> {
  const nowIso = now.toISOString();
  const proposalCutoff = new Date(now.getTime() - proposalLeaseMs).toISOString();
  const outboundCutoff = new Date(now.getTime() - outboundLeaseMs).toISOString();

  return db.transaction(async (client: PoolClient) => {
    // 1. Mark any queued/analyzing proposals whose conversation moved ahead as stale.
    const staleRows = await client.query<{ id: number; conversation_id: number; revision: number }>(
      `UPDATE customer_reply_proposals p
       SET status = 'stale',
           lease_token = NULL,
           finished_at = COALESCE(p.finished_at, $1),
           updated_at = $1
       FROM customer_conversations c
       WHERE c.id = p.conversation_id
         AND p.status IN ('queued', 'analyzing')
         AND p.base_revision < c.revision
       RETURNING p.id, p.conversation_id, c.revision`,
      [nowIso],
    );
    for (const row of staleRows.rows) {
      await emitEvent(client, {
        conversationId: Number(row.conversation_id),
        eventType: "proposal_updated",
        conversationRevision: Number(row.revision),
        payload: { proposalId: Number(row.id), status: "stale", reason: "revision_advanced" },
        now: nowIso,
      });
    }

    // 2. Fail expired analyzing proposals that already exhausted max attempts.
    const exhaustedProposals = await client.query<{ id: number; conversation_id: number; base_revision: number }>(
      `UPDATE customer_reply_proposals
       SET status = 'failed',
           lease_token = NULL,
           finished_at = $1,
           error_code = 'TIMEOUT',
           error_message = 'La propuesta excedió el tiempo de procesamiento tras alcanzar el límite de intentos.',
           updated_at = $1
       WHERE status = 'analyzing'
         AND attempts >= $2
         AND started_at IS NOT NULL
         AND started_at::timestamptz <= $3::timestamptz
       RETURNING id, conversation_id, base_revision`,
      [nowIso, MESSAGING_LIMITS.maxProposalAttempts, proposalCutoff],
    );
    for (const row of exhaustedProposals.rows) {
      await emitEvent(client, {
        conversationId: Number(row.conversation_id),
        eventType: "proposal_updated",
        conversationRevision: Number(row.base_revision),
        payload: { proposalId: Number(row.id), status: "failed", errorCode: "TIMEOUT" },
        now: nowIso,
      });
    }

    // 3. Re-queue expired analyzing proposals that still have remaining attempts.
    const requeuedProposals = await client.query<{ id: number; conversation_id: number; base_revision: number }>(
      `UPDATE customer_reply_proposals
       SET status = 'queued',
           lease_token = NULL,
           next_attempt_at = $1,
           error_code = 'TIMEOUT',
           error_message = 'Lease de propuesta expirado; reencolada para reintento.',
           updated_at = $1
       WHERE status = 'analyzing'
         AND attempts < $2
         AND started_at IS NOT NULL
         AND started_at::timestamptz <= $3::timestamptz
       RETURNING id, conversation_id, base_revision`,
      [nowIso, MESSAGING_LIMITS.maxProposalAttempts, proposalCutoff],
    );

    // 4. SAFETY INVARIANT: Expired 'sending' outbound jobs are NEVER blindly resent!
    // If the worker crashed mid-dispatch, mark as 'unknown' + reconcile_required=1 so
    // reconciliation by delivery receipt (or explicit review) occurs first.
    const expiredOutbound = await client.query<{
      id: number;
      conversation_id: number;
      message_id: number;
      revision: number;
    }>(
      `UPDATE customer_outbound_jobs j
       SET state = 'unknown',
           reconcile_required = 1,
           lease_token = NULL,
           last_error_code = 'TIMEOUT',
           last_error_message = 'El proceso se interrumpió durante el envío; requiere conciliación antes de reenviar.',
           updated_at = $1
       FROM customer_conversations c
       WHERE c.id = j.conversation_id
         AND j.state = 'sending'
         AND j.started_at IS NOT NULL
         AND j.started_at::timestamptz <= $2::timestamptz
       RETURNING j.id, j.conversation_id, j.message_id, c.revision`,
      [nowIso, outboundCutoff],
    );

    for (const row of expiredOutbound.rows) {
      await client.query(
        `UPDATE customer_messages
         SET delivery_state = CASE
               WHEN delivery_state IN ('accepted_by_channel', 'delivered', 'read') THEN delivery_state
               ELSE 'unknown'
             END,
             reconcile_required = CASE
               WHEN delivery_state IN ('accepted_by_channel', 'delivered', 'read') THEN 0
               ELSE 1
             END,
             error_code = CASE
               WHEN delivery_state IN ('accepted_by_channel', 'delivered', 'read') THEN error_code
               ELSE 'TIMEOUT'
             END,
             error_message = CASE
               WHEN delivery_state IN ('accepted_by_channel', 'delivered', 'read') THEN error_message
               ELSE 'El proceso se interrumpió durante el envío; requiere conciliación antes de reenviar.'
             END,
             updated_at = $1
         WHERE id = $2`,
        [nowIso, Number(row.message_id)],
      );
      await emitEvent(client, {
        conversationId: Number(row.conversation_id),
        eventType: "delivery_updated",
        conversationRevision: Number(row.revision),
        payload: {
          messageId: Number(row.message_id),
          outboundJobId: Number(row.id),
          deliveryState: "unknown",
          reconcileRequired: true,
          reason: "sending_lease_expired",
        },
        now: nowIso,
      });
    }

    return {
      recoveredExpiredProposalLeases: exhaustedProposals.rows.length + requeuedProposals.rows.length,
      reconciledExpiredOutboundLeases: expiredOutbound.rows.length,
      sweptStaleProposals: staleRows.rows.length,
    };
  });
}

async function promoteGroupedConversations(
  db: MessagingDatabase,
  activeConfig: ActiveRuntimeConfig,
  nowIso: string,
): Promise<number> {
  if (activeConfig.proposalsPaused) return 0;

  return db.transaction(async (client: PoolClient) => {
    const dueRows = await client.query<{ id: number; revision: number }>(
      `SELECT id, revision
       FROM customer_conversations
       WHERE pending_grouping_until IS NOT NULL
         AND pending_grouping_until::timestamptz <= $1::timestamptz
         AND status = 'pending_reply'
       ORDER BY pending_grouping_until ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT $2`,
      [nowIso, activeConfig.maxConcurrency],
    );

    let promoted = 0;
    for (const conv of dueRows.rows) {
      const conversationId = Number(conv.id);
      const revision = Number(conv.revision);

      await client.query(
        `UPDATE customer_conversations
         SET pending_grouping_until = NULL, updated_at = $1
         WHERE id = $2`,
        [nowIso, conversationId],
      );

      const existing = await client.query<{ id: number }>(
        `SELECT id FROM customer_reply_proposals
         WHERE conversation_id = $1
           AND base_revision = $2
           AND status IN ('queued', 'analyzing', 'ready', 'needs_clarification')
         LIMIT 1`,
        [conversationId, revision],
      );
      if (existing.rows[0]) continue;

      const recentInbound = await client.query<{ id: number }>(
        `SELECT id FROM customer_messages
         WHERE conversation_id = $1 AND direction = 'inbound'
         ORDER BY occurred_at DESC, id DESC
         LIMIT 10`,
        [conversationId],
      );
      const sourceMessageIds = recentInbound.rows.map((row) => Number(row.id)).reverse();
      const runId = randomUUID();

      const inserted = await client.query<{ id: number }>(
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
           $6, NULL, NULL, 0,
           NULL, $7, NULL, NULL, NULL, NULL,
           $7, $7
         )
         RETURNING id`,
        [
          conversationId,
          revision,
          runId,
          JSON.stringify(sourceMessageIds),
          activeConfig.instructionVersionId,
          activeConfig.modelProfileId,
          nowIso,
        ],
      );

      await emitEvent(client, {
        conversationId,
        eventType: "proposal_updated",
        conversationRevision: revision,
        payload: {
          proposalId: Number(inserted.rows[0].id),
          runId,
          status: "queued",
          baseRevision: revision,
          source: "grouping_window",
        },
        now: nowIso,
      });
      promoted += 1;
    }

    return promoted;
  });
}

type ClaimedProposal = {
  id: number;
  conversationId: number;
  baseRevision: number;
  runId: string;
  attempts: number;
  leaseToken: string;
  operatorGuidance: string | null;
  selectedOrderId: number | null;
};

async function claimQueuedProposals(
  db: MessagingDatabase,
  activeConfig: ActiveRuntimeConfig,
  nowIso: string,
): Promise<ClaimedProposal[]> {
  if (activeConfig.proposalsPaused) return [];

  return db.transaction(async (client: PoolClient) => {
    const inFlightRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::integer AS count FROM customer_reply_proposals WHERE status = 'analyzing'`,
    );
    const inFlight = Number(inFlightRes.rows[0]?.count ?? 0);
    const slots = Math.max(0, activeConfig.maxConcurrency - inFlight);
    if (slots === 0) return [];

    const candidates = await client.query<Record<string, unknown>>(
      `SELECT p.id, p.conversation_id, p.base_revision, p.run_id, p.attempts,
              p.operator_guidance, p.selected_order_id
       FROM customer_reply_proposals p
       JOIN customer_conversations c ON c.id = p.conversation_id
       WHERE p.status = 'queued'
         AND p.attempts < $1
         AND p.base_revision = c.revision
         AND (p.next_attempt_at IS NULL OR p.next_attempt_at::timestamptz <= $2::timestamptz)
       ORDER BY p.created_at ASC, p.id ASC
       FOR UPDATE OF p SKIP LOCKED
       LIMIT $3`,
      [MESSAGING_LIMITS.maxProposalAttempts, nowIso, slots],
    );

    const claimed: ClaimedProposal[] = [];
    for (const row of candidates.rows) {
      const leaseToken = randomUUID();
      const updated = await client.query<{ attempts: number }>(
        `UPDATE customer_reply_proposals
         SET status = 'analyzing',
             attempts = attempts + 1,
             lease_token = $1,
             started_at = $2,
             error_code = NULL,
             error_message = NULL,
             updated_at = $2
         WHERE id = $3
         RETURNING attempts`,
        [leaseToken, nowIso, Number(row.id)],
      );
      const item: ClaimedProposal = {
        id: Number(row.id),
        conversationId: Number(row.conversation_id),
        baseRevision: Number(row.base_revision),
        runId: String(row.run_id),
        attempts: Number(updated.rows[0].attempts),
        leaseToken,
        operatorGuidance: row.operator_guidance == null ? null : String(row.operator_guidance),
        selectedOrderId: row.selected_order_id == null ? null : Number(row.selected_order_id),
      };
      claimed.push(item);

      await emitEvent(client, {
        conversationId: item.conversationId,
        eventType: "proposal_updated",
        conversationRevision: item.baseRevision,
        payload: {
          proposalId: item.id,
          runId: item.runId,
          status: "analyzing",
          baseRevision: item.baseRevision,
          attempt: item.attempts,
        },
        now: nowIso,
      });
    }

    return claimed;
  });
}

async function executeClaimedProposal(
  proposal: ClaimedProposal,
  activeConfig: ActiveRuntimeConfig,
  deps: CustomerMessagingWorkerDeps,
): Promise<void> {
  const db = deps.db ?? getDatabase();
  const contextPort = createDomainContextPort({
    db,
    activeConfigPort: deps.activeConfigPort,
  });
  const replyRuntimePort = resolveReplyRuntimePort(deps);
  const retryBackoffMs = deps.retryBackoffMs ?? 15_000;

  const context = await contextPort.buildAuthorizedContext({
    conversationId: proposal.conversationId,
    selectedOrderId: proposal.selectedOrderId,
    operatorGuidance: proposal.operatorGuidance,
  });

  if (context.conversationRevision !== proposal.baseRevision) {
    const nowIso = nowDate(deps).toISOString();
    await db.transaction(async (client: PoolClient) => {
      await client.query(
        `UPDATE customer_reply_proposals
         SET status = 'stale', lease_token = NULL, finished_at = COALESCE(finished_at, $1), updated_at = $1
         WHERE id = $2 AND status = 'analyzing' AND lease_token = $3`,
        [nowIso, proposal.id, proposal.leaseToken],
      );
      await emitEvent(client, {
        conversationId: proposal.conversationId,
        eventType: "proposal_updated",
        conversationRevision: context.conversationRevision,
        payload: { proposalId: proposal.id, runId: proposal.runId, status: "stale" },
        now: nowIso,
      });
    });
    return;
  }

  const callbackUrl = deps.callbackUrl ?? process.env.SALVACEL_CUSTOMER_AI_CALLBACK_URL ?? undefined;
  const runtimeInput = runtimeProposalInputSchema.parse({
    runId: proposal.runId,
    context,
    instructionVersionId: activeConfig.instructionVersionId,
    instructionVersionNumber: activeConfig.instructionVersionNumber,
    instructionManifestHash: activeConfig.instructionManifestHash,
    modelProfile: activeConfig.selectedModelProfile,
    timeoutMs: activeConfig.aiTimeoutMs,
    ...(callbackUrl ? { callbackUrl } : {}),
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), activeConfig.aiTimeoutMs);

  try {
    const result = await replyRuntimePort.generateProposal(runtimeInput, controller.signal);
    if (result.mode === "synchronous") {
      if (!result.proposal) {
        throw new Error("El runtime síncrono no devolvió una propuesta válida.");
      }
      await receiveAgentProposalCallback(result.proposal, deps);
    }
    // In async_callback mode, leave status='analyzing' awaiting POST /api/customer-messaging/agent-results.
  } catch (error) {
    const finishDate = nowDate(deps);
    const finishIso = finishDate.toISOString();
    const rawMessage = error instanceof Error ? error.message : "Error desconocido en el runtime de IA.";
    const isNotConfigured = rawMessage.includes("NOT_CONFIGURED");
    const isAbort = error instanceof Error && error.name === "AbortError";
    const errorCode = isNotConfigured ? "NOT_CONFIGURED" : (isAbort ? "TIMEOUT" : "AI_UNAVAILABLE");
    const shouldRetry = !isNotConfigured && proposal.attempts < MESSAGING_LIMITS.maxProposalAttempts;
    const nextStatus = shouldRetry ? "queued" : "failed";
    const nextAttemptAt = shouldRetry
      ? new Date(finishDate.getTime() + proposal.attempts * retryBackoffMs).toISOString()
      : null;

    await db.transaction(async (client: PoolClient) => {
      const updated = await client.query<{ id: number }>(
        `UPDATE customer_reply_proposals
         SET status = $1::text,
             lease_token = NULL,
             next_attempt_at = $2,
             finished_at = CASE WHEN $1::text = 'failed' THEN $3 ELSE finished_at END,
             error_code = $4,
             error_message = $5,
             updated_at = $3
         WHERE id = $6 AND status = 'analyzing' AND lease_token = $7
         RETURNING id`,
        [nextStatus, nextAttemptAt, finishIso, errorCode, rawMessage.slice(0, 500), proposal.id, proposal.leaseToken],
      );
      if (updated.rows[0]) {
        await emitEvent(client, {
          conversationId: proposal.conversationId,
          eventType: "proposal_updated",
          conversationRevision: proposal.baseRevision,
          payload: {
            proposalId: proposal.id,
            runId: proposal.runId,
            status: nextStatus,
            errorCode,
            attempt: proposal.attempts,
            retryScheduled: shouldRetry,
          },
          now: finishIso,
        });
      }
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function claimApprovedOutboundJobs(
  db: MessagingDatabase,
  limit: number,
  nowIso: string,
): Promise<ClaimedOutboundJob[]> {
  return db.transaction(async (client: PoolClient) => {
    // SAFETY INVARIANT: Only claim state='approved' with reconcile_required=0 and attempts < max_attempts.
    // NEVER claim 'unknown', 'failed', or reconcile_required=1 jobs!
    const candidates = await client.query<Record<string, unknown>>(
      `SELECT j.id, j.message_id, j.conversation_id
       FROM customer_outbound_jobs j
       WHERE j.state = 'approved'
         AND j.reconcile_required = 0
         AND j.attempts < j.max_attempts
         AND (j.next_attempt_at IS NULL OR j.next_attempt_at::timestamptz <= $1::timestamptz)
       ORDER BY j.created_at ASC, j.id ASC
       FOR UPDATE OF j SKIP LOCKED
       LIMIT $2`,
      [nowIso, limit],
    );

    const claimed: ClaimedOutboundJob[] = [];
    for (const candidate of candidates.rows) {
      const leaseToken = randomUUID();
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE customer_outbound_jobs
         SET state = 'sending',
             attempts = attempts + 1,
             lease_token = $1,
             started_at = $2,
             updated_at = $2
         WHERE id = $3
         RETURNING *`,
        [leaseToken, nowIso, Number(candidate.id)],
      );
      const job = updated.rows[0];
      if (!job) continue;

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
        [nowIso, Number(job.message_id)],
      );

      claimed.push({
        job,
        leaseToken,
        accountKey: String(context.account_key),
        externalChatId: String(context.external_chat_id),
        conversationRevision: Number(context.revision),
      });
    }

    return claimed;
  });
}

export async function processPendingOnce(
  deps: CustomerMessagingWorkerDeps = {},
): Promise<CustomerMessagingWorkerTickResult> {
  const db = deps.db ?? getDatabase();
  const currentNow = nowDate(deps);
  const nowIso = currentNow.toISOString();

  const activeConfig = await loadActiveRuntimeConfig({
    db,
    activeConfigPort: deps.activeConfigPort,
  });

  const proposalLeaseMs = deps.proposalLeaseMs ?? Math.max(activeConfig.aiTimeoutMs + 30_000, 90_000);
  const outboundLeaseMs = deps.outboundLeaseMs ?? 90_000;

  const recovery = await recoverLeasesAndSweepStale(db, currentNow, proposalLeaseMs, outboundLeaseMs);
  const promotedConversations = await promoteGroupedConversations(db, activeConfig, nowIso);
  const claimedProposals = await claimQueuedProposals(db, activeConfig, nowIso);
  const claimedOutboundJobs = await claimApprovedOutboundJobs(db, activeConfig.maxConcurrency, nowIso);

  await Promise.allSettled([
    ...claimedProposals.map((proposal) => executeClaimedProposal(proposal, activeConfig, deps)),
    ...claimedOutboundJobs.map((claimed) => executeClaimedOutboundJob(claimed, deps)),
  ]);

  const summary: CustomerMessagingWorkerTickResult = {
    promotedConversations,
    recoveredExpiredProposalLeases: recovery.recoveredExpiredProposalLeases,
    reconciledExpiredOutboundLeases: recovery.reconciledExpiredOutboundLeases,
    sweptStaleProposals: recovery.sweptStaleProposals,
    processedProposals: claimedProposals.length,
    processedOutboundJobs: claimedOutboundJobs.length,
    proposalsPaused: activeConfig.proposalsPaused,
  };

  const state = getWorkerState();
  state.lastTickAt = nowIso;
  state.lastError = null;
  state.lastSummary = summary;
  return summary;
}

export function startCustomerMessagingWorker(deps: CustomerMessagingWorkerDeps = {}): void {
  const state = getWorkerState();
  if (state.timer) return;

  const pollIntervalMs = Math.max(500, Math.min(deps.pollIntervalMs ?? 2_000, 30_000));
  const runTick = async () => {
    if (state.tickInFlight) return;
    state.tickInFlight = true;
    try {
      await processPendingOnce(deps);
    } catch (error) {
      state.lastError = error instanceof Error ? error.message.slice(0, 300) : "UnknownWorkerError";
      console.error("customer-messaging-worker", error instanceof Error ? error.name : "UnknownError");
    } finally {
      state.tickInFlight = false;
    }
  };

  void runTick();
  state.timer = setInterval(() => {
    void runTick();
  }, pollIntervalMs);
  state.timer.unref();
}

export function stopCustomerMessagingWorker(): void {
  const state = getWorkerState();
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

export function getCustomerMessagingWorkerStatus(): CustomerMessagingWorkerStatus {
  const state = getWorkerState();
  return {
    running: state.timer !== null,
    tickInFlight: state.tickInFlight,
    lastTickAt: state.lastTickAt,
    lastError: state.lastError,
    lastSummary: state.lastSummary,
  };
}
