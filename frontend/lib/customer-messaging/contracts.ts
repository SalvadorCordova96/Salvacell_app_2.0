import { z } from "zod";

export const CUSTOMER_MESSAGING_CONTRACT_VERSION = "2026-11-28.v1" as const;
export const CUSTOMER_MESSAGING_TIMEZONE = "America/Tijuana" as const;

export const MESSAGING_LIMITS = {
  maxMessageText: 4000,
  maxProposalText: 4000,
  maxExplanationText: 1000,
  maxRuleText: 1000,
  maxReasonText: 500,
  maxInstructionsText: 16000,
  maxPublicKnowledgeText: 16000,
  maxPageLimit: 100,
  defaultPageLimit: 30,
  maxEventsLimit: 200,
  defaultEventsLimit: 50,
  minGroupingWindowSeconds: 0,
  maxGroupingWindowSeconds: 60,
  defaultGroupingWindowSeconds: 8,
  minAiTimeoutMs: 2000,
  maxAiTimeoutMs: 60000,
  defaultAiTimeoutMs: 20000,
  minMaxConcurrency: 1,
  maxMaxConcurrency: 8,
  defaultMaxConcurrency: 3,
  maxOutboundAttempts: 3,
  maxProposalAttempts: 3,
  maxAttachmentsPerMessage: 10,
  maxRecentContextMessages: 12,
  qrPollMinMs: 2000,
  eventsPollIntervalMs: 2500,
  eventsHiddenPollIntervalMs: 12000,
} as const;

export const messagingCurrencySchema = z.enum(["MXN", "USD"]);
export type MessagingCurrency = z.infer<typeof messagingCurrencySchema>;

export const isoTimestampSchema = z.string().min(10).max(64);

export const customerMessagingErrorCodeSchema = z.enum([
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_CONFIGURED",
  "CONFLICT_REVISION",
  "DUPLICATE_APPROVAL",
  "AMBIGUOUS_CUSTOMER",
  "CHANNEL_UNAVAILABLE",
  "CHANNEL_PLUGIN_MISSING",
  "AI_UNAVAILABLE",
  "TIMEOUT",
  "VALIDATION_ERROR",
  "NOT_FOUND",
  "PUBLISH_FAILED",
  "INTERNAL_ERROR",
]);
export type CustomerMessagingErrorCode = z.infer<typeof customerMessagingErrorCodeSchema>;

export const customerMessagingApiErrorSchema = z.object({
  error: z.string().min(1).max(500),
  code: customerMessagingErrorCodeSchema,
  details: z.record(z.string(), z.unknown()).optional(),
}).strict();
export type CustomerMessagingApiError = z.infer<typeof customerMessagingApiErrorSchema>;

export interface CredentialReference {
  envVar: string;
  kind: "secret_file" | "url" | "config_path" | "identifier";
  purpose: string;
  scope: "salvacel_server" | "openclaw_gateway" | "shared_volume";
  format: string;
  storageRef: string;
  requiredForRealOperation: boolean;
  missingBehavior: string;
}

export const CREDENTIAL_REFERENCES: readonly CredentialReference[] = [
  {
    envVar: "SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE",
    kind: "secret_file",
    purpose: "Autentica eventos y recibos entrantes del adaptador WhatsApp hacia POST /api/customer-messaging/channel/events.",
    scope: "salvacel_server",
    format: "Archivo UTF-8 con secreto aleatorio >= 32 caracteres (Docker secret / .local-secrets).",
    storageRef: "/run/secrets/salvacel_customer_channel_ingress_token",
    requiredForRealOperation: true,
    missingBehavior: "POST /api/customer-messaging/channel/events responde 503 NOT_CONFIGURED; no acepta tráfico no autenticado.",
  },
  {
    envVar: "SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE",
    kind: "secret_file",
    purpose: "Autentica intenciones aprobadas enviadas desde Salvacel al puente acotado de envío del canal.",
    scope: "salvacel_server",
    format: "Archivo UTF-8 con secreto aleatorio >= 32 caracteres.",
    storageRef: "/run/secrets/salvacel_customer_channel_send_token",
    requiredForRealOperation: true,
    missingBehavior: "ChannelPort reporta not_configured y los envíos reales quedan bloqueados.",
  },
  {
    envVar: "OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE",
    kind: "secret_file",
    purpose: "Autentica llamadas exclusivas de servidor hacia admin-http-rpc de OpenClaw (web.login.start, web.login.wait, channels.status, channels.logout).",
    scope: "salvacel_server",
    format: "Archivo UTF-8 con token de Gateway; nunca se serializa al navegador ni a logs.",
    storageRef: "/run/secrets/openclaw_gateway_admin_token",
    requiredForRealOperation: true,
    missingBehavior: "Controles de QR y estado del canal responden estado explícito not_configured.",
  },
  {
    envVar: "OPENCLAW_HOOK_TOKEN_FILE",
    kind: "secret_file",
    purpose: "Autentica invocaciones aisladas a /hooks/agent del Gateway OpenClaw para propuestas de IA.",
    scope: "salvacel_server",
    format: "Archivo UTF-8 con secreto aleatorio >= 32 caracteres (reutiliza secreto de hooks dedicado).",
    storageRef: "/run/secrets/openclaw_hook_token",
    requiredForRealOperation: true,
    missingBehavior: "El runtime OpenClaw reporta configuración pendiente; atención manual sigue operativa.",
  },
  {
    envVar: "SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE",
    kind: "secret_file",
    purpose: "Autentica la devolución de propuestas estructuradas desde el plugin salvacel-customer-replies hacia POST /api/customer-messaging/agent-results.",
    scope: "salvacel_server",
    format: "Archivo UTF-8 con secreto aleatorio >= 32 caracteres.",
    storageRef: "/run/secrets/salvacel_customer_ai_callback_token",
    requiredForRealOperation: true,
    missingBehavior: "POST /api/customer-messaging/agent-results rechaza toda llamada con 503 NOT_CONFIGURED.",
  },
  {
    envVar: "OPENCLAW_ADMIN_RPC_URL",
    kind: "url",
    purpose: "Endpoint privado HTTP de admin-http-rpc en OpenClaw Gateway.",
    scope: "salvacel_server",
    format: "URL privada en red salvacel-agent-link, p. ej. http://salvacel-openclaw-gateway:18789/api/v1/admin/rpc",
    storageRef: "compose.local.yaml / entorno local",
    requiredForRealOperation: true,
    missingBehavior: "QR y estado del canal reportan not_configured.",
  },
  {
    envVar: "OPENCLAW_CUSTOMER_SEND_URL",
    kind: "url",
    purpose: "Endpoint privado del puente acotado de envío aprobado de WhatsApp en OpenClaw.",
    scope: "salvacel_server",
    format: "URL privada en red salvacel-agent-link.",
    storageRef: "compose.local.yaml / entorno local",
    requiredForRealOperation: true,
    missingBehavior: "Los envíos aprobados fallan de forma explícita con NOT_CONFIGURED salvo modo simulado de prueba.",
  },
  {
    envVar: "OPENCLAW_HOOK_URL",
    kind: "url",
    purpose: "Endpoint /hooks/agent de OpenClaw Gateway.",
    scope: "salvacel_server",
    format: "URL privada en red salvacel-agent-link, p. ej. http://salvacel-openclaw-gateway:18789/hooks/agent",
    storageRef: "compose.local.yaml / entorno local",
    requiredForRealOperation: true,
    missingBehavior: "El perfil OpenClaw reporta AI_UNAVAILABLE; la bandeja manual continúa funcionando.",
  },
  {
    envVar: "OPENCLAW_CUSTOMER_AGENT_ID",
    kind: "identifier",
    purpose: "Identificador del agente dedicado de atención a clientes en OpenClaw.",
    scope: "salvacel_server",
    format: "Identificador slug, valor previsto: salvacel-customer-replies",
    storageRef: "compose.local.yaml / entorno local",
    requiredForRealOperation: true,
    missingBehavior: "Impide despachar propuestas al agente de clientes para evitar caer al agente por defecto.",
  },
  {
    envVar: "SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR",
    kind: "config_path",
    purpose: "Directorio del volumen dedicado montado :rw en Salvacel y :ro en OpenClaw para publicar instrucciones atómicamente.",
    scope: "shared_volume",
    format: "Ruta de directorio local o volumen Docker (en pruebas apunta a directorio temporal).",
    storageRef: "/var/lib/salvacel/customer-agent-workspace",
    requiredForRealOperation: true,
    missingBehavior: "Publicar instrucciones devuelve PUBLISH_FAILED y conserva la versión activa previa.",
  },
  {
    envVar: "LOCAL_LLM_URL",
    kind: "url",
    purpose: "Endpoint loopback opcional del modelo local candidato (p. ej. Gemma 4 E4B) para benchmark/perfil local.",
    scope: "salvacel_server",
    format: "URL loopback HTTP (127.0.0.1).",
    storageRef: "Entorno local",
    requiredForRealOperation: false,
    missingBehavior: "El perfil local se marca no disponible; no bloquea OpenClaw ni atención manual.",
  },
] as const;

// ---------------------------------------------------------------------------
// 1. Conversation, Message, Attachments, Customer Identity
// ---------------------------------------------------------------------------

export const identityStatusSchema = z.enum(["unmatched", "ambiguous", "confirmed"]);
export type IdentityStatus = z.infer<typeof identityStatusSchema>;

export const conversationStatusSchema = z.enum(["open", "pending_reply", "resolved"]);
export type ConversationStatus = z.infer<typeof conversationStatusSchema>;

export const attachmentKindSchema = z.enum(["image", "audio", "video", "document", "sticker", "other"]);
export type AttachmentKind = z.infer<typeof attachmentKindSchema>;

export const attachmentMetadataSchema = z.object({
  externalId: z.string().max(160).nullable().default(null),
  kind: attachmentKindSchema,
  mimeType: z.string().max(120).nullable().default(null),
  fileName: z.string().max(240).nullable().default(null),
  sizeBytes: z.number().int().nonnegative().nullable().default(null),
  caption: z.string().max(1000).nullable().default(null),
  requiresManualAttention: z.literal(true).default(true),
}).strict();
export type AttachmentMetadata = z.infer<typeof attachmentMetadataSchema>;

export const customerCandidateSchema = z.object({
  customerId: z.number().int().positive(),
  displayName: z.string().min(1).max(200),
  phone: z.string().max(64),
  phoneAdditional: z.string().max(64).default(""),
  openOrdersCount: z.number().int().nonnegative().default(0),
}).strict();
export type CustomerCandidate = z.infer<typeof customerCandidateSchema>;

export const messageDirectionSchema = z.enum(["inbound", "outbound"]);
export type MessageDirection = z.infer<typeof messageDirectionSchema>;

export const messageOriginSchema = z.enum([
  "customer",
  "operator_manual",
  "operator_assisted",
  "phone_sync",
  "system",
]);
export type MessageOrigin = z.infer<typeof messageOriginSchema>;

export const deliveryStateSchema = z.enum([
  "received",
  "queued",
  "sending",
  "accepted_by_channel",
  "delivered",
  "read",
  "failed",
  "unknown",
]);
export type DeliveryState = z.infer<typeof deliveryStateSchema>;

export const messageSchema = z.object({
  id: z.number().int().positive(),
  conversationId: z.number().int().positive(),
  accountId: z.number().int().positive(),
  externalMessageId: z.string().max(200).nullable(),
  direction: messageDirectionSchema,
  origin: messageOriginSchema,
  bodyText: z.string().max(MESSAGING_LIMITS.maxMessageText),
  attachments: z.array(attachmentMetadataSchema).max(MESSAGING_LIMITS.maxAttachmentsPerMessage),
  deliveryState: deliveryStateSchema,
  actorUserId: z.number().int().positive().nullable(),
  actorDisplayName: z.string().max(120).nullable().default(null),
  proposalId: z.number().int().positive().nullable(),
  idempotencyKey: z.string().max(160).nullable(),
  reconcileRequired: z.boolean().default(false),
  errorCode: z.string().max(80).nullable().default(null),
  errorMessage: z.string().max(500).nullable().default(null),
  occurredAt: isoTimestampSchema,
  createdAt: isoTimestampSchema,
}).strict();
export type Message = z.infer<typeof messageSchema>;

// ---------------------------------------------------------------------------
// 2. ReplyProposal & Authorized References (No internal costs/margins/personal finance)
// ---------------------------------------------------------------------------

export const proposalStatusSchema = z.enum([
  "queued",
  "analyzing",
  "ready",
  "needs_clarification",
  "stale",
  "approved",
  "discarded",
  "failed",
]);
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

export const authorizedOrderReferenceSchema = z.object({
  orderId: z.number().int().positive(),
  folio: z.string().min(1).max(40),
  status: z.enum(["nueva", "proceso", "esperando_refaccion", "terminada", "entregada", "cancelada"]),
  brand: z.string().max(120),
  model: z.string().max(120),
  repairSummary: z.string().max(400),
  promisedDate: z.string().max(40).nullable(),
  currency: messagingCurrencySchema,
  publicTotalCents: z.number().int().nonnegative(),
  paidCents: z.number().int().nonnegative(),
  dueCents: z.number().int(),
}).strict();
export type AuthorizedOrderReference = z.infer<typeof authorizedOrderReferenceSchema>;

export const replyProposalSchema = z.object({
  id: z.number().int().positive(),
  conversationId: z.number().int().positive(),
  baseRevision: z.number().int().nonnegative(),
  runId: z.string().min(1).max(120),
  status: proposalStatusSchema,
  draftText: z.string().max(MESSAGING_LIMITS.maxProposalText),
  explanation: z.string().max(MESSAGING_LIMITS.maxExplanationText),
  doubts: z.array(z.string().max(300)).max(10),
  authorizedReferences: z.array(authorizedOrderReferenceSchema).max(20),
  sourceMessageIds: z.array(z.number().int().positive()).max(30),
  instructionVersionId: z.number().int().positive().nullable(),
  modelProfileId: z.string().max(120).nullable(),
  errorCode: z.string().max(80).nullable(),
  errorMessage: z.string().max(500).nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}).strict();
export type ReplyProposal = z.infer<typeof replyProposalSchema>;

export const conversationSchema = z.object({
  id: z.number().int().positive(),
  accountId: z.number().int().positive(),
  accountKey: z.string().min(1).max(80),
  channel: z.literal("whatsapp"),
  externalChatId: z.string().min(1).max(200),
  contactPhoneRaw: z.string().max(64),
  contactPhoneNormalized: z.string().max(32),
  contactDisplayName: z.string().max(200),
  customerId: z.number().int().positive().nullable(),
  customerName: z.string().max(200).nullable(),
  identityStatus: identityStatusSchema,
  candidates: z.array(customerCandidateSchema).max(20),
  status: conversationStatusSchema,
  assignedUserId: z.number().int().positive().nullable(),
  assignedDisplayName: z.string().max(120).nullable(),
  unreadCount: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  lastMessageAt: isoTimestampSchema.nullable(),
  lastMessagePreview: z.string().max(300),
  lastInboundAt: isoTimestampSchema.nullable(),
  hasPendingProposal: z.boolean(),
  activeProposalStatus: proposalStatusSchema.nullable(),
  hasReconciliationPending: z.boolean(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}).strict();
export type Conversation = z.infer<typeof conversationSchema>;

export const conversationListQuerySchema = z.object({
  status: z.enum(["all", "open", "pending_reply", "resolved"]).default("all"),
  assignedTo: z.enum(["all", "me", "unassigned"]).default("all"),
  query: z.string().trim().max(120).default(""),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(MESSAGING_LIMITS.maxPageLimit).default(MESSAGING_LIMITS.defaultPageLimit),
}).strict();
export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>;

export const conversationListPageSchema = z.object({
  items: z.array(conversationSchema),
  total: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
  nextCursor: z.string().max(512).nullable(),
}).strict();
export type ConversationListPage = z.infer<typeof conversationListPageSchema>;

export const messagesPageQuerySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(MESSAGING_LIMITS.maxPageLimit).default(50),
}).strict();
export type MessagesPageQuery = z.infer<typeof messagesPageQuerySchema>;

export const conversationMessagesPageSchema = z.object({
  conversation: conversationSchema,
  messages: z.array(messageSchema),
  activeProposal: replyProposalSchema.nullable(),
  authorizedOrders: z.array(authorizedOrderReferenceSchema),
  nextCursor: z.string().max(512).nullable(),
}).strict();
export type ConversationMessagesPage = z.infer<typeof conversationMessagesPageSchema>;

// ---------------------------------------------------------------------------
// 3. Domain Actions (Confirm Customer, Assign, Resolve, Request Proposal, Approve & Send)
// ---------------------------------------------------------------------------

export const confirmCustomerRequestSchema = z.object({
  customerId: z.number().int().positive().nullable(),
  expectedRevision: z.number().int().nonnegative(),
}).strict();
export type ConfirmCustomerRequest = z.infer<typeof confirmCustomerRequestSchema>;

export const assignConversationRequestSchema = z.object({
  assignedUserId: z.number().int().positive().nullable(),
  expectedRevision: z.number().int().nonnegative(),
}).strict();
export type AssignConversationRequest = z.infer<typeof assignConversationRequestSchema>;

export const resolveConversationRequestSchema = z.object({
  status: conversationStatusSchema,
  expectedRevision: z.number().int().nonnegative(),
  markRead: z.boolean().optional(),
}).strict();
export type ResolveConversationRequest = z.infer<typeof resolveConversationRequestSchema>;

export const requestProposalSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  guidance: z.string().trim().max(500).optional(),
  selectedOrderId: z.number().int().positive().nullable().optional(),
  discardProposalId: z.number().int().positive().optional(),
  action: z.enum(["generate", "regenerate", "discard"]).default("generate"),
}).strict();
export type RequestProposalInput = z.infer<typeof requestProposalSchema>;

export const approveAndSendRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  proposalId: z.number().int().positive().nullable().default(null),
  finalText: z.string().trim().min(1).max(MESSAGING_LIMITS.maxMessageText),
  expectedRecipientPhone: z.string().trim().min(4).max(64),
  idempotencyKey: z.string().trim().min(8).max(160),
}).strict();
export type ApproveAndSendRequest = z.infer<typeof approveAndSendRequestSchema>;

export const approveAndSendResponseSchema = z.object({
  ok: z.literal(true),
  deduplicated: z.boolean(),
  conversation: conversationSchema,
  message: messageSchema,
  outboundJobId: z.number().int().positive(),
  deliveryState: deliveryStateSchema,
  reconcileRequired: z.boolean(),
}).strict();
export type ApproveAndSendResponse = z.infer<typeof approveAndSendResponseSchema>;

export const agentProposalCallbackSchema = z.object({
  runId: z.string().min(8).max(120),
  conversationId: z.number().int().positive(),
  baseRevision: z.number().int().nonnegative(),
  status: z.enum(["ready", "needs_clarification", "failed"]),
  draftText: z.string().max(MESSAGING_LIMITS.maxProposalText),
  explanation: z.string().max(MESSAGING_LIMITS.maxExplanationText).default(""),
  doubts: z.array(z.string().max(300)).max(10).default([]),
  usedOrderIds: z.array(z.number().int().positive()).max(20).default([]),
  instructionVersionId: z.number().int().positive().nullable().default(null),
  modelProfileId: z.string().max(120).nullable().default(null),
  errorCode: z.string().max(80).nullable().default(null),
  errorMessage: z.string().max(500).nullable().default(null),
}).strict();
export type AgentProposalCallback = z.infer<typeof agentProposalCallbackSchema>;

// ---------------------------------------------------------------------------
// 4. ChannelPort (B -> A / E / Principal)
// ---------------------------------------------------------------------------

export const channelStateSchema = z.enum([
  "not_configured",
  "plugin_missing",
  "disconnected",
  "linking",
  "connected",
  "degraded",
]);
export type ChannelState = z.infer<typeof channelStateSchema>;

export const qrLinkStatusSchema = z.enum([
  "linking",
  "connected",
  "expired",
  "cancelled",
  "failed",
  "not_configured",
  "plugin_missing",
]);
export type QrLinkStatus = z.infer<typeof qrLinkStatusSchema>;

export const qrLinkSessionSchema = z.object({
  linkSessionId: z.string().min(1).max(120),
  accountId: z.string().min(1).max(80),
  status: qrLinkStatusSchema,
  qrDataUrl: z.string().max(65536).nullable(),
  expiresAt: isoTimestampSchema.nullable(),
  connectedPhone: z.string().max(64).nullable().default(null),
  autoReplyBlocked: z.boolean(),
  simulated: z.boolean(),
  message: z.string().max(500).nullable().default(null),
  updatedAt: isoTimestampSchema,
}).strict();
export type QrLinkSession = z.infer<typeof qrLinkSessionSchema>;

export const channelStatusSchema = z.object({
  accountId: z.string().min(1).max(80),
  channel: z.literal("whatsapp"),
  state: channelStateSchema,
  connectedPhone: z.string().max(64).nullable(),
  lastEventAt: isoTimestampSchema.nullable(),
  autoReplyBlocked: z.boolean(),
  autoReplyControlProof: z.string().max(400),
  transportMode: z.enum(["openclaw_gateway", "simulated", "unconfigured"]),
  pluginInstalled: z.boolean().nullable(),
  missingCredentials: z.array(z.string().max(120)),
  diagnostics: z.string().max(600),
  checkedAt: isoTimestampSchema,
}).strict();
export type ChannelStatus = z.infer<typeof channelStatusSchema>;

export const approvedSendIntentSchema = z.object({
  outboundJobId: z.number().int().positive(),
  accountKey: z.string().min(1).max(80),
  conversationId: z.number().int().positive(),
  externalChatId: z.string().min(1).max(200),
  recipientPhone: z.string().min(4).max(64),
  finalText: z.string().min(1).max(MESSAGING_LIMITS.maxMessageText),
  idempotencyKey: z.string().min(8).max(160),
  approvedByUserId: z.number().int().positive(),
  approvedAt: isoTimestampSchema,
}).strict();
export type ApprovedSendIntent = z.infer<typeof approvedSendIntentSchema>;

export const channelSendResultSchema = z.object({
  status: z.enum(["accepted_by_channel", "failed", "unknown"]),
  externalMessageId: z.string().max(200).nullable(),
  acceptedAt: isoTimestampSchema.nullable(),
  retryable: z.boolean(),
  simulated: z.boolean(),
  errorCode: z.string().max(80).nullable(),
  errorMessage: z.string().max(500).nullable(),
}).strict();
export type ChannelSendResult = z.infer<typeof channelSendResultSchema>;

export const normalizedChannelEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message_received"),
    accountKey: z.string().min(1).max(80),
    channel: z.literal("whatsapp"),
    externalMessageId: z.string().min(1).max(200),
    externalChatId: z.string().min(1).max(200),
    senderPhoneRaw: z.string().min(3).max(64),
    senderPhoneNormalized: z.string().min(3).max(32),
    senderDisplayName: z.string().max(200).default(""),
    bodyText: z.string().max(MESSAGING_LIMITS.maxMessageText),
    attachments: z.array(attachmentMetadataSchema).max(MESSAGING_LIMITS.maxAttachmentsPerMessage).default([]),
    occurredAt: isoTimestampSchema,
  }).strict(),
  z.object({
    type: z.literal("outbound_sync"),
    accountKey: z.string().min(1).max(80),
    channel: z.literal("whatsapp"),
    externalMessageId: z.string().min(1).max(200),
    externalChatId: z.string().min(1).max(200),
    recipientPhoneRaw: z.string().min(3).max(64),
    recipientPhoneNormalized: z.string().min(3).max(32),
    bodyText: z.string().max(MESSAGING_LIMITS.maxMessageText),
    attachments: z.array(attachmentMetadataSchema).max(MESSAGING_LIMITS.maxAttachmentsPerMessage).default([]),
    occurredAt: isoTimestampSchema,
  }).strict(),
  z.object({
    type: z.literal("delivery_receipt"),
    accountKey: z.string().min(1).max(80),
    channel: z.literal("whatsapp"),
    externalMessageId: z.string().min(1).max(200),
    state: z.enum(["accepted_by_channel", "delivered", "read", "failed"]),
    occurredAt: isoTimestampSchema,
    errorCode: z.string().max(80).nullable().default(null),
    errorMessage: z.string().max(500).nullable().default(null),
  }).strict(),
  z.object({
    type: z.literal("connection_state"),
    accountKey: z.string().min(1).max(80),
    channel: z.literal("whatsapp"),
    state: channelStateSchema,
    connectedPhone: z.string().max(64).nullable().default(null),
    occurredAt: isoTimestampSchema,
    reason: z.string().max(400).nullable().default(null),
  }).strict(),
]);
export type NormalizedChannelEvent = z.infer<typeof normalizedChannelEventSchema>;

export interface ChannelPort {
  readonly kind: "openclaw_gateway" | "simulated";
  startLink(input: { accountId: string; actorUserId: number; force?: boolean }): Promise<QrLinkSession>;
  getLinkStatus(input: { linkSessionId: string; accountId: string; actorUserId: number }): Promise<QrLinkSession>;
  cancelLink(input: { linkSessionId: string; accountId: string; actorUserId: number }): Promise<QrLinkSession>;
  getStatus(input: { accountId: string }): Promise<ChannelStatus>;
  disconnect(input: { accountId: string; actorUserId: number }): Promise<ChannelStatus>;
  sendApprovedMessage(intent: ApprovedSendIntent): Promise<ChannelSendResult>;
  normalizeInboundPayload(rawPayload: unknown): NormalizedChannelEvent;
}

// ---------------------------------------------------------------------------
// 5. DomainContextPort (A -> C) & ReplyRuntimePort (C -> A / E)
// ---------------------------------------------------------------------------

export const learnedRuleScopeSchema = z.enum(["global", "repair_type", "brand", "customer_faq"]);
export type LearnedRuleScope = z.infer<typeof learnedRuleScopeSchema>;

export const learnedRuleStatusSchema = z.enum(["draft", "active", "disabled"]);
export type LearnedRuleStatus = z.infer<typeof learnedRuleStatusSchema>;

export const learnedRuleSchema = z.object({
  id: z.number().int().positive(),
  scope: learnedRuleScopeSchema,
  scopeValue: z.string().max(120),
  instructionText: z.string().min(1).max(MESSAGING_LIMITS.maxRuleText),
  reason: z.string().min(1).max(MESSAGING_LIMITS.maxReasonText),
  synthesizedRule: z.string().min(1).max(MESSAGING_LIMITS.maxRuleText),
  status: learnedRuleStatusSchema,
  version: z.number().int().positive(),
  sourceConversationId: z.number().int().positive().nullable(),
  createdByUserId: z.number().int().positive().nullable(),
  createdByName: z.string().max(120).nullable().default(null),
  activatedByUserId: z.number().int().positive().nullable(),
  activatedAt: isoTimestampSchema.nullable(),
  disabledByUserId: z.number().int().positive().nullable(),
  disabledAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}).strict();
export type LearnedRule = z.infer<typeof learnedRuleSchema>;

export const modelProfileSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  provider: z.enum(["openclaw", "local_llm", "simulated"]),
  modelRef: z.string().min(1).max(160),
  dataLocality: z.enum(["local", "remote"]),
  dataDestinationNotice: z.string().max(300),
  enabled: z.boolean(),
}).strict();
export type ModelProfile = z.infer<typeof modelProfileSchema>;

export const agentInstructionVersionSchema = z.object({
  id: z.number().int().positive(),
  versionNumber: z.number().int().positive(),
  status: z.enum(["draft", "active", "archived", "failed_publish"]),
  baseInstructions: z.string().max(MESSAGING_LIMITS.maxInstructionsText),
  identityTone: z.string().max(2000),
  workshopHours: z.string().max(1000),
  publicKnowledge: z.string().max(MESSAGING_LIMITS.maxPublicKnowledgeText),
  clarificationRules: z.string().max(4000),
  escalationRules: z.string().max(4000),
  modelProfileId: z.string().max(80).nullable(),
  modelProfiles: z.array(modelProfileSchema).max(12),
  groupingWindowSeconds: z.number().int().min(MESSAGING_LIMITS.minGroupingWindowSeconds).max(MESSAGING_LIMITS.maxGroupingWindowSeconds),
  maxConcurrency: z.number().int().min(MESSAGING_LIMITS.minMaxConcurrency).max(MESSAGING_LIMITS.maxMaxConcurrency),
  aiTimeoutMs: z.number().int().min(MESSAGING_LIMITS.minAiTimeoutMs).max(MESSAGING_LIMITS.maxAiTimeoutMs),
  proposalsPaused: z.boolean(),
  compiledManifestHash: z.string().max(128).nullable(),
  publishedAt: isoTimestampSchema.nullable(),
  publishError: z.string().max(500).nullable(),
  createdByUserId: z.number().int().positive().nullable(),
  publishedByUserId: z.number().int().positive().nullable(),
  changeReason: z.string().max(500),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}).strict();
export type AgentInstructionVersion = z.infer<typeof agentInstructionVersionSchema>;

export const operatorMessagingPrefsSchema = z.object({
  panelOpen: z.boolean(),
  panelWidth: z.number().int().min(300).max(600),
  muted: z.boolean(),
  defaultFilter: z.enum(["all", "open", "pending_reply", "resolved"]),
  updatedAt: isoTimestampSchema.nullable(),
}).strict();
export type OperatorMessagingPrefs = z.infer<typeof operatorMessagingPrefsSchema>;

export const credentialDiagnosticSchema = z.object({
  envVar: z.string().min(1).max(120),
  configured: z.boolean(),
  scope: z.enum(["salvacel_server", "openclaw_gateway", "shared_volume"]),
  purpose: z.string().max(300),
  requiredForRealOperation: z.boolean(),
}).strict();
export type CredentialDiagnostic = z.infer<typeof credentialDiagnosticSchema>;

export const messagingConfigSnapshotSchema = z.object({
  contractVersion: z.literal(CUSTOMER_MESSAGING_CONTRACT_VERSION),
  activeVersion: agentInstructionVersionSchema.nullable(),
  draftVersion: agentInstructionVersionSchema.nullable(),
  history: z.array(agentInstructionVersionSchema).max(50),
  runtimeSync: z.object({
    runtimeVersionNumber: z.number().int().positive().nullable(),
    runtimeManifestHash: z.string().max(128).nullable(),
    matchesActiveDatabase: z.boolean(),
    checkedAt: isoTimestampSchema,
    error: z.string().max(400).nullable(),
  }).strict(),
  operatorPrefs: operatorMessagingPrefsSchema,
  channelStatus: channelStatusSchema,
  credentials: z.array(credentialDiagnosticSchema),
}).strict();
export type MessagingConfigSnapshot = z.infer<typeof messagingConfigSnapshotSchema>;

export const domainContextTurnSchema = z.object({
  messageId: z.number().int().positive(),
  direction: messageDirectionSchema,
  origin: messageOriginSchema,
  bodyText: z.string().max(MESSAGING_LIMITS.maxMessageText),
  hasAttachments: z.boolean(),
  attachmentSummaries: z.array(z.string().max(160)).max(10),
  occurredAt: isoTimestampSchema,
}).strict();
export type DomainContextTurn = z.infer<typeof domainContextTurnSchema>;

export const authorizedCustomerContextSchema = z.object({
  conversationId: z.number().int().positive(),
  conversationRevision: z.number().int().nonnegative(),
  identityStatus: identityStatusSchema,
  confirmedCustomer: z.object({
    customerId: z.number().int().positive(),
    firstName: z.string().max(120),
  }).strict().nullable(),
  candidateCount: z.number().int().nonnegative(),
  authorizedOrders: z.array(authorizedOrderReferenceSchema).max(10),
  recentTurns: z.array(domainContextTurnSchema).max(MESSAGING_LIMITS.maxRecentContextMessages),
  workshopPublicInfo: z.object({
    workshopName: z.string().max(120),
    city: z.string().max(120),
    timezone: z.string().max(64),
    hours: z.string().max(1000),
    publicKnowledge: z.string().max(MESSAGING_LIMITS.maxPublicKnowledgeText),
  }).strict(),
  activeRules: z.array(z.object({
    id: z.number().int().positive(),
    scope: learnedRuleScopeSchema,
    scopeValue: z.string().max(120),
    synthesizedRule: z.string().max(MESSAGING_LIMITS.maxRuleText),
  }).strict()).max(50),
  operatorGuidance: z.string().max(500).nullable().default(null),
}).strict();
export type AuthorizedCustomerContext = z.infer<typeof authorizedCustomerContextSchema>;

export const compiledInstructionBundleSchema = z.object({
  versionId: z.number().int().positive(),
  versionNumber: z.number().int().positive(),
  manifestHash: z.string().min(16).max(128),
  compiledAt: isoTimestampSchema,
  files: z.object({
    "AGENTS.md": z.string().min(1).max(32000),
    "SOUL.md": z.string().min(1).max(16000),
    "IDENTITY.md": z.string().min(1).max(8000),
    "RULES.md": z.string().max(32000),
  }).strict(),
}).strict();
export type CompiledInstructionBundle = z.infer<typeof compiledInstructionBundleSchema>;

export const runtimeProposalInputSchema = z.object({
  runId: z.string().min(8).max(120),
  context: authorizedCustomerContextSchema,
  instructionVersionId: z.number().int().positive().nullable(),
  instructionVersionNumber: z.number().int().positive().nullable(),
  instructionManifestHash: z.string().max(128).nullable(),
  modelProfile: modelProfileSchema.nullable(),
  timeoutMs: z.number().int().min(MESSAGING_LIMITS.minAiTimeoutMs).max(MESSAGING_LIMITS.maxAiTimeoutMs),
  callbackUrl: z.string().url().optional(),
}).strict();
export type RuntimeProposalInput = z.infer<typeof runtimeProposalInputSchema>;

export const runtimeProposalResultSchema = z.object({
  runId: z.string().min(8).max(120),
  mode: z.enum(["async_callback", "synchronous"]),
  runtimeKind: z.enum(["openclaw", "local_llm", "simulated"]),
  latencyMs: z.number().int().nonnegative(),
  proposal: agentProposalCallbackSchema.optional(),
}).strict();
export type RuntimeProposalResult = z.infer<typeof runtimeProposalResultSchema>;

export const publishInstructionResultSchema = z.object({
  ok: z.boolean(),
  versionNumber: z.number().int().positive(),
  manifestHash: z.string().min(16).max(128),
  verified: z.boolean(),
  publishedAt: isoTimestampSchema.nullable(),
  error: z.string().max(500).nullable(),
}).strict();
export type PublishInstructionResult = z.infer<typeof publishInstructionResultSchema>;

export const instructionTestInputSchema = z.object({
  sampleCustomerMessage: z.string().trim().min(1).max(1000),
  sampleOrderStatus: z.enum(["none", "single_ready", "multiple_orders", "ambiguous_customer"]).default("single_ready"),
  bundle: compiledInstructionBundleSchema,
  modelProfile: modelProfileSchema.nullable(),
  timeoutMs: z.number().int().min(MESSAGING_LIMITS.minAiTimeoutMs).max(MESSAGING_LIMITS.maxAiTimeoutMs).default(MESSAGING_LIMITS.defaultAiTimeoutMs),
}).strict();
export type InstructionTestInput = z.infer<typeof instructionTestInputSchema>;

export const instructionTestResultSchema = z.object({
  draftReply: z.string().max(MESSAGING_LIMITS.maxProposalText),
  explanation: z.string().max(MESSAGING_LIMITS.maxExplanationText),
  doubts: z.array(z.string().max(300)).max(10),
  usedReferences: z.array(z.string().max(120)).max(20),
  latencyMs: z.number().int().nonnegative(),
  modelProfileId: z.string().max(80).nullable(),
  runtimeKind: z.enum(["openclaw", "local_llm", "simulated"]),
  simulated: z.boolean(),
  safetyChecksPassed: z.boolean(),
}).strict();
export type InstructionTestResult = z.infer<typeof instructionTestResultSchema>;

export interface ReplyRuntimePort {
  readonly kind: "openclaw" | "local_llm" | "simulated";
  generateProposal(input: RuntimeProposalInput, signal?: AbortSignal): Promise<RuntimeProposalResult>;
  publishInstructions(bundle: CompiledInstructionBundle): Promise<PublishInstructionResult>;
  verifyPublishedVersion(): Promise<{
    versionNumber: number | null;
    manifestHash: string | null;
    error: string | null;
  }>;
  testInstructions(input: InstructionTestInput, signal?: AbortSignal): Promise<InstructionTestResult>;
}

export interface DomainContextPort {
  buildAuthorizedContext(input: {
    conversationId: number;
    selectedOrderId?: number | null;
    operatorGuidance?: string | null;
  }): Promise<AuthorizedCustomerContext>;
}

// ---------------------------------------------------------------------------
// 6. Incremental Events Contract (A -> D, cursor polling compatible with future SSE)
// ---------------------------------------------------------------------------

export const conversationEventTypeSchema = z.enum([
  "message_received",
  "message_sent",
  "delivery_updated",
  "proposal_updated",
  "conversation_updated",
  "channel_status_updated",
]);
export type ConversationEventType = z.infer<typeof conversationEventTypeSchema>;

export const conversationEventSchema = z.object({
  seq: z.number().int().positive(),
  conversationId: z.number().int().positive().nullable(),
  eventType: conversationEventTypeSchema,
  conversationRevision: z.number().int().nonnegative().nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: isoTimestampSchema,
}).strict();
export type ConversationEvent = z.infer<typeof conversationEventSchema>;

export const conversationEventsQuerySchema = z.object({
  cursor: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(MESSAGING_LIMITS.maxEventsLimit).default(MESSAGING_LIMITS.defaultEventsLimit),
}).strict();
export type ConversationEventsQuery = z.infer<typeof conversationEventsQuerySchema>;

export const conversationEventsPageSchema = z.object({
  cursor: z.number().int().nonnegative(),
  nextCursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  events: z.array(conversationEventSchema),
  pendingCount: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
  channelStatus: channelStatusSchema,
  serverTime: isoTimestampSchema,
}).strict();
export type ConversationEventsPage = z.infer<typeof conversationEventsPageSchema>;

// ---------------------------------------------------------------------------
// 7. Helper: Mexican phone normalization (shared across A & B)
// ---------------------------------------------------------------------------

export function normalizeCustomerPhone(raw: string): string {
  const digits = raw.replace(/\D+/g, "");
  if (!digits) return "";
  // Mexico WhatsApp JIDs often carry 521 + 10 digits or 52 + 10 digits.
  if (digits.length === 13 && digits.startsWith("521")) return digits.slice(3);
  if (digits.length === 12 && digits.startsWith("52")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits.slice(-10);
}
