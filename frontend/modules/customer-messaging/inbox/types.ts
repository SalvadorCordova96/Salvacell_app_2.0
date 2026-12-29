import type {
  ApproveAndSendRequest,
  ApproveAndSendResponse,
  AssignConversationRequest,
  AuthorizedOrderReference,
  ConfirmCustomerRequest,
  Conversation,
  ConversationEventsPage,
  ConversationListPage,
  ConversationListQuery,
  ConversationMessagesPage,
  MessagesPageQuery,
  ReplyProposal,
  RequestProposalInput,
  ResolveConversationRequest,
} from "@/shared/customer-messaging/contracts";

export type ConversationStatusFilter = ConversationListQuery["status"];
export type AssignedFilter = ConversationListQuery["assignedTo"];

export type InboxCounts = {
  pending: number;
  unread: number;
};

export type PollingConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export type TeachRuleContext = {
  conversationId: number;
  customerId: number | null;
  lastCustomerMessage: string;
  currentDraftText: string;
  proposalId: number | null;
};

export type ConfirmCustomerResponse = {
  ok: true;
  conversation: Conversation;
  authorizedOrders: AuthorizedOrderReference[];
};

export type AssignConversationResponse = {
  ok: true;
  conversation: Conversation;
};

export type ResolveConversationResponse = {
  ok: true;
  conversation: Conversation;
};

export type RequestProposalResponse = {
  ok: true;
  action: "generate" | "regenerate" | "discard";
  proposalsPaused: boolean;
  message: string | null;
  conversation: Conversation;
  proposal: ReplyProposal | null;
};

export interface CustomerMessagingTransport {
  readonly kind: "http" | "simulated";
  readonly simulatedLabel?: string;
  listConversations(
    query: Partial<ConversationListQuery>,
    signal?: AbortSignal,
  ): Promise<ConversationListPage>;
  getConversationMessages(
    conversationId: number,
    query?: Partial<MessagesPageQuery>,
    signal?: AbortSignal,
  ): Promise<ConversationMessagesPage>;
  confirmCustomer(
    conversationId: number,
    input: ConfirmCustomerRequest,
    signal?: AbortSignal,
  ): Promise<ConfirmCustomerResponse>;
  assignConversation(
    conversationId: number,
    input: AssignConversationRequest,
    signal?: AbortSignal,
  ): Promise<AssignConversationResponse>;
  resolveConversation(
    conversationId: number,
    input: ResolveConversationRequest,
    signal?: AbortSignal,
  ): Promise<ResolveConversationResponse>;
  requestProposal(
    conversationId: number,
    input: RequestProposalInput,
    signal?: AbortSignal,
  ): Promise<RequestProposalResponse>;
  approveAndSend(
    conversationId: number,
    input: ApproveAndSendRequest,
    signal?: AbortSignal,
  ): Promise<ApproveAndSendResponse>;
  getEvents(
    query: { cursor: number; limit?: number },
    signal?: AbortSignal,
  ): Promise<ConversationEventsPage>;
}

export type ConversationDraftEntry = {
  conversationId: number;
  text: string;
  mode: "assisted" | "manual";
  sourceProposalId: number | null;
  sourceProposalBaseRevision: number | null;
  humanEdited: boolean;
  staleReason: string | null;
  staleAtRevision: number | null;
  conflictNotice: string | null;
  conflictRequiresReview: boolean;
  guidanceText: string;
  selectedOrderId: number | null;
  pendingIdempotencyKey: string | null;
  pendingAttemptSignature: string | null;
  updatedAt: string;
};

export type InboxUiPersistedState = {
  selectedConversationId: number | null;
  statusFilter: ConversationStatusFilter;
  assignedFilter: AssignedFilter;
  searchQuery: string;
  panelWidth: number;
  mobilePane: "list" | "thread";
};

export type CustomerMessagingInboxProps = {
  actorId: number;
  actorDisplayName: string;
  actorPermissions: readonly string[];
  mode: "docked" | "mobile";
  open: boolean;
  width?: number;
  onToggleOpen: (open: boolean) => void;
  onCloseMobile?: () => void;
  onWidthChange?: (width: number) => void;
  onOpenOrder: (orderId: number) => void;
  onOpenCustomer: (customerId: number) => void;
  onOpenSettings?: () => void;
  onTeachRule?: (context: TeachRuleContext) => void;
  onPendingCountChange?: (counts: InboxCounts) => void;
  muted?: boolean;
  defaultFilter?: ConversationStatusFilter;
  transport?: CustomerMessagingTransport;
};
