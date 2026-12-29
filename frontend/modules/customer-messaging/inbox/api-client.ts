import { z } from "zod";
import {
  approveAndSendRequestSchema,
  approveAndSendResponseSchema,
  assignConversationRequestSchema,
  authorizedOrderReferenceSchema,
  confirmCustomerRequestSchema,
  conversationEventsPageSchema,
  conversationListPageSchema,
  conversationListQuerySchema,
  conversationMessagesPageSchema,
  conversationSchema,
  customerMessagingApiErrorSchema,
  messagesPageQuerySchema,
  normalizeCustomerPhone,
  replyProposalSchema,
  requestProposalSchema,
  resolveConversationRequestSchema,
  type ApproveAndSendRequest,
  type ApproveAndSendResponse,
  type AssignConversationRequest,
  type AuthorizedOrderReference,
  type ChannelStatus,
  type ConfirmCustomerRequest,
  type Conversation,
  type ConversationEvent,
  type ConversationEventsPage,
  type ConversationListPage,
  type ConversationListQuery,
  type ConversationMessagesPage,
  type CustomerMessagingErrorCode,
  type DeliveryState,
  type Message,
  type MessagesPageQuery,
  type ReplyProposal,
  type RequestProposalInput,
  type ResolveConversationRequest,
} from "@/shared/customer-messaging/contracts";
import {
  SYNTHETIC_CHANNEL_STATUS,
  SYNTHETIC_CONVERSATION,
  SYNTHETIC_MESSAGE,
  SYNTHETIC_ORDER_REF,
  SYNTHETIC_PROPOSAL,
} from "@/shared/customer-messaging/fixtures";
import type {
  AssignConversationResponse,
  ConfirmCustomerResponse,
  CustomerMessagingTransport,
  RequestProposalResponse,
  ResolveConversationResponse,
} from "./types";

export const confirmCustomerResponseSchema = z
  .object({
    ok: z.literal(true),
    conversation: conversationSchema,
    authorizedOrders: z.array(authorizedOrderReferenceSchema),
  })
  .strict();

export const assignConversationResponseSchema = z
  .object({
    ok: z.literal(true),
    conversation: conversationSchema,
  })
  .strict();

export const resolveConversationResponseSchema = z
  .object({
    ok: z.literal(true),
    conversation: conversationSchema,
  })
  .strict();

export const requestProposalResponseSchema = z
  .object({
    ok: z.literal(true),
    action: z.enum(["generate", "regenerate", "discard"]),
    proposalsPaused: z.boolean(),
    message: z.string().max(500).nullable(),
    conversation: conversationSchema,
    proposal: replyProposalSchema.nullable(),
  })
  .strict();

export type ClientErrorCode =
  | CustomerMessagingErrorCode
  | "NETWORK_ERROR"
  | "INVALID_RESPONSE";

export class CustomerMessagingClientError extends Error {
  readonly status: number;
  readonly code: ClientErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ClientErrorCode,
    message: string,
    status: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CustomerMessagingClientError";
    this.code = code;
    this.status = status;
    this.details = details;
  }

  get isConflictRevision(): boolean {
    return this.code === "CONFLICT_REVISION";
  }

  get isDuplicateApproval(): boolean {
    return this.code === "DUPLICATE_APPROVAL";
  }

  get isUnauthorized(): boolean {
    return this.code === "UNAUTHORIZED" || this.status === 401;
  }

  get isForbidden(): boolean {
    return this.code === "FORBIDDEN" || this.status === 403;
  }

  get isNetworkError(): boolean {
    return this.code === "NETWORK_ERROR" || this.status === 0;
  }
}

export function isCustomerMessagingClientError(
  error: unknown,
): error is CustomerMessagingClientError {
  return error instanceof CustomerMessagingClientError;
}

export function toFriendlyErrorMessage(error: unknown, fallback: string): string {
  if (isCustomerMessagingClientError(error)) {
    return error.message || fallback;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

export type HttpTransportOptions = {
  basePath?: string;
  fetchFn?: typeof fetch;
};

async function parseJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function defaultErrorCodeForStatus(status: number): ClientErrorCode {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT_REVISION";
  if (status === 408 || status === 504) return "TIMEOUT";
  if (status === 400 || status === 422) return "VALIDATION_ERROR";
  if (status === 503) return "NOT_CONFIGURED";
  return "INTERNAL_ERROR";
}

async function requestAndParse<S extends z.ZodTypeAny>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  schema: S,
): Promise<z.output<S>> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      cache: "no-store",
      credentials: "same-origin",
      ...init,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    throw new CustomerMessagingClientError(
      "NETWORK_ERROR",
      "No se pudo conectar con Salvacel. Verifica tu red e intenta de nuevo.",
      0,
    );
  }

  const rawBody = await parseJsonSafe(response);

  if (!response.ok) {
    const parsedErr = customerMessagingApiErrorSchema.safeParse(rawBody);
    if (parsedErr.success) {
      throw new CustomerMessagingClientError(
        parsedErr.data.code,
        parsedErr.data.error,
        response.status,
        parsedErr.data.details,
      );
    }
    const fallbackMessage =
      rawBody &&
      typeof rawBody === "object" &&
      "error" in rawBody &&
      typeof (rawBody as { error?: unknown }).error === "string"
        ? (rawBody as { error: string }).error
        : `La solicitud falló con estado HTTP ${response.status}.`;
    throw new CustomerMessagingClientError(
      defaultErrorCodeForStatus(response.status),
      fallbackMessage,
      response.status,
    );
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    throw new CustomerMessagingClientError(
      "INVALID_RESPONSE",
      "El servidor devolvió una respuesta incompatible con el contrato de mensajería.",
      response.status,
      {
        issues: parsed.error.issues.slice(0, 6).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    );
  }

  return parsed.data;
}

export function createHttpCustomerMessagingTransport(
  options: HttpTransportOptions = {},
): CustomerMessagingTransport {
  const basePath = (options.basePath ?? "/api/customer-messaging").replace(/\/+$/, "");
  const fetchFn: typeof fetch =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));

  return {
    kind: "http",

    async listConversations(
      query: Partial<ConversationListQuery>,
      signal?: AbortSignal,
    ): Promise<ConversationListPage> {
      const normalized = conversationListQuerySchema.parse({
        status: query.status ?? "all",
        assignedTo: query.assignedTo ?? "all",
        query: query.query ?? "",
        ...(query.cursor ? { cursor: query.cursor } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
      });
      const params = new URLSearchParams();
      params.set("status", normalized.status);
      params.set("assignedTo", normalized.assignedTo);
      if (normalized.query) params.set("query", normalized.query);
      if (normalized.cursor) params.set("cursor", normalized.cursor);
      params.set("limit", String(normalized.limit));

      return requestAndParse(
        fetchFn,
        `${basePath}/conversations?${params.toString()}`,
        { method: "GET", signal },
        conversationListPageSchema,
      );
    },

    async getConversationMessages(
      conversationId: number,
      query?: Partial<MessagesPageQuery>,
      signal?: AbortSignal,
    ): Promise<ConversationMessagesPage> {
      const normalized = messagesPageQuerySchema.parse({
        ...(query?.cursor ? { cursor: query.cursor } : {}),
        ...(query?.limit ? { limit: query.limit } : {}),
      });
      const params = new URLSearchParams();
      if (normalized.cursor) params.set("cursor", normalized.cursor);
      params.set("limit", String(normalized.limit));

      return requestAndParse(
        fetchFn,
        `${basePath}/conversations/${conversationId}/messages?${params.toString()}`,
        { method: "GET", signal },
        conversationMessagesPageSchema,
      );
    },

    async confirmCustomer(
      conversationId: number,
      input: ConfirmCustomerRequest,
      signal?: AbortSignal,
    ): Promise<ConfirmCustomerResponse> {
      const body = confirmCustomerRequestSchema.parse(input);
      return requestAndParse(
        fetchFn,
        `${basePath}/conversations/${conversationId}/customer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
        confirmCustomerResponseSchema,
      );
    },

    async assignConversation(
      conversationId: number,
      input: AssignConversationRequest,
      signal?: AbortSignal,
    ): Promise<AssignConversationResponse> {
      const body = assignConversationRequestSchema.parse(input);
      return requestAndParse(
        fetchFn,
        `${basePath}/conversations/${conversationId}/assign`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
        assignConversationResponseSchema,
      );
    },

    async resolveConversation(
      conversationId: number,
      input: ResolveConversationRequest,
      signal?: AbortSignal,
    ): Promise<ResolveConversationResponse> {
      const body = resolveConversationRequestSchema.parse(input);
      return requestAndParse(
        fetchFn,
        `${basePath}/conversations/${conversationId}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
        resolveConversationResponseSchema,
      );
    },

    async requestProposal(
      conversationId: number,
      input: RequestProposalInput,
      signal?: AbortSignal,
    ): Promise<RequestProposalResponse> {
      const body = requestProposalSchema.parse(input);
      return requestAndParse(
        fetchFn,
        `${basePath}/conversations/${conversationId}/proposals`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
        requestProposalResponseSchema,
      );
    },

    async approveAndSend(
      conversationId: number,
      input: ApproveAndSendRequest,
      signal?: AbortSignal,
    ): Promise<ApproveAndSendResponse> {
      const body = approveAndSendRequestSchema.parse(input);
      return requestAndParse(
        fetchFn,
        `${basePath}/conversations/${conversationId}/approve-send`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
        approveAndSendResponseSchema,
      );
    },

    async getEvents(
      query: { cursor: number; limit?: number },
      signal?: AbortSignal,
    ): Promise<ConversationEventsPage> {
      const params = new URLSearchParams();
      params.set("cursor", String(Math.max(0, Math.floor(query.cursor))));
      if (query.limit) {
        params.set("limit", String(query.limit));
      }
      return requestAndParse(
        fetchFn,
        `${basePath}/events?${params.toString()}`,
        { method: "GET", signal },
        conversationEventsPageSchema,
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Explicit Simulated Transport (ONLY for isolated tests / storybook preview)
// ---------------------------------------------------------------------------

export type SimulatedTransportSeed = {
  actorId?: number;
  actorDisplayName?: string;
  conversations?: Conversation[];
  messagesByConversation?: Record<number, Message[]>;
  proposalsByConversation?: Record<number, ReplyProposal | null>;
  ordersByCustomerId?: Record<number, AuthorizedOrderReference[]>;
  channelStatus?: ChannelStatus;
  proposalsPaused?: boolean;
  approveDeliveryOutcome?: "accepted_by_channel" | "delivered" | "unknown" | "failed";
};

export interface SimulatedCustomerMessagingTransport extends CustomerMessagingTransport {
  readonly kind: "simulated";
  readonly simulatedLabel: string;
  injectInboundMessage(input: {
    conversationId: number;
    bodyText: string;
    attachments?: Message["attachments"];
  }): { conversation: Conversation; message: Message };
  setChannelStatus(status: Partial<ChannelStatus>): void;
  setProposal(conversationId: number, proposal: ReplyProposal | null): void;
  setApproveDeliveryOutcome(
    outcome: "accepted_by_channel" | "delivered" | "unknown" | "failed",
  ): void;
  getApproveCallCount(): number;
}

export function createSimulatedCustomerMessagingTransport(
  seed: SimulatedTransportSeed = {},
): SimulatedCustomerMessagingTransport {
  const defaultActorId = seed.actorId ?? 1;
  const defaultActorName = seed.actorDisplayName ?? "Operador Demo";
  const conversations = new Map<number, Conversation>();
  const messagesByConv = new Map<number, Message[]>();
  const proposalsByConv = new Map<number, ReplyProposal | null>();
  const ordersByCustomer = new Map<number, AuthorizedOrderReference[]>(
    Object.entries(seed.ordersByCustomerId ?? { 10: [SYNTHETIC_ORDER_REF] }).map(
      ([key, value]) => [Number(key), [...value]],
    ),
  );
  const events: ConversationEvent[] = [];
  const idempotencyRecords = new Map<
    string,
    { signature: string; response: ApproveAndSendResponse }
  >();

  let channelStatus: ChannelStatus = {
    ...SYNTHETIC_CHANNEL_STATUS,
    ...(seed.channelStatus ?? {}),
  };
  const proposalsPaused = seed.proposalsPaused ?? false;
  let approveDeliveryOutcome = seed.approveDeliveryOutcome ?? "accepted_by_channel";
  let nextEventSeq = 1;
  let nextMessageId = 100;
  let nextProposalId = 200;
  let nextOutboundJobId = 300;
  let approveCallCount = 0;

  const initialConversations = seed.conversations ?? [SYNTHETIC_CONVERSATION];
  for (const conv of initialConversations) {
    conversations.set(conv.id, { ...conv, candidates: [...conv.candidates] });
  }
  if (seed.messagesByConversation) {
    for (const [key, list] of Object.entries(seed.messagesByConversation)) {
      messagesByConv.set(Number(key), list.map((msg) => ({ ...msg })));
    }
  } else {
    messagesByConv.set(SYNTHETIC_CONVERSATION.id, [{ ...SYNTHETIC_MESSAGE }]);
  }
  if (seed.proposalsByConversation) {
    for (const [key, prop] of Object.entries(seed.proposalsByConversation)) {
      proposalsByConv.set(Number(key), prop ? { ...prop } : null);
    }
  } else {
    proposalsByConv.set(SYNTHETIC_CONVERSATION.id, { ...SYNTHETIC_PROPOSAL });
  }

  function pushEvent(
    eventType: ConversationEvent["eventType"],
    conversationId: number | null,
    conversationRevision: number | null,
    payload: Record<string, unknown>,
  ): void {
    events.push({
      seq: nextEventSeq++,
      conversationId,
      eventType,
      conversationRevision,
      payload,
      createdAt: new Date().toISOString(),
    });
  }

  function computeCounters(): { pendingCount: number; unreadCount: number } {
    let pendingCount = 0;
    let unreadCount = 0;
    for (const conv of conversations.values()) {
      if (conv.status === "pending_reply") pendingCount += 1;
      unreadCount += conv.unreadCount;
    }
    return { pendingCount, unreadCount };
  }

  function getConversationOrThrow(conversationId: number): Conversation {
    const conv = conversations.get(conversationId);
    if (!conv) {
      throw new CustomerMessagingClientError("NOT_FOUND", "La conversación no existe.", 404);
    }
    return conv;
  }

  function getAuthorizedOrdersForConversation(conv: Conversation): AuthorizedOrderReference[] {
    if (conv.identityStatus !== "confirmed" || conv.customerId === null) {
      return [];
    }
    return [...(ordersByCustomer.get(conv.customerId) ?? [])];
  }

  return {
    kind: "simulated",
    simulatedLabel: "Transporte simulado (pruebas aisladas)",

    async listConversations(query: Partial<ConversationListQuery>): Promise<ConversationListPage> {
      const normalized = conversationListQuerySchema.parse({
        status: query.status ?? "all",
        assignedTo: query.assignedTo ?? "all",
        query: query.query ?? "",
        ...(query.cursor ? { cursor: query.cursor } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
      });
      const offset = normalized.cursor ? Math.max(0, Number(normalized.cursor) || 0) : 0;
      const needle = normalized.query.toLowerCase();

      const filtered = [...conversations.values()]
        .filter((conv) => {
          if (normalized.status !== "all" && conv.status !== normalized.status) return false;
          if (normalized.assignedTo === "me" && conv.assignedUserId !== defaultActorId) return false;
          if (normalized.assignedTo === "unassigned" && conv.assignedUserId !== null) return false;
          if (needle) {
            const haystack = [
              conv.customerName ?? "",
              conv.contactDisplayName,
              conv.contactPhoneRaw,
              conv.lastMessagePreview,
            ]
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(needle)) return false;
          }
          return true;
        })
        .sort((a, b) => (b.lastMessageAt ?? b.updatedAt).localeCompare(a.lastMessageAt ?? a.updatedAt));

      const slice = filtered.slice(offset, offset + normalized.limit);
      const nextOffset = offset + slice.length;
      const { pendingCount, unreadCount } = computeCounters();

      return conversationListPageSchema.parse({
        items: slice,
        total: filtered.length,
        pendingCount,
        unreadCount,
        nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
      });
    },

    async getConversationMessages(
      conversationId: number,
      query?: Partial<MessagesPageQuery>,
    ): Promise<ConversationMessagesPage> {
      const conv = getConversationOrThrow(conversationId);
      const normalized = messagesPageQuerySchema.parse({
        ...(query?.cursor ? { cursor: query.cursor } : {}),
        ...(query?.limit ? { limit: query.limit } : {}),
      });
      const allMessages = messagesByConv.get(conversationId) ?? [];
      const endIndex = normalized.cursor
        ? Math.max(0, Math.min(allMessages.length, Number(normalized.cursor) || allMessages.length))
        : allMessages.length;
      const startIndex = Math.max(0, endIndex - normalized.limit);
      const pageMessages = allMessages.slice(startIndex, endIndex);
      const activeProposal = proposalsByConv.get(conversationId) ?? null;

      return conversationMessagesPageSchema.parse({
        conversation: conv,
        messages: pageMessages,
        activeProposal,
        authorizedOrders: getAuthorizedOrdersForConversation(conv),
        nextCursor: startIndex > 0 ? String(startIndex) : null,
      });
    },

    async confirmCustomer(
      conversationId: number,
      input: ConfirmCustomerRequest,
    ): Promise<ConfirmCustomerResponse> {
      const parsed = confirmCustomerRequestSchema.parse(input);
      const conv = getConversationOrThrow(conversationId);
      if (conv.revision !== parsed.expectedRevision) {
        throw new CustomerMessagingClientError(
          "CONFLICT_REVISION",
          "La conversación cambió mientras seleccionabas el cliente.",
          409,
          { currentRevision: conv.revision },
        );
      }

      const candidate =
        parsed.customerId !== null
          ? conv.candidates.find((c) => c.customerId === parsed.customerId) ?? null
          : null;
      const now = new Date().toISOString();
      const updated: Conversation = {
        ...conv,
        customerId: parsed.customerId,
        customerName: parsed.customerId !== null ? candidate?.displayName ?? `Cliente #${parsed.customerId}` : null,
        identityStatus:
          parsed.customerId !== null
            ? "confirmed"
            : conv.candidates.length >= 2
              ? "ambiguous"
              : "unmatched",
        revision: conv.revision + 1,
        hasPendingProposal: false,
        activeProposalStatus: null,
        updatedAt: now,
      };
      conversations.set(conversationId, updated);
      const existingProposal = proposalsByConv.get(conversationId);
      if (existingProposal) {
        proposalsByConv.set(conversationId, { ...existingProposal, status: "stale", updatedAt: now });
      }
      pushEvent("conversation_updated", conversationId, updated.revision, {
        customerId: updated.customerId,
        identityStatus: updated.identityStatus,
      });

      return confirmCustomerResponseSchema.parse({
        ok: true,
        conversation: updated,
        authorizedOrders: getAuthorizedOrdersForConversation(updated),
      });
    },

    async assignConversation(
      conversationId: number,
      input: AssignConversationRequest,
    ): Promise<AssignConversationResponse> {
      const parsed = assignConversationRequestSchema.parse(input);
      const conv = getConversationOrThrow(conversationId);
      if (conv.revision !== parsed.expectedRevision) {
        throw new CustomerMessagingClientError(
          "CONFLICT_REVISION",
          "La conversación cambió antes de actualizar el responsable.",
          409,
          { currentRevision: conv.revision },
        );
      }
      const now = new Date().toISOString();
      const updated: Conversation = {
        ...conv,
        assignedUserId: parsed.assignedUserId,
        assignedDisplayName:
          parsed.assignedUserId === null
            ? null
            : parsed.assignedUserId === defaultActorId
              ? defaultActorName
              : `Operador #${parsed.assignedUserId}`,
        revision: conv.revision + 1,
        updatedAt: now,
      };
      conversations.set(conversationId, updated);
      pushEvent("conversation_updated", conversationId, updated.revision, {
        assignedUserId: updated.assignedUserId,
      });
      return assignConversationResponseSchema.parse({ ok: true, conversation: updated });
    },

    async resolveConversation(
      conversationId: number,
      input: ResolveConversationRequest,
    ): Promise<ResolveConversationResponse> {
      const parsed = resolveConversationRequestSchema.parse(input);
      const conv = getConversationOrThrow(conversationId);
      if (conv.revision !== parsed.expectedRevision) {
        throw new CustomerMessagingClientError(
          "CONFLICT_REVISION",
          "La conversación cambió antes de actualizar su estado.",
          409,
          { currentRevision: conv.revision },
        );
      }
      const now = new Date().toISOString();
      const statusChanged = parsed.status !== conv.status;
      const updated: Conversation = {
        ...conv,
        status: parsed.status,
        unreadCount: parsed.markRead ? 0 : conv.unreadCount,
        revision: statusChanged ? conv.revision + 1 : conv.revision,
        hasPendingProposal: statusChanged ? false : conv.hasPendingProposal,
        activeProposalStatus: statusChanged ? null : conv.activeProposalStatus,
        updatedAt: now,
      };
      conversations.set(conversationId, updated);
      if (statusChanged) {
        const existingProposal = proposalsByConv.get(conversationId);
        if (existingProposal) {
          proposalsByConv.set(conversationId, { ...existingProposal, status: "stale", updatedAt: now });
        }
      }
      pushEvent("conversation_updated", conversationId, updated.revision, {
        status: updated.status,
        unreadCount: updated.unreadCount,
      });
      return resolveConversationResponseSchema.parse({ ok: true, conversation: updated });
    },

    async requestProposal(
      conversationId: number,
      input: RequestProposalInput,
    ): Promise<RequestProposalResponse> {
      const parsed = requestProposalSchema.parse(input);
      const conv = getConversationOrThrow(conversationId);
      if (conv.revision !== parsed.expectedRevision) {
        throw new CustomerMessagingClientError(
          "CONFLICT_REVISION",
          "La conversación cambió; actualiza antes de modificar la propuesta.",
          409,
          { currentRevision: conv.revision },
        );
      }
      const now = new Date().toISOString();
      if (parsed.action === "discard") {
        proposalsByConv.set(conversationId, null);
        const updated: Conversation = {
          ...conv,
          hasPendingProposal: false,
          activeProposalStatus: null,
          updatedAt: now,
        };
        conversations.set(conversationId, updated);
        pushEvent("proposal_updated", conversationId, updated.revision, { status: "discarded" });
        return requestProposalResponseSchema.parse({
          ok: true,
          action: "discard",
          proposalsPaused,
          message: "Propuesta descartada.",
          conversation: updated,
          proposal: null,
        });
      }

      if (proposalsPaused) {
        return requestProposalResponseSchema.parse({
          ok: true,
          action: parsed.action,
          proposalsPaused: true,
          message: "Las propuestas de IA están pausadas en configuración; puedes responder manualmente.",
          conversation: conv,
          proposal: null,
        });
      }

      const orders = getAuthorizedOrdersForConversation(conv);
      const chosenOrder = parsed.selectedOrderId
        ? orders.filter((o) => o.orderId === parsed.selectedOrderId)
        : orders.slice(0, 1);

      const proposal: ReplyProposal = {
        id: nextProposalId++,
        conversationId,
        baseRevision: conv.revision,
        runId: `sim-run-${nextProposalId}`,
        status: "ready",
        draftText: parsed.guidance
          ? `Hola${conv.customerName ? ` ${conv.customerName.split(" ")[0]}` : ""}, ${parsed.guidance} (propuesta simulada).`
          : `Hola${conv.customerName ? ` ${conv.customerName.split(" ")[0]}` : ""}, revisamos tu consulta y te confirmamos a la brevedad.`,
        explanation: parsed.guidance
          ? `Propuesta regenerada con indicación del operador: "${parsed.guidance}".`
          : "Propuesta generada por transporte simulado para pruebas aisladas.",
        doubts: conv.identityStatus !== "confirmed" ? ["Identidad del cliente aún sin confirmar."] : [],
        authorizedReferences: chosenOrder,
        sourceMessageIds: (messagesByConv.get(conversationId) ?? []).slice(-3).map((m) => m.id),
        instructionVersionId: 1,
        modelProfileId: "simulated",
        errorCode: null,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      };
      proposalsByConv.set(conversationId, proposal);
      const updated: Conversation = {
        ...conv,
        hasPendingProposal: true,
        activeProposalStatus: proposal.status,
        updatedAt: now,
      };
      conversations.set(conversationId, updated);
      pushEvent("proposal_updated", conversationId, updated.revision, {
        proposalId: proposal.id,
        status: proposal.status,
      });

      return requestProposalResponseSchema.parse({
        ok: true,
        action: parsed.action,
        proposalsPaused: false,
        message: null,
        conversation: updated,
        proposal,
      });
    },

    async approveAndSend(
      conversationId: number,
      input: ApproveAndSendRequest,
    ): Promise<ApproveAndSendResponse> {
      const parsed = approveAndSendRequestSchema.parse(input);
      approveCallCount += 1;

      const signature = [
        conversationId,
        parsed.proposalId ?? "manual",
        normalizeCustomerPhone(parsed.expectedRecipientPhone),
        parsed.finalText.trim(),
      ].join("|");

      const previous = idempotencyRecords.get(parsed.idempotencyKey);
      if (previous) {
        if (previous.signature !== signature) {
          throw new CustomerMessagingClientError(
            "DUPLICATE_APPROVAL",
            "La clave de idempotencia ya fue usada para otro texto o destinatario.",
            409,
          );
        }
        return approveAndSendResponseSchema.parse({
          ...previous.response,
          deduplicated: true,
        });
      }

      const conv = getConversationOrThrow(conversationId);
      if (conv.revision !== parsed.expectedRevision) {
        throw new CustomerMessagingClientError(
          "CONFLICT_REVISION",
          "La conversación cambió mientras revisabas; actualiza antes de aprobar y enviar.",
          409,
          { currentRevision: conv.revision },
        );
      }

      const expectedNorm = normalizeCustomerPhone(parsed.expectedRecipientPhone);
      const actualNorm = normalizeCustomerPhone(conv.contactPhoneNormalized || conv.contactPhoneRaw);
      if (!expectedNorm || expectedNorm !== actualNorm) {
        throw new CustomerMessagingClientError(
          "VALIDATION_ERROR",
          "El destinatario mostrado no coincide con el teléfono de esta conversación.",
          400,
        );
      }

      if (parsed.proposalId !== null) {
        const activeProp = proposalsByConv.get(conversationId);
        if (!activeProp || activeProp.id !== parsed.proposalId || activeProp.baseRevision !== conv.revision) {
          throw new CustomerMessagingClientError(
            "CONFLICT_REVISION",
            "La propuesta corresponde a una revisión anterior.",
            409,
          );
        }
        if (activeProp.status === "stale" || activeProp.status === "discarded" || activeProp.status === "failed") {
          throw new CustomerMessagingClientError(
            "CONFLICT_REVISION",
            "La propuesta está obsoleta o descartada.",
            409,
          );
        }
      }

      const now = new Date().toISOString();
      const deliveryState: DeliveryState = approveDeliveryOutcome;
      const reconcileRequired = deliveryState === "unknown";
      const message: Message = {
        id: nextMessageId++,
        conversationId,
        accountId: conv.accountId,
        externalMessageId:
          deliveryState === "accepted_by_channel" || deliveryState === "delivered"
            ? `wamid.sim.${nextMessageId}`
            : null,
        direction: "outbound",
        origin: parsed.proposalId !== null ? "operator_assisted" : "operator_manual",
        bodyText: parsed.finalText,
        attachments: [],
        deliveryState,
        actorUserId: defaultActorId,
        actorDisplayName: defaultActorName,
        proposalId: parsed.proposalId,
        idempotencyKey: parsed.idempotencyKey,
        reconcileRequired,
        errorCode: deliveryState === "failed" ? "CHANNEL_UNAVAILABLE" : null,
        errorMessage:
          deliveryState === "failed" ? "Fallo simulado del canal WhatsApp." : null,
        occurredAt: now,
        createdAt: now,
      };

      const thread = messagesByConv.get(conversationId) ?? [];
      messagesByConv.set(conversationId, [...thread, message]);
      proposalsByConv.set(conversationId, null);

      const updated: Conversation = {
        ...conv,
        status: "open",
        unreadCount: 0,
        revision: conv.revision + 1,
        lastMessageAt: now,
        lastMessagePreview: parsed.finalText.slice(0, 300),
        hasPendingProposal: false,
        activeProposalStatus: null,
        hasReconciliationPending: conv.hasReconciliationPending || reconcileRequired,
        updatedAt: now,
      };
      conversations.set(conversationId, updated);
      pushEvent("message_sent", conversationId, updated.revision, {
        messageId: message.id,
        deliveryState,
      });

      const response = approveAndSendResponseSchema.parse({
        ok: true,
        deduplicated: false,
        conversation: updated,
        message,
        outboundJobId: nextOutboundJobId++,
        deliveryState,
        reconcileRequired,
      });
      idempotencyRecords.set(parsed.idempotencyKey, { signature, response });
      return response;
    },

    async getEvents(query: { cursor: number; limit?: number }): Promise<ConversationEventsPage> {
      const limit = query.limit ?? 50;
      const filtered = events.filter((event) => event.seq > query.cursor);
      const slice = filtered.slice(0, limit);
      const nextCursor = slice.length > 0 ? slice[slice.length - 1].seq : query.cursor;
      const { pendingCount, unreadCount } = computeCounters();
      return conversationEventsPageSchema.parse({
        cursor: query.cursor,
        nextCursor,
        hasMore: filtered.length > limit,
        events: slice,
        pendingCount,
        unreadCount,
        channelStatus,
        serverTime: new Date().toISOString(),
      });
    },

    injectInboundMessage({ conversationId, bodyText, attachments = [] }) {
      const conv = getConversationOrThrow(conversationId);
      const now = new Date().toISOString();
      const message: Message = {
        id: nextMessageId++,
        conversationId,
        accountId: conv.accountId,
        externalMessageId: `wamid.in.sim.${nextMessageId}`,
        direction: "inbound",
        origin: "customer",
        bodyText,
        attachments,
        deliveryState: "received",
        actorUserId: null,
        actorDisplayName: null,
        proposalId: null,
        idempotencyKey: null,
        reconcileRequired: false,
        errorCode: null,
        errorMessage: null,
        occurredAt: now,
        createdAt: now,
      };
      const thread = messagesByConv.get(conversationId) ?? [];
      messagesByConv.set(conversationId, [...thread, message]);

      const existingProposal = proposalsByConv.get(conversationId);
      if (existingProposal) {
        proposalsByConv.set(conversationId, {
          ...existingProposal,
          status: "stale",
          updatedAt: now,
        });
      }

      const updated: Conversation = {
        ...conv,
        status: "pending_reply",
        unreadCount: conv.unreadCount + 1,
        revision: conv.revision + 1,
        lastMessageAt: now,
        lastInboundAt: now,
        lastMessagePreview: bodyText.slice(0, 300),
        hasPendingProposal: false,
        activeProposalStatus: existingProposal ? "stale" : null,
        updatedAt: now,
      };
      conversations.set(conversationId, updated);
      pushEvent("message_received", conversationId, updated.revision, {
        messageId: message.id,
      });
      return { conversation: updated, message };
    },

    setChannelStatus(status) {
      channelStatus = {
        ...channelStatus,
        ...status,
        checkedAt: new Date().toISOString(),
      };
      pushEvent("channel_status_updated", null, null, { state: channelStatus.state });
    },

    setProposal(conversationId, proposal) {
      const conv = getConversationOrThrow(conversationId);
      proposalsByConv.set(conversationId, proposal);
      const updated: Conversation = {
        ...conv,
        hasPendingProposal:
          proposal !== null &&
          (proposal.status === "ready" || proposal.status === "needs_clarification"),
        activeProposalStatus: proposal?.status ?? null,
        updatedAt: new Date().toISOString(),
      };
      conversations.set(conversationId, updated);
      pushEvent("proposal_updated", conversationId, updated.revision, {
        proposalId: proposal?.id ?? null,
        status: proposal?.status ?? "discarded",
      });
    },

    setApproveDeliveryOutcome(outcome) {
      approveDeliveryOutcome = outcome;
    },

    getApproveCallCount() {
      return approveCallCount;
    },
  };
}
