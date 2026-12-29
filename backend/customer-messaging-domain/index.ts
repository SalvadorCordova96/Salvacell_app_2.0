export {
  CustomerMessagingDomainError,
  defaultHttpStatusForErrorCode,
  isPgUniqueViolation,
} from "./errors";

export {
  buildAuthorizedContext,
  createDomainContextPort,
  listCustomerMessagingHistoryForCrm,
  loadAuthorizedOrdersForConfirmedCustomer,
  type CrmCustomerMessagingConversationSummary,
  type CrmCustomerMessagingHistory,
  type DomainContextDependencies,
} from "./context-port";

export {
  approveAndSend,
  assignConversation,
  confirmCustomer,
  createDomainIngressPort,
  dispatchOutboundJobById,
  executeClaimedOutboundJob,
  findMatchingCustomerIdsByPhone,
  getConversationMessages,
  ingestNormalizedEvent,
  listConversations,
  listEvents,
  receiveAgentProposalCallback,
  requestProposal,
  resolveConversation,
  type ClaimedOutboundJob,
  type CustomerMessagingServiceDeps,
  type DispatchOutboundJobResult,
} from "./service";

export {
  getCustomerMessagingWorkerStatus,
  processPendingOnce,
  startCustomerMessagingWorker,
  stopCustomerMessagingWorker,
  type CustomerMessagingWorkerDeps,
  type CustomerMessagingWorkerStatus,
  type CustomerMessagingWorkerTickResult,
} from "./worker";

export {
  buildMessagePreview,
  classifyPhoneCandidates,
  constantTimeSecretMatches,
  extractBearerToken,
  formatOrderFolio,
  loadActiveRuntimeConfig,
  readSecretFromEnvFile,
  resolveDeliveryReceiptTransition,
  type ActiveRuntimeConfig,
} from "./helpers";
