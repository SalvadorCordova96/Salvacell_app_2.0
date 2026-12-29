import {
  approvedSendIntentSchema,
  channelSendResultSchema,
  channelStatusSchema,
  qrLinkSessionSchema,
  type ApprovedSendIntent,
  type ChannelPort,
  type ChannelSendResult,
  type ChannelState,
  type ChannelStatus,
  type NormalizedChannelEvent,
  type QrLinkSession,
} from "@/shared/customer-messaging/contracts";
import { validateAccountId } from "./credentials";
import { ChannelValidationError } from "./errors";
import { normalizeChannelPayload } from "./normalizer";
import {
  DEFAULT_QR_TTL_MS,
  InMemoryQrSessionMetadataRepository,
  QrSessionStore,
} from "./qr-session-store";

export type SimulatedLinkScenario =
  | "rotate_then_connect"
  | "connect_immediately"
  | "expire"
  | "stay_linking"
  | "plugin_missing"
  | "not_configured";

export type SimulatedSendMode =
  | "accept"
  | "timeout_unknown"
  | "network_unknown"
  | "fail_retryable"
  | "fail_permanent";

export interface SimulatedChannelAdapterOptions {
  now?: () => Date;
  qrSessionStore?: QrSessionStore;
  qrTtlMs?: number;
  linkScenario?: SimulatedLinkScenario;
  sendMode?: SimulatedSendMode;
  simulatedPhone?: string;
  initialConnectedAccounts?: readonly string[];
}

interface SimulatedAccountState {
  connected: boolean;
  phone: string | null;
  lastEventAt: string | null;
}

function buildSyntheticQrSvgDataUrl(accountId: string, step: number): string {
  const safeLabel = `${accountId}-v${step}`.replace(/[^a-zA-Z0-9._-]/g, "");
  const shift = (step * 7) % 24;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">`,
    `<rect width="120" height="120" fill="#ffffff"/>`,
    `<rect x="10" y="10" width="28" height="28" fill="#111111"/>`,
    `<rect x="82" y="10" width="28" height="28" fill="#111111"/>`,
    `<rect x="10" y="82" width="28" height="28" fill="#111111"/>`,
    `<rect x="${44 + (shift % 12)}" y="${44 + (shift % 8)}" width="16" height="16" fill="#111111"/>`,
    `<rect x="66" y="66" width="14" height="14" fill="#111111"/>`,
    `<title>Salvacel Simulated QR ${safeLabel}</title>`,
    `</svg>`,
  ].join("");
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

export class SimulatedChannelAdapter implements ChannelPort {
  readonly kind = "simulated" as const;

  private readonly now: () => Date;
  private readonly qrSessionStore: QrSessionStore;
  private readonly qrTtlMs: number;
  private readonly simulatedPhone: string;
  private readonly accounts = new Map<string, SimulatedAccountState>();
  private readonly pollCounters = new Map<string, number>();
  private linkScenario: SimulatedLinkScenario;
  private sendMode: SimulatedSendMode;
  private sendSequence = 0;

  constructor(options: SimulatedChannelAdapterOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.qrTtlMs = options.qrTtlMs ?? DEFAULT_QR_TTL_MS;
    this.qrSessionStore =
      options.qrSessionStore ??
      new QrSessionStore({
        repository: new InMemoryQrSessionMetadataRepository(),
        now: this.now,
        defaultTtlMs: this.qrTtlMs,
      });
    this.linkScenario = options.linkScenario ?? "rotate_then_connect";
    this.sendMode = options.sendMode ?? "accept";
    this.simulatedPhone = options.simulatedPhone ?? "+52 686 555 0199";

    for (const accountKey of options.initialConnectedAccounts ?? []) {
      const valid = validateAccountId(accountKey);
      if (valid) {
        this.accounts.set(valid, {
          connected: true,
          phone: this.simulatedPhone,
          lastEventAt: this.now().toISOString(),
        });
      }
    }
  }

  setLinkScenario(scenario: SimulatedLinkScenario): void {
    this.linkScenario = scenario;
  }

  setSendMode(mode: SimulatedSendMode): void {
    this.sendMode = mode;
  }

  private getOrCreateAccount(accountId: string): SimulatedAccountState {
    const valid = validateAccountId(accountId);
    if (!valid) {
      throw new ChannelValidationError("El identificador de cuenta simulada no es válido.");
    }
    let state = this.accounts.get(valid);
    if (!state) {
      state = { connected: false, phone: null, lastEventAt: null };
      this.accounts.set(valid, state);
    }
    return state;
  }

  async startLink(input: {
    accountId: string;
    actorUserId: number;
    force?: boolean;
  }): Promise<QrLinkSession> {
    const accountId = validateAccountId(input.accountId);
    if (!accountId) {
      throw new ChannelValidationError("El identificador de cuenta no es válido.");
    }
    if (!Number.isSafeInteger(input.actorUserId) || input.actorUserId < 1) {
      throw new ChannelValidationError("El identificador del operador no es válido.");
    }

    if (this.linkScenario === "not_configured") {
      return qrLinkSessionSchema.parse({
        linkSessionId: `sim-unconfigured-${accountId}`,
        accountId,
        status: "not_configured",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Simulación: canal sin credenciales configuradas.",
        updatedAt: this.now().toISOString(),
      });
    }

    if (this.linkScenario === "plugin_missing") {
      return qrLinkSessionSchema.parse({
        linkSessionId: `sim-plugin-missing-${accountId}`,
        accountId,
        status: "plugin_missing",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Simulación: @openclaw/whatsapp no está instalado.",
        updatedAt: this.now().toISOString(),
      });
    }

    const account = this.getOrCreateAccount(accountId);
    if (account.connected && !input.force) {
      return qrLinkSessionSchema.parse({
        linkSessionId: `sim-linked-${accountId}`,
        accountId,
        status: "connected",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: account.phone,
        autoReplyBlocked: true,
        simulated: true,
        message: "Simulación: la cuenta WhatsApp ya está vinculada.",
        updatedAt: this.now().toISOString(),
      });
    }

    await this.qrSessionStore.cancelActiveSessionsForAccount(accountId);
    const qrDataUrl = buildSyntheticQrSvgDataUrl(accountId, 1);
    const expiresAt = new Date(this.now().getTime() + this.qrTtlMs).toISOString();

    const created = await this.qrSessionStore.createSession({
      accountKey: accountId,
      actorUserId: input.actorUserId,
      providerSessionKey: `sim-provider-${accountId}`,
      qrDataUrl,
      expiresAt,
      status: "linking",
    });
    this.pollCounters.set(created.record.linkSessionId, 0);

    return qrLinkSessionSchema.parse({
      linkSessionId: created.record.linkSessionId,
      accountId,
      status: "linking",
      qrDataUrl: created.qrDataUrl,
      expiresAt: created.record.expiresAt,
      connectedPhone: null,
      autoReplyBlocked: true,
      simulated: true,
      message: "QR simulado generado solo para pruebas aisladas (sin conexión real).",
      updatedAt: created.record.updatedAt,
    });
  }

  async getLinkStatus(input: {
    linkSessionId: string;
    accountId: string;
    actorUserId: number;
  }): Promise<QrLinkSession> {
    const accountId = validateAccountId(input.accountId);
    if (!accountId) {
      throw new ChannelValidationError("El identificador de cuenta no es válido.");
    }
    const owned = await this.qrSessionStore.getOwnedSession({
      linkSessionId: input.linkSessionId,
      accountKey: accountId,
      actorUserId: input.actorUserId,
    });

    if (owned.record.status !== "linking") {
      return qrLinkSessionSchema.parse({
        linkSessionId: owned.record.linkSessionId,
        accountId,
        status: owned.record.status,
        qrDataUrl: null,
        expiresAt: owned.record.expiresAt,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: `Simulación: sesión en estado ${owned.record.status}.`,
        updatedAt: owned.record.updatedAt,
      });
    }

    const nextPoll = (this.pollCounters.get(owned.record.linkSessionId) ?? 0) + 1;
    this.pollCounters.set(owned.record.linkSessionId, nextPoll);

    if (this.linkScenario === "expire") {
      const expired = await this.qrSessionStore.transitionOwnedSession({
        linkSessionId: owned.record.linkSessionId,
        accountKey: accountId,
        actorUserId: input.actorUserId,
        status: "expired",
      });
      return qrLinkSessionSchema.parse({
        linkSessionId: expired.record.linkSessionId,
        accountId,
        status: "expired",
        qrDataUrl: null,
        expiresAt: expired.record.expiresAt,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Simulación: el código QR caducó.",
        updatedAt: expired.record.updatedAt,
      });
    }

    if (
      this.linkScenario === "connect_immediately" ||
      (this.linkScenario === "rotate_then_connect" && nextPoll >= 2)
    ) {
      const account = this.getOrCreateAccount(accountId);
      account.connected = true;
      account.phone = this.simulatedPhone;
      account.lastEventAt = this.now().toISOString();
      const connected = await this.qrSessionStore.transitionOwnedSession({
        linkSessionId: owned.record.linkSessionId,
        accountKey: accountId,
        actorUserId: input.actorUserId,
        status: "connected",
      });
      return qrLinkSessionSchema.parse({
        linkSessionId: connected.record.linkSessionId,
        accountId,
        status: "connected",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: account.phone,
        autoReplyBlocked: true,
        simulated: true,
        message: "Simulación: vinculación QR completada (sin respuestas autónomas).",
        updatedAt: connected.record.updatedAt,
      });
    }

    if (this.linkScenario === "rotate_then_connect" && nextPoll === 1) {
      const rotated = await this.qrSessionStore.rotateQr({
        linkSessionId: owned.record.linkSessionId,
        accountKey: accountId,
        actorUserId: input.actorUserId,
        qrDataUrl: buildSyntheticQrSvgDataUrl(accountId, nextPoll + 1),
        expiresAt: new Date(this.now().getTime() + this.qrTtlMs).toISOString(),
      });
      return qrLinkSessionSchema.parse({
        linkSessionId: rotated.record.linkSessionId,
        accountId,
        status: "linking",
        qrDataUrl: rotated.qrDataUrl,
        expiresAt: rotated.record.expiresAt,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: true,
        message: "Simulación: código QR rotado.",
        updatedAt: rotated.record.updatedAt,
      });
    }

    return qrLinkSessionSchema.parse({
      linkSessionId: owned.record.linkSessionId,
      accountId,
      status: "linking",
      qrDataUrl: owned.qrDataUrl,
      expiresAt: owned.record.expiresAt,
      connectedPhone: null,
      autoReplyBlocked: true,
      simulated: true,
      message: "Simulación: esperando escaneo del código QR.",
      updatedAt: owned.record.updatedAt,
    });
  }

  async cancelLink(input: {
    linkSessionId: string;
    accountId: string;
    actorUserId: number;
  }): Promise<QrLinkSession> {
    const accountId = validateAccountId(input.accountId);
    if (!accountId) {
      throw new ChannelValidationError("El identificador de cuenta no es válido.");
    }
    const cancelled = await this.qrSessionStore.transitionOwnedSession({
      linkSessionId: input.linkSessionId,
      accountKey: accountId,
      actorUserId: input.actorUserId,
      status: "cancelled",
    });
    return qrLinkSessionSchema.parse({
      linkSessionId: cancelled.record.linkSessionId,
      accountId,
      status: "cancelled",
      qrDataUrl: null,
      expiresAt: cancelled.record.expiresAt,
      connectedPhone: null,
      autoReplyBlocked: true,
      simulated: true,
      message: "Simulación: vinculación QR cancelada.",
      updatedAt: cancelled.record.updatedAt,
    });
  }

  async getStatus(input: { accountId: string }): Promise<ChannelStatus> {
    const accountId = validateAccountId(input.accountId);
    if (!accountId) {
      throw new ChannelValidationError("El identificador de cuenta no es válido.");
    }
    const account = this.getOrCreateAccount(accountId);
    let state: ChannelState = account.connected ? "connected" : "disconnected";
    let pluginInstalled: boolean | null = false;
    if (this.linkScenario === "not_configured") {
      state = "not_configured";
      pluginInstalled = null;
    } else if (this.linkScenario === "plugin_missing") {
      state = "plugin_missing";
      pluginInstalled = false;
    }
    return channelStatusSchema.parse({
      accountId,
      channel: "whatsapp",
      state,
      connectedPhone: account.connected ? account.phone : null,
      lastEventAt: account.lastEventAt,
      autoReplyBlocked: true,
      autoReplyControlProof:
        "Adaptador simulado explícito para desarrollo y pruebas aisladas; sin conexión real ni respuestas autónomas.",
      transportMode: "simulated",
      pluginInstalled,
      missingCredentials: [],
      diagnostics: `Modo simulado activo (${state}). No conecta con WhatsApp real.`,
      checkedAt: this.now().toISOString(),
    });
  }

  async disconnect(input: { accountId: string; actorUserId: number }): Promise<ChannelStatus> {
    const accountId = validateAccountId(input.accountId);
    if (!accountId) {
      throw new ChannelValidationError("El identificador de cuenta no es válido.");
    }
    if (!Number.isSafeInteger(input.actorUserId) || input.actorUserId < 1) {
      throw new ChannelValidationError("El identificador del operador no es válido.");
    }
    await this.qrSessionStore.cancelActiveSessionsForAccount(accountId);
    const account = this.getOrCreateAccount(accountId);
    account.connected = false;
    account.phone = null;
    account.lastEventAt = this.now().toISOString();
    return this.getStatus({ accountId });
  }

  async sendApprovedMessage(intent: ApprovedSendIntent): Promise<ChannelSendResult> {
    const parsed = approvedSendIntentSchema.safeParse(intent);
    if (!parsed.success) {
      return channelSendResultSchema.parse({
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: true,
        errorCode: "VALIDATION_ERROR",
        errorMessage: "La intención de envío simulada no es válida.",
      });
    }

    if (this.sendMode === "timeout_unknown") {
      return channelSendResultSchema.parse({
        status: "unknown",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: true,
        errorCode: "TIMEOUT",
        errorMessage:
          "Simulación: timeout tras despachar envío; requiere conciliación por recibo antes de reintentar.",
      });
    }

    if (this.sendMode === "network_unknown") {
      return channelSendResultSchema.parse({
        status: "unknown",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: true,
        errorCode: "CHANNEL_DELIVERY_UNCERTAIN",
        errorMessage:
          "Simulación: caída de red tras despachar envío; requiere conciliación por recibo.",
      });
    }

    if (this.sendMode === "fail_retryable") {
      return channelSendResultSchema.parse({
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: true,
        simulated: true,
        errorCode: "CHANNEL_UNAVAILABLE",
        errorMessage: "Simulación: fallo temporal antes de aceptación.",
      });
    }

    if (this.sendMode === "fail_permanent") {
      return channelSendResultSchema.parse({
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: true,
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Simulación: rechazo definitivo antes de aceptación.",
      });
    }

    this.sendSequence += 1;
    return channelSendResultSchema.parse({
      status: "accepted_by_channel",
      externalMessageId: `sim.wamid.${parsed.data.outboundJobId}.${this.sendSequence}`,
      acceptedAt: this.now().toISOString(),
      retryable: false,
      simulated: true,
      errorCode: null,
      errorMessage: null,
    });
  }

  normalizeInboundPayload(rawPayload: unknown): NormalizedChannelEvent {
    return normalizeChannelPayload(rawPayload, {
      defaultAccountKey: "default",
      now: this.now,
    });
  }
}

export function createSimulatedChannelAdapter(
  options?: SimulatedChannelAdapterOptions,
): SimulatedChannelAdapter {
  return new SimulatedChannelAdapter(options);
}
