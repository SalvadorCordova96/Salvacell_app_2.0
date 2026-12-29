import type { PoolClient } from "pg";
import { getDatabase } from "@/db";
import {
  CUSTOMER_MESSAGING_TIMEZONE,
  MESSAGING_LIMITS,
  authorizedCustomerContextSchema,
  authorizedOrderReferenceSchema,
  type AuthorizedCustomerContext,
  type AuthorizedOrderReference,
  type DomainContextPort,
  type DomainContextTurn,
  type IdentityStatus,
  type MessageDirection,
  type MessageOrigin,
} from "@/shared/customer-messaging/contracts";
import type { ActiveMessagingConfigPort } from "@/shared/customer-messaging/ports";
import { CustomerMessagingDomainError } from "./errors";
import {
  formatOrderFolio,
  loadActiveRuntimeConfig,
  parseAttachments,
  parsePositiveIntIds,
  summarizeAttachmentForContext,
  type MessagingDatabase,
} from "./helpers";

export interface DomainContextDependencies {
  db?: MessagingDatabase;
  activeConfigPort?: ActiveMessagingConfigPort | null;
}

export interface CrmCustomerMessagingConversationSummary {
  conversationId: number;
  accountKey: string;
  channel: "whatsapp";
  status: "open" | "pending_reply" | "resolved";
  contactPhoneRaw: string;
  lastMessageAt: string | null;
  lastMessagePreview: string;
  messageCount: number;
  unreadCount: number;
  updatedAt: string;
  recentMessages: Array<{
    id: number;
    direction: MessageDirection;
    origin: MessageOrigin;
    bodyText: string;
    deliveryState: string;
    hasAttachments: boolean;
    occurredAt: string;
  }>;
}

export interface CrmCustomerMessagingHistory {
  customerId: number;
  totalConversations: number;
  conversations: CrmCustomerMessagingConversationSummary[];
}

const PUBLIC_ORDER_TOTAL_SQL = "COALESCE(o.customer_total_cents, o.service_cents + o.parts_cents + o.review_cents)";
const PUBLIC_ORDER_PAID_SQL = "COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.order_id = o.id AND p.voided_at IS NULL), 0)";

export async function loadAuthorizedOrdersForConfirmedCustomer(
  client: PoolClient,
  customerId: number,
  options?: { selectedOrderId?: number | null; limit?: number; folioPrefix?: string },
): Promise<AuthorizedOrderReference[]> {
  const limit = Math.min(Math.max(options?.limit ?? 10, 1), 20);
  const folioPrefix = options?.folioPrefix ?? await loadOrderFolioPrefix(client);
  const values: unknown[] = [customerId];
  let selectedFilter = "";
  if (options?.selectedOrderId != null) {
    values.push(options.selectedOrderId);
    selectedFilter = ` AND o.id = $${values.length}`;
  }
  values.push(limit);

  // SECURITY: Select ONLY public customer-facing order fields.
  // Never select part_cost_cents, internal_cost_cents, supplier data, unlock_code,
  // imei, internal notes, or financial tables.
  const rows = await client.query<Record<string, unknown>>(
    `SELECT
       o.id,
       o.status,
       o.brand,
       o.model,
       o.repair_type,
       o.problem,
       o.promised_date,
       o.currency,
       ${PUBLIC_ORDER_TOTAL_SQL}::integer AS public_total_cents,
       ${PUBLIC_ORDER_PAID_SQL}::integer AS paid_cents,
       (${PUBLIC_ORDER_TOTAL_SQL} - ${PUBLIC_ORDER_PAID_SQL})::integer AS due_cents,
       (
         SELECT string_agg(r.repair_type, ', ' ORDER BY r.position ASC, r.id ASC)
         FROM order_repairs r
         WHERE r.order_id = o.id AND length(trim(r.repair_type)) > 0
       ) AS repair_types_summary
     FROM orders o
     WHERE o.customer_id = $1${selectedFilter}
     ORDER BY
       CASE WHEN o.status IN ('entregada', 'cancelada') THEN 1 ELSE 0 END ASC,
       o.updated_at DESC,
       o.id DESC
     LIMIT $${values.length}`,
    values,
  );

  return rows.rows.map((row) => {
    const orderId = Number(row.id);
    const publicTotalCents = Math.max(0, Number(row.public_total_cents ?? 0));
    const paidCents = Math.max(0, Number(row.paid_cents ?? 0));
    const dueCents = Number(row.due_cents ?? publicTotalCents - paidCents);
    const repairSummary = (
      String(row.repair_types_summary ?? "").trim()
      || String(row.repair_type ?? "").trim()
      || String(row.problem ?? "").trim()
      || "Reparación general"
    ).slice(0, 400);

    return authorizedOrderReferenceSchema.parse({
      orderId,
      folio: formatOrderFolio(orderId, folioPrefix),
      status: row.status,
      brand: String(row.brand ?? "").slice(0, 120),
      model: String(row.model ?? "").slice(0, 120),
      repairSummary,
      promisedDate: row.promised_date == null ? null : String(row.promised_date).slice(0, 40),
      currency: row.currency === "USD" ? "USD" : "MXN",
      publicTotalCents,
      paidCents,
      dueCents,
    });
  });
}

export async function loadOrderFolioPrefix(client: PoolClient): Promise<string> {
  const row = await client.query<{ folio_prefix_order?: string }>(
    `SELECT folio_prefix_order FROM settings WHERE id = 1`,
  );
  const raw = String(row.rows[0]?.folio_prefix_order ?? "").trim();
  return raw ? raw.slice(0, 12) : "SC";
}

export function createDomainContextPort(deps: DomainContextDependencies = {}): DomainContextPort {
  const db = deps.db ?? getDatabase();

  return {
    async buildAuthorizedContext(input: {
      conversationId: number;
      selectedOrderId?: number | null;
      operatorGuidance?: string | null;
    }): Promise<AuthorizedCustomerContext> {
      if (!Number.isSafeInteger(input.conversationId) || input.conversationId < 1) {
        throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de conversación no es válido.");
      }

      const activeConfig = await loadActiveRuntimeConfig({
        db,
        activeConfigPort: deps.activeConfigPort,
      });

      return db.transaction(async (client: PoolClient) => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");

        const convResult = await client.query<Record<string, unknown>>(
          `SELECT id, revision, identity_status, customer_id, candidate_customer_ids
           FROM customer_conversations
           WHERE id = $1`,
          [input.conversationId],
        );
        const conv = convResult.rows[0];
        if (!conv) {
          throw new CustomerMessagingDomainError("NOT_FOUND", "La conversación no existe.");
        }

        const identityStatus = String(conv.identity_status) as IdentityStatus;
        const rawCustomerId = conv.customer_id == null ? null : Number(conv.customer_id);
        const candidateIds = parsePositiveIntIds(conv.candidate_customer_ids, 20);

        let confirmedCustomer: { customerId: number; firstName: string } | null = null;
        let authorizedOrders: AuthorizedOrderReference[] = [];

        // SECURITY: Only confirmed conversations expose firstName and public order status/totals.
        // Unmatched or ambiguous conversations NEVER expose customer PII or orders.
        if (identityStatus === "confirmed" && rawCustomerId !== null) {
          const customerResult = await client.query<{ id: number; first_name: string }>(
            `SELECT id, first_name FROM customers WHERE id = $1`,
            [rawCustomerId],
          );
          const customerRow = customerResult.rows[0];
          if (customerRow) {
            confirmedCustomer = {
              customerId: Number(customerRow.id),
              firstName: String(customerRow.first_name ?? "").trim().slice(0, 120),
            };
            authorizedOrders = await loadAuthorizedOrdersForConfirmedCustomer(client, confirmedCustomer.customerId, {
              selectedOrderId: input.selectedOrderId ?? null,
              limit: 10,
            });
          }
        }

        const turnsResult = await client.query<Record<string, unknown>>(
          `SELECT id, direction, origin, body_text, attachments, occurred_at
           FROM customer_messages
           WHERE conversation_id = $1
           ORDER BY occurred_at DESC, id DESC
           LIMIT $2`,
          [input.conversationId, MESSAGING_LIMITS.maxRecentContextMessages],
        );

        const recentTurns: DomainContextTurn[] = turnsResult.rows.reverse().map((row) => {
          const attachments = parseAttachments(row.attachments);
          return {
            messageId: Number(row.id),
            direction: row.direction as MessageDirection,
            origin: row.origin as MessageOrigin,
            bodyText: String(row.body_text ?? "").slice(0, MESSAGING_LIMITS.maxMessageText),
            hasAttachments: attachments.length > 0,
            attachmentSummaries: attachments.slice(0, 10).map(summarizeAttachmentForContext),
            occurredAt: String(row.occurred_at),
          };
        });

        // SECURITY: Read only public workshop metadata from settings (no PIN hash/salt/internal configs).
        const settingsResult = await client.query<{
          workshop_name?: string;
          city?: string;
          timezone?: string;
        }>(
          `SELECT workshop_name, city, timezone FROM settings WHERE id = 1`,
        );
        const settingsRow = settingsResult.rows[0];

        const guidance = typeof input.operatorGuidance === "string" && input.operatorGuidance.trim()
          ? input.operatorGuidance.trim().slice(0, 500)
          : null;

        return authorizedCustomerContextSchema.parse({
          conversationId: Number(conv.id),
          conversationRevision: Number(conv.revision),
          identityStatus: confirmedCustomer ? "confirmed" : (identityStatus === "confirmed" ? "unmatched" : identityStatus),
          confirmedCustomer,
          candidateCount: candidateIds.length,
          authorizedOrders,
          recentTurns,
          workshopPublicInfo: {
            workshopName: (String(settingsRow?.workshop_name ?? "").trim() || "Salvacel").slice(0, 120),
            city: (String(settingsRow?.city ?? "").trim() || "Mexicali, Baja California").slice(0, 120),
            timezone: (String(settingsRow?.timezone ?? "").trim() || CUSTOMER_MESSAGING_TIMEZONE).slice(0, 64),
            hours: (activeConfig.activeVersion?.workshopHours ?? "").slice(0, 1000),
            publicKnowledge: (activeConfig.activeVersion?.publicKnowledge ?? "").slice(0, MESSAGING_LIMITS.maxPublicKnowledgeText),
          },
          activeRules: activeConfig.activeRules.slice(0, 50).map((rule) => ({
            id: rule.id,
            scope: rule.scope,
            scopeValue: rule.scopeValue,
            synthesizedRule: rule.synthesizedRule,
          })),
          operatorGuidance: guidance,
        });
      });
    },
  };
}

export async function buildAuthorizedContext(
  input: {
    conversationId: number;
    selectedOrderId?: number | null;
    operatorGuidance?: string | null;
  },
  deps?: DomainContextDependencies,
): Promise<AuthorizedCustomerContext> {
  return createDomainContextPort(deps).buildAuthorizedContext(input);
}

/**
 * CRM-4 integration point: returns confirmed WhatsApp conversation history
 * strictly scoped to a single customer profile. Unmatched or ambiguous
 * conversations are never included.
 */
export async function listCustomerMessagingHistoryForCrm(
  customerId: number,
  options?: { db?: MessagingDatabase; limit?: number; messagesPerConversation?: number },
): Promise<CrmCustomerMessagingHistory> {
  if (!Number.isSafeInteger(customerId) || customerId < 1) {
    throw new CustomerMessagingDomainError("VALIDATION_ERROR", "El identificador de cliente no es válido.");
  }
  const db = options?.db ?? getDatabase();
  const limit = Math.min(Math.max(options?.limit ?? 10, 1), 50);
  const messagesPerConversation = Math.min(Math.max(options?.messagesPerConversation ?? 5, 1), 20);

  return db.transaction(async (client: PoolClient) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");

    const countResult = await client.query<{ count: number }>(
      `SELECT COUNT(*)::integer AS count
       FROM customer_conversations
       WHERE customer_id = $1 AND identity_status = 'confirmed'`,
      [customerId],
    );

    const convRows = await client.query<Record<string, unknown>>(
      `SELECT
         c.id,
         a.account_key,
         a.channel,
         c.status,
         c.contact_phone_raw,
         c.last_message_at,
         c.last_message_preview,
         c.unread_count,
         c.updated_at,
         (SELECT COUNT(*)::integer FROM customer_messages m WHERE m.conversation_id = c.id) AS message_count
       FROM customer_conversations c
       JOIN customer_messaging_accounts a ON a.id = c.account_id
       WHERE c.customer_id = $1 AND c.identity_status = 'confirmed'
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC
       LIMIT $2`,
      [customerId, limit],
    );

    const conversations: CrmCustomerMessagingConversationSummary[] = [];
    for (const row of convRows.rows) {
      const conversationId = Number(row.id);
      const msgRows = await client.query<Record<string, unknown>>(
        `SELECT id, direction, origin, body_text, delivery_state, attachments, occurred_at
         FROM customer_messages
         WHERE conversation_id = $1
         ORDER BY occurred_at DESC, id DESC
         LIMIT $2`,
        [conversationId, messagesPerConversation],
      );
      conversations.push({
        conversationId,
        accountKey: String(row.account_key),
        channel: "whatsapp",
        status: row.status as "open" | "pending_reply" | "resolved",
        contactPhoneRaw: String(row.contact_phone_raw ?? ""),
        lastMessageAt: row.last_message_at == null ? null : String(row.last_message_at),
        lastMessagePreview: String(row.last_message_preview ?? ""),
        messageCount: Number(row.message_count ?? 0),
        unreadCount: Number(row.unread_count ?? 0),
        updatedAt: String(row.updated_at),
        recentMessages: msgRows.rows.reverse().map((msg) => ({
          id: Number(msg.id),
          direction: msg.direction as MessageDirection,
          origin: msg.origin as MessageOrigin,
          bodyText: String(msg.body_text ?? ""),
          deliveryState: String(msg.delivery_state),
          hasAttachments: parseAttachments(msg.attachments).length > 0,
          occurredAt: String(msg.occurred_at),
        })),
      });
    }

    return {
      customerId,
      totalConversations: Number(countResult.rows[0]?.count ?? 0),
      conversations,
    };
  });
}
