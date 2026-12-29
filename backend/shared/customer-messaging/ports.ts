import type {
  AgentInstructionVersion,
  ApprovedSendIntent,
  ChannelPort,
  ChannelSendResult,
  ChannelStatus,
  CompiledInstructionBundle,
  InstructionTestInput,
  InstructionTestResult,
  LearnedRule,
  NormalizedChannelEvent,
  PublishInstructionResult,
  QrLinkSession,
  ReplyRuntimePort,
  RuntimeProposalInput,
  RuntimeProposalResult,
} from "./contracts";

export interface DomainIngressPort {
  ingestNormalizedEvent(event: NormalizedChannelEvent): Promise<{
    deduplicated: boolean;
    conversationId: number | null;
    messageId: number | null;
    revision: number | null;
  }>;
}

export interface ActiveMessagingConfigPort {
  getActiveConfigForRuntime(): Promise<{
    activeVersion: AgentInstructionVersion | null;
    activeRules: LearnedRule[];
  }>;
}

const registryKey = Symbol.for("salvacel.customer-messaging.ports");

type PortRegistry = {
  channelPort: ChannelPort | null;
  replyRuntimePort: ReplyRuntimePort | null;
  domainIngressPort: DomainIngressPort | null;
  activeConfigPort: ActiveMessagingConfigPort | null;
};

function getRegistry(): PortRegistry {
  const shared = globalThis as typeof globalThis & { [registryKey]?: PortRegistry };
  if (!shared[registryKey]) {
    shared[registryKey] = {
      channelPort: null,
      replyRuntimePort: null,
      domainIngressPort: null,
      activeConfigPort: null,
    };
  }
  return shared[registryKey];
}

export function registerChannelPort(port: ChannelPort | null): void {
  getRegistry().channelPort = port;
}

export function registerReplyRuntimePort(port: ReplyRuntimePort | null): void {
  getRegistry().replyRuntimePort = port;
}

export function registerDomainIngressPort(port: DomainIngressPort | null): void {
  getRegistry().domainIngressPort = port;
}

export function registerActiveMessagingConfigPort(port: ActiveMessagingConfigPort | null): void {
  getRegistry().activeConfigPort = port;
}

export function getRegisteredChannelPort(): ChannelPort | null {
  return getRegistry().channelPort;
}

export function getRegisteredReplyRuntimePort(): ReplyRuntimePort | null {
  return getRegistry().replyRuntimePort;
}

export function getRegisteredDomainIngressPort(): DomainIngressPort | null {
  return getRegistry().domainIngressPort;
}

export function getRegisteredActiveMessagingConfigPort(): ActiveMessagingConfigPort | null {
  return getRegistry().activeConfigPort;
}

export function createUnconfiguredChannelPort(): ChannelPort {
  const now = () => new Date().toISOString();
  const baseStatus = (accountId: string): ChannelStatus => ({
    accountId,
    channel: "whatsapp",
    state: "not_configured",
    connectedPhone: null,
    lastEventAt: null,
    autoReplyBlocked: true,
    autoReplyControlProof: "Canal no conectado; sin envío ni respuesta autónoma habilitada.",
    transportMode: "unconfigured",
    pluginInstalled: null,
    missingCredentials: [
      "OPENCLAW_ADMIN_RPC_URL",
      "OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE",
      "OPENCLAW_CUSTOMER_SEND_URL",
      "SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE",
    ],
    diagnostics: "El adaptador de canal WhatsApp no ha sido conectado todavía por el integrador principal.",
    checkedAt: now(),
  });
  return {
    kind: "simulated",
    async startLink({ accountId }): Promise<QrLinkSession> {
      return {
        linkSessionId: `unconfigured-${accountId}`,
        accountId,
        status: "not_configured",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Falta configurar el adaptador del canal WhatsApp en el servidor.",
        updatedAt: now(),
      };
    },
    async getLinkStatus({ linkSessionId, accountId }): Promise<QrLinkSession> {
      return {
        linkSessionId,
        accountId,
        status: "not_configured",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Falta configurar el adaptador del canal WhatsApp en el servidor.",
        updatedAt: now(),
      };
    },
    async cancelLink({ linkSessionId, accountId }): Promise<QrLinkSession> {
      return {
        linkSessionId,
        accountId,
        status: "cancelled",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Sesión cancelada (canal sin configurar).",
        updatedAt: now(),
      };
    },
    async getStatus({ accountId }): Promise<ChannelStatus> {
      return baseStatus(accountId);
    },
    async disconnect({ accountId }): Promise<ChannelStatus> {
      return baseStatus(accountId);
    },
    async sendApprovedMessage(_intent: ApprovedSendIntent): Promise<ChannelSendResult> {
      return {
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: true,
        errorCode: "NOT_CONFIGURED",
        errorMessage: "El adaptador del canal WhatsApp no está configurado.",
      };
    },
    normalizeInboundPayload(): NormalizedChannelEvent {
      throw new Error("El adaptador del canal WhatsApp no está configurado.");
    },
  };
}

export function createUnconfiguredReplyRuntimePort(): ReplyRuntimePort {
  return {
    kind: "simulated",
    async generateProposal(_input: RuntimeProposalInput): Promise<RuntimeProposalResult> {
      throw new Error("NOT_CONFIGURED: El runtime de propuestas de IA no está conectado.");
    },
    async publishInstructions(bundle: CompiledInstructionBundle): Promise<PublishInstructionResult> {
      return {
        ok: false,
        versionNumber: bundle.versionNumber,
        manifestHash: bundle.manifestHash,
        verified: false,
        publishedAt: null,
        error: "El runtime de publicación de instrucciones no está configurado.",
      };
    },
    async verifyPublishedVersion() {
      return {
        versionNumber: null,
        manifestHash: null,
        error: "El runtime de publicación de instrucciones no está configurado.",
      };
    },
    async testInstructions(_input: InstructionTestInput): Promise<InstructionTestResult> {
      throw new Error("NOT_CONFIGURED: El runtime de pruebas de IA no está conectado.");
    },
  };
}
