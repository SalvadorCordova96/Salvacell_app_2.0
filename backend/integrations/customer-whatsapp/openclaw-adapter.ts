import { randomUUID } from "node:crypto";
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
import {
  getMissingChannelCredentials,
  readChannelAdminCredentials,
  readChannelSendCredentials,
  resolveDefaultWhatsappAccountId,
  validateAccountId,
} from "./credentials";
import { ChannelValidationError } from "./errors";
import { normalizeChannelPayload } from "./normalizer";
import {
  getDefaultQrSessionStore,
  isSafeQrDataUrl,
  type QrSessionStore,
} from "./qr-session-store";

type AllowedAdminRpcMethod =
  | "channels.status"
  | "web.login.start"
  | "web.login.wait"
  | "channels.logout";

export interface OpenClawChannelAdapterOptions {
  env?: NodeJS.ProcessEnv;
  qrSessionStore?: QrSessionStore;
  now?: () => Date;
  rpcTimeoutMs?: number;
  loginWaitTimeoutMs?: number;
  sendTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface AutoReplyControlAssessment {
  readonly blocked: boolean;
  readonly proof: string;
}

interface RpcResponseSuccess {
  readonly ok: true;
  readonly payload: Record<string, unknown>;
}

interface RpcResponseError {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly httpStatus: number | null;
  readonly timedOut: boolean;
}

type RpcResponse = RpcResponseSuccess | RpcResponseError;

const MAX_GATEWAY_RESPONSE_BYTES = 262_144;
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const DEFAULT_LOGIN_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_SEND_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateTimeoutOption(
  value: number | undefined,
  fallback: number,
  minMs: number,
  maxMs: number,
  label: string,
): number {
  const effective = value ?? fallback;
  if (!Number.isInteger(effective) || effective < minMs || effective > maxMs) {
    throw new ChannelValidationError(
      `${label} debe ser un entero entre ${minMs} y ${maxMs} ms.`,
    );
  }
  return effective;
}

function sanitizeGatewayMessage(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/data:image\/[^\s"']+/gi, "[qr-redacted]")
    .trim()
    .slice(0, maxLen);
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /timed?\s*out|aborted/i.test(error.message)
  );
}

function isPluginMissingError(code: string, message: string): boolean {
  const combined = `${code} ${message}`.toLocaleLowerCase("en-US");
  return (
    combined.includes("plugin_missing") ||
    combined.includes("channel_not_installed") ||
    combined.includes("not installed") ||
    combined.includes("unknown channel") ||
    combined.includes("@openclaw/whatsapp")
  );
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const raw = await response.text();
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    throw new Error("gateway_response_too_large");
  }
  return raw;
}

function findWhatsappSection(payload: Record<string, unknown>): Record<string, unknown> | null {
  if (isRecord(payload.channels) && isRecord(payload.channels.whatsapp)) {
    return payload.channels.whatsapp;
  }
  if (Array.isArray(payload.channels)) {
    const match = payload.channels.find(
      (item) => isRecord(item) && String(item.id ?? item.channel ?? "").toLocaleLowerCase("en-US") === "whatsapp",
    );
    if (isRecord(match)) return match;
  }
  if (isRecord(payload.whatsapp)) {
    return payload.whatsapp;
  }
  return null;
}

function findWhatsappAccountRecord(
  whatsapp: Record<string, unknown>,
  payload: Record<string, unknown>,
  accountId: string,
): Record<string, unknown> | null {
  if (isRecord(whatsapp.accounts) && isRecord(whatsapp.accounts[accountId])) {
    return whatsapp.accounts[accountId];
  }
  if (Array.isArray(whatsapp.accounts)) {
    const found = whatsapp.accounts.find(
      (item) => isRecord(item) && String(item.accountId ?? item.id ?? "") === accountId,
    );
    if (isRecord(found)) return found;
  }
  if (isRecord(payload.channelAccounts) && isRecord(payload.channelAccounts.whatsapp)) {
    const waAccounts = payload.channelAccounts.whatsapp;
    if (isRecord(waAccounts[accountId])) return waAccounts[accountId];
  }
  if (accountId === "default") {
    return whatsapp;
  }
  return null;
}

export function evaluateGatewayAutoReplyControl(
  payload: Record<string, unknown>,
  pluginInstalled: boolean,
  accountId = "default",
): AutoReplyControlAssessment {
  if (!pluginInstalled) {
    return {
      blocked: true,
      proof:
        "Plugin @openclaw/whatsapp no instalado en el Gateway OpenClaw; sin recepción ni respuesta autónoma activa.",
    };
  }

  const whatsapp = findWhatsappSection(payload);
  const plugins = isRecord(payload.plugins) ? payload.plugins : null;
  const candidate =
    (whatsapp && isRecord(whatsapp.salvacelBridge) ? whatsapp.salvacelBridge : null) ??
    (whatsapp && isRecord(whatsapp.inboundControl) ? whatsapp.inboundControl : null) ??
    (isRecord(payload.salvacelBridge) ? payload.salvacelBridge : null) ??
    (plugins && isRecord(plugins.salvacelCustomerReplies) ? plugins.salvacelCustomerReplies : null);

  const beforeDispatchHandled =
    candidate?.pluginId === "salvacel-customer-channel-bridge" &&
    candidate?.channel === "whatsapp" &&
    Array.isArray(candidate?.accountIds) &&
    candidate.accountIds.includes(accountId) &&
    candidate?.beforeDispatchHandled === true;
  const replySendingCancelled =
    candidate?.replyPayloadSendingCancelled === true;
  const outboundBridgeOnly = candidate?.outboundBridgeOnly === true;

  if (beforeDispatchHandled && replySendingCancelled && outboundBridgeOnly) {
    return {
      blocked: true,
      proof:
        "Control técnico confirmado en Gateway OpenClaw 2026.10.5: before_dispatch ({ handled: true }) + reply_payload_sending ({ cancel: true }) + envío exclusivo vía puente acotado.",
    };
  }

  return {
    blocked: false,
    proof:
      "Control técnico NO confirmado en Gateway OpenClaw: faltan hooks before_dispatch ({ handled: true }) y/o reply_payload_sending ({ cancel: true }). Vinculación bloqueada por seguridad.",
  };
}

export class OpenClawChannelAdapter implements ChannelPort {
  readonly kind = "openclaw_gateway" as const;

  private readonly env: NodeJS.ProcessEnv;
  private readonly qrSessionStore: QrSessionStore;
  private readonly now: () => Date;
  private readonly rpcTimeoutMs: number;
  private readonly loginWaitTimeoutMs: number;
  private readonly sendTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenClawChannelAdapterOptions = {}) {
    this.env = options.env ?? process.env;
    this.qrSessionStore = options.qrSessionStore ?? getDefaultQrSessionStore();
    this.now = options.now ?? (() => new Date());
    this.rpcTimeoutMs = validateTimeoutOption(
      options.rpcTimeoutMs,
      DEFAULT_RPC_TIMEOUT_MS,
      1_000,
      60_000,
      "rpcTimeoutMs",
    );
    this.loginWaitTimeoutMs = validateTimeoutOption(
      options.loginWaitTimeoutMs,
      DEFAULT_LOGIN_WAIT_TIMEOUT_MS,
      1_000,
      60_000,
      "loginWaitTimeoutMs",
    );
    this.sendTimeoutMs = validateTimeoutOption(
      options.sendTimeoutMs,
      DEFAULT_SEND_TIMEOUT_MS,
      500,
      60_000,
      "sendTimeoutMs",
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private resolveAccount(accountId: string): string {
    const valid = validateAccountId(accountId);
    if (!valid) {
      throw new ChannelValidationError("El identificador de cuenta WhatsApp no es válido.");
    }
    return valid;
  }

  private async callAdminRpc(
    method: AllowedAdminRpcMethod,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<RpcResponse> {
    const creds = readChannelAdminCredentials(this.env);
    if (!creds.ok) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        message: "Faltan credenciales del servidor para admin-http-rpc de OpenClaw.",
        httpStatus: null,
        timedOut: false,
      };
    }

    const requestId = `salvacel-${randomUUID()}`;
    try {
      const response = await this.fetchImpl(creds.adminRpcUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.adminToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ id: requestId, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const rawText = await readBoundedText(response, MAX_GATEWAY_RESPONSE_BYTES);
      let parsed: unknown;
      try {
        parsed = rawText ? JSON.parse(rawText) : {};
      } catch {
        return {
          ok: false,
          code: "INVALID_GATEWAY_RESPONSE",
          message: "El Gateway OpenClaw devolvió una respuesta JSON inválida.",
          httpStatus: response.status,
          timedOut: false,
        };
      }

      if (!isRecord(parsed)) {
        return {
          ok: false,
          code: "INVALID_GATEWAY_RESPONSE",
          message: "El Gateway OpenClaw devolvió un formato inesperado.",
          httpStatus: response.status,
          timedOut: false,
        };
      }

      if (!response.ok || parsed.ok === false || isRecord(parsed.error)) {
        const errObj = isRecord(parsed.error) ? parsed.error : {};
        const code =
          sanitizeGatewayMessage(errObj.code, 80) ||
          (response.status === 401 || response.status === 403
            ? "UNAUTHORIZED"
            : `GATEWAY_HTTP_${response.status}`);
        const message =
          sanitizeGatewayMessage(errObj.message ?? parsed.message, 400) ||
          "El Gateway OpenClaw rechazó la operación RPC.";
        return {
          ok: false,
          code,
          message,
          httpStatus: response.status,
          timedOut: false,
        };
      }

      const payload = isRecord(parsed.payload)
        ? parsed.payload
        : isRecord(parsed.result)
          ? parsed.result
          : parsed;
      return { ok: true, payload };
    } catch (error) {
      return {
        ok: false,
        code: isTimeoutError(error) ? "TIMEOUT" : "GATEWAY_UNREACHABLE",
        message: isTimeoutError(error)
          ? "Tiempo de espera agotado al consultar admin-http-rpc de OpenClaw."
          : "No se pudo conectar con admin-http-rpc de OpenClaw.",
        httpStatus: null,
        timedOut: isTimeoutError(error),
      };
    }
  }

  private buildNotConfiguredStatus(accountId: string): ChannelStatus {
    return channelStatusSchema.parse({
      accountId,
      channel: "whatsapp",
      state: "not_configured",
      connectedPhone: null,
      lastEventAt: null,
      autoReplyBlocked: true,
      autoReplyControlProof:
        "Canal no configurado en servidor; sin conexión activa al Gateway ni respuesta autónoma.",
      transportMode: "unconfigured",
      pluginInstalled: null,
      missingCredentials: getMissingChannelCredentials(this.env),
      diagnostics:
        "Faltan referencias de credenciales/URLs del Gateway OpenClaw en el servidor para operar el canal WhatsApp.",
      checkedAt: this.now().toISOString(),
    });
  }

  private async readBridgeControlStatus(accountId: string): Promise<Record<string, unknown> | null> {
    const creds = readChannelSendCredentials(this.env);
    if (!creds.ok) return null;

    let statusUrl: URL;
    try {
      statusUrl = new URL(creds.sendUrl);
      if (statusUrl.pathname !== "/api/v1/salvacel/customer-send") return null;
      statusUrl.pathname = "/api/v1/salvacel/bridge-status";
    } catch {
      return null;
    }

    try {
      const response = await this.fetchImpl(statusUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${creds.sendToken}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(this.rpcTimeoutMs),
      });
      const raw = await readBoundedText(response, 16_384);
      if (!response.ok) return null;
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (!isRecord(parsed) || !isRecord(parsed.salvacelBridge)) return null;
      const candidate = parsed.salvacelBridge;
      if (candidate.channel !== "whatsapp" || !Array.isArray(candidate.accountIds) || !candidate.accountIds.includes(accountId)) {
        return null;
      }
      return { salvacelBridge: candidate };
    } catch {
      return null;
    }
  }

  async getStatus(input: { accountId: string }): Promise<ChannelStatus> {
    const accountId = this.resolveAccount(input.accountId);
    const adminCreds = readChannelAdminCredentials(this.env);
    if (!adminCreds.ok) {
      return this.buildNotConfiguredStatus(accountId);
    }

    const rpc = await this.callAdminRpc("channels.status", { probe: true }, this.rpcTimeoutMs);
    const missingCredentials = getMissingChannelCredentials(this.env);
    const checkedAt = this.now().toISOString();

    if (!rpc.ok) {
      if (isPluginMissingError(rpc.code, rpc.message)) {
        return channelStatusSchema.parse({
          accountId,
          channel: "whatsapp",
          state: "plugin_missing",
          connectedPhone: null,
          lastEventAt: null,
          autoReplyBlocked: true,
          autoReplyControlProof:
            "Plugin @openclaw/whatsapp no instalado en el Gateway OpenClaw; sin recepción ni respuesta autónoma activa.",
          transportMode: "openclaw_gateway",
          pluginInstalled: false,
          missingCredentials,
          diagnostics:
            "El Gateway OpenClaw respondió, pero @openclaw/whatsapp no está instalado.",
          checkedAt,
        });
      }

      return channelStatusSchema.parse({
        accountId,
        channel: "whatsapp",
        state: "degraded",
        connectedPhone: null,
        lastEventAt: null,
        autoReplyBlocked: true,
        autoReplyControlProof:
          "Gateway OpenClaw no disponible o rechazó la consulta; no se habilita vinculación ni envío autónomo.",
        transportMode: "openclaw_gateway",
        pluginInstalled: null,
        missingCredentials,
        diagnostics: sanitizeGatewayMessage(rpc.message, 500) || "Error al consultar el Gateway OpenClaw.",
        checkedAt,
      });
    }

    const whatsapp = findWhatsappSection(rpc.payload);
    const installedFlag =
      whatsapp !== null &&
      whatsapp.installed !== false &&
      whatsapp.pluginInstalled !== false &&
      String(whatsapp.status ?? "").toLocaleLowerCase("en-US") !== "not_installed";

    if (!installedFlag || !whatsapp) {
      return channelStatusSchema.parse({
        accountId,
        channel: "whatsapp",
        state: "plugin_missing",
        connectedPhone: null,
        lastEventAt: null,
        autoReplyBlocked: true,
        autoReplyControlProof:
          "Plugin @openclaw/whatsapp no instalado en el Gateway OpenClaw; sin recepción ni respuesta autónoma activa.",
        transportMode: "openclaw_gateway",
        pluginInstalled: false,
        missingCredentials,
        diagnostics:
          "El Gateway OpenClaw está activo, pero el plugin externo @openclaw/whatsapp no está instalado.",
        checkedAt,
      });
    }

    const bridgeStatus = await this.readBridgeControlStatus(accountId);
    const autoReply = evaluateGatewayAutoReplyControl(bridgeStatus ?? {}, true, accountId);
    const accountRecord = findWhatsappAccountRecord(whatsapp, rpc.payload, accountId);
    const rawState = String(accountRecord?.state ?? accountRecord?.status ?? "").toLocaleLowerCase("en-US");
    let state: ChannelState = "disconnected";
    if (
      accountRecord?.connected === true ||
      rawState === "connected" ||
      (accountRecord?.linked === true && accountRecord?.running === true)
    ) {
      state = "connected";
    } else if (rawState === "linking" || accountRecord?.qrPending === true) {
      state = "linking";
    } else if (rawState === "degraded" || rawState === "reconnecting" || Boolean(accountRecord?.lastError)) {
      state = "degraded";
    }

    const connectedPhoneRaw =
      accountRecord?.connectedPhone ?? accountRecord?.phone ?? accountRecord?.selfPhone;
    const connectedPhone =
      typeof connectedPhoneRaw === "string" && connectedPhoneRaw.trim().length > 0
        ? connectedPhoneRaw.trim().slice(0, 64)
        : null;
    const lastEventRaw = accountRecord?.lastEventAt;
    const lastEventAt =
      typeof lastEventRaw === "string" && Number.isFinite(Date.parse(lastEventRaw))
        ? new Date(Date.parse(lastEventRaw)).toISOString()
        : null;

    const diagnosticsParts: string[] = [
      `Gateway OpenClaw consultado (${state}).`,
    ];
    if (!autoReply.blocked) {
      diagnosticsParts.push("Falta confirmación técnica de hooks contra respuestas autónomas.");
    }
    if (missingCredentials.length > 0) {
      diagnosticsParts.push(`Credenciales pendientes: ${missingCredentials.join(", ")}.`);
    }

    return channelStatusSchema.parse({
      accountId,
      channel: "whatsapp",
      state,
      connectedPhone,
      lastEventAt,
      autoReplyBlocked: autoReply.blocked,
      autoReplyControlProof: autoReply.proof,
      transportMode: "openclaw_gateway",
      pluginInstalled: true,
      missingCredentials,
      diagnostics: diagnosticsParts.join(" ").slice(0, 600),
      checkedAt,
    });
  }

  async startLink(input: {
    accountId: string;
    actorUserId: number;
    force?: boolean;
  }): Promise<QrLinkSession> {
    const accountId = this.resolveAccount(input.accountId);
    if (!Number.isSafeInteger(input.actorUserId) || input.actorUserId < 1) {
      throw new ChannelValidationError("El identificador del operador no es válido.");
    }
    const force = Boolean(input.force);
    const adminCreds = readChannelAdminCredentials(this.env);
    if (!adminCreds.ok) {
      return qrLinkSessionSchema.parse({
        linkSessionId: `unconfigured-${accountId}`,
        accountId,
        status: "not_configured",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: "Faltan credenciales de servidor para iniciar vinculación QR en OpenClaw.",
        updatedAt: this.now().toISOString(),
      });
    }

    const preflight = await this.getStatus({ accountId });
    if (preflight.state === "not_configured") {
      return qrLinkSessionSchema.parse({
        linkSessionId: `unconfigured-${accountId}`,
        accountId,
        status: "not_configured",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: "Falta configurar el acceso al Gateway OpenClaw en el servidor.",
        updatedAt: this.now().toISOString(),
      });
    }

    if (preflight.state === "plugin_missing") {
      return qrLinkSessionSchema.parse({
        linkSessionId: `plugin-missing-${accountId}`,
        accountId,
        status: "plugin_missing",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: "El plugin @openclaw/whatsapp no está instalado en el Gateway OpenClaw.",
        updatedAt: this.now().toISOString(),
      });
    }

    // Fail-closed security invariant: never link a WhatsApp session if silent-receive hooks are unconfirmed.
    if (!preflight.autoReplyBlocked) {
      return qrLinkSessionSchema.parse({
        linkSessionId: `guard-blocked-${accountId}`,
        accountId,
        status: "failed",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: false,
        simulated: false,
        message:
          "Vinculación bloqueada por seguridad: el Gateway no confirmó los hooks técnicos before_dispatch y reply_payload_sending contra respuestas autónomas.",
        updatedAt: this.now().toISOString(),
      });
    }

    if (preflight.state === "connected" && !force) {
      return qrLinkSessionSchema.parse({
        linkSessionId: `linked-${accountId}`,
        accountId,
        status: "connected",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: preflight.connectedPhone,
        autoReplyBlocked: true,
        simulated: false,
        message: "La cuenta WhatsApp ya está vinculada en OpenClaw.",
        updatedAt: this.now().toISOString(),
      });
    }

    await this.qrSessionStore.cancelActiveSessionsForAccount(accountId);

    const rpc = await this.callAdminRpc(
      "web.login.start",
      {
        channel: "whatsapp",
        accountId,
        force,
        timeoutMs: this.rpcTimeoutMs,
      },
      this.rpcTimeoutMs,
    );

    if (!rpc.ok) {
      const pluginMissing = isPluginMissingError(rpc.code, rpc.message);
      return qrLinkSessionSchema.parse({
        linkSessionId: `${pluginMissing ? "plugin-missing" : "failed"}-${accountId}`,
        accountId,
        status: pluginMissing ? "plugin_missing" : "failed",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: pluginMissing
          ? "El plugin @openclaw/whatsapp no está instalado en el Gateway OpenClaw."
          : sanitizeGatewayMessage(rpc.message, 450) || "No se pudo iniciar la sesión QR en OpenClaw.",
        updatedAt: this.now().toISOString(),
      });
    }

    const payload = rpc.payload;
    const connectedPhoneRaw = payload.connectedPhone ?? payload.phone;
    const connectedPhone =
      typeof connectedPhoneRaw === "string" && connectedPhoneRaw.trim().length > 0
        ? connectedPhoneRaw.trim().slice(0, 64)
        : null;
    const providerSessionKey =
      typeof payload.sessionKey === "string"
        ? payload.sessionKey.trim().slice(0, 200)
        : typeof payload.loginSessionKey === "string"
          ? payload.loginSessionKey.trim().slice(0, 200)
          : null;

    if (
      payload.connected === true ||
      payload.alreadyLinked === true ||
      payload.status === "connected"
    ) {
      const created = await this.qrSessionStore.createSession({
        accountKey: accountId,
        actorUserId: input.actorUserId,
        providerSessionKey,
        qrDataUrl: null,
        status: "connected",
      });
      return qrLinkSessionSchema.parse({
        linkSessionId: created.record.linkSessionId,
        accountId,
        status: "connected",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone,
        autoReplyBlocked: true,
        simulated: false,
        message: "La cuenta WhatsApp ya se encuentra vinculada.",
        updatedAt: created.record.updatedAt,
      });
    }

    const qrDataUrl = payload.qrDataUrl;
    if (!isSafeQrDataUrl(qrDataUrl)) {
      return qrLinkSessionSchema.parse({
        linkSessionId: `failed-${accountId}`,
        accountId,
        status: "failed",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: "OpenClaw no devolvió una imagen QR válida para iniciar la vinculación.",
        updatedAt: this.now().toISOString(),
      });
    }

    const expiresAt =
      typeof payload.expiresAt === "string"
        ? payload.expiresAt
        : typeof payload.expiresInMs === "number" && Number.isFinite(payload.expiresInMs)
          ? new Date(this.now().getTime() + payload.expiresInMs).toISOString()
          : null;

    const created = await this.qrSessionStore.createSession({
      accountKey: accountId,
      actorUserId: input.actorUserId,
      providerSessionKey,
      qrDataUrl,
      expiresAt,
      status: "linking",
    });

    return qrLinkSessionSchema.parse({
      linkSessionId: created.record.linkSessionId,
      accountId,
      status: "linking",
      qrDataUrl: created.qrDataUrl,
      expiresAt: created.record.expiresAt,
      connectedPhone: null,
      autoReplyBlocked: true,
      simulated: false,
      message: "Escanea el código QR temporal desde WhatsApp en el teléfono autorizado.",
      updatedAt: created.record.updatedAt,
    });
  }

  async getLinkStatus(input: {
    linkSessionId: string;
    accountId: string;
    actorUserId: number;
  }): Promise<QrLinkSession> {
    const accountId = this.resolveAccount(input.accountId);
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
        simulated: false,
        message:
          owned.record.status === "expired"
            ? "El código QR caducó. Genera uno nuevo para continuar."
            : owned.record.status === "cancelled"
              ? "La sesión de vinculación fue cancelada."
              : null,
        updatedAt: owned.record.updatedAt,
      });
    }

    const adminCreds = readChannelAdminCredentials(this.env);
    if (!adminCreds.ok) {
      return qrLinkSessionSchema.parse({
        linkSessionId: owned.record.linkSessionId,
        accountId,
        status: "not_configured",
        qrDataUrl: null,
        expiresAt: owned.record.expiresAt,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: "Faltan credenciales de servidor para consultar el estado QR.",
        updatedAt: this.now().toISOString(),
      });
    }

    const params: Record<string, unknown> = {
      channel: "whatsapp",
      accountId,
      timeoutMs: this.loginWaitTimeoutMs,
    };
    if (owned.record.providerSessionKey) {
      params.sessionKey = owned.record.providerSessionKey;
    }
    if (owned.qrDataUrl) {
      params.currentQrDataUrl = owned.qrDataUrl;
    }

    const rpc = await this.callAdminRpc("web.login.wait", params, this.loginWaitTimeoutMs + 2_000);
    if (!rpc.ok) {
      if (rpc.timedOut) {
        const refreshed = await this.qrSessionStore.getOwnedSession({
          linkSessionId: owned.record.linkSessionId,
          accountKey: accountId,
          actorUserId: input.actorUserId,
        });
        return qrLinkSessionSchema.parse({
          linkSessionId: refreshed.record.linkSessionId,
          accountId,
          status: refreshed.record.status,
          qrDataUrl: refreshed.qrDataUrl,
          expiresAt: refreshed.record.expiresAt,
          connectedPhone: null,
          autoReplyBlocked: true,
          simulated: false,
          message:
            refreshed.record.status === "expired"
              ? "El código QR caducó. Solicita uno nuevo."
              : "Esperando confirmación de escaneo QR.",
          updatedAt: refreshed.record.updatedAt,
        });
      }
      if (isPluginMissingError(rpc.code, rpc.message)) {
        await this.qrSessionStore.transitionOwnedSession({
          linkSessionId: owned.record.linkSessionId,
          accountKey: accountId,
          actorUserId: input.actorUserId,
          status: "failed",
        });
        return qrLinkSessionSchema.parse({
          linkSessionId: owned.record.linkSessionId,
          accountId,
          status: "plugin_missing",
          qrDataUrl: null,
          expiresAt: null,
          connectedPhone: null,
          autoReplyBlocked: true,
          simulated: false,
          message: "El plugin @openclaw/whatsapp no está instalado en el Gateway OpenClaw.",
          updatedAt: this.now().toISOString(),
        });
      }
      const failed = await this.qrSessionStore.transitionOwnedSession({
        linkSessionId: owned.record.linkSessionId,
        accountKey: accountId,
        actorUserId: input.actorUserId,
        status: "failed",
      });
      return qrLinkSessionSchema.parse({
        linkSessionId: failed.record.linkSessionId,
        accountId,
        status: "failed",
        qrDataUrl: null,
        expiresAt: failed.record.expiresAt,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: sanitizeGatewayMessage(rpc.message, 450) || "Error al seguir la vinculación QR.",
        updatedAt: failed.record.updatedAt,
      });
    }

    const payload = rpc.payload;
    if (payload.connected === true || payload.status === "connected") {
      const connected = await this.qrSessionStore.transitionOwnedSession({
        linkSessionId: owned.record.linkSessionId,
        accountKey: accountId,
        actorUserId: input.actorUserId,
        status: "connected",
      });
      const phoneRaw = payload.connectedPhone ?? payload.phone;
      const connectedPhone =
        typeof phoneRaw === "string" && phoneRaw.trim().length > 0
          ? phoneRaw.trim().slice(0, 64)
          : null;
      return qrLinkSessionSchema.parse({
        linkSessionId: connected.record.linkSessionId,
        accountId,
        status: "connected",
        qrDataUrl: null,
        expiresAt: null,
        connectedPhone,
        autoReplyBlocked: true,
        simulated: false,
        message: "Cuenta WhatsApp vinculada. Las respuestas autónomas permanecen bloqueadas.",
        updatedAt: connected.record.updatedAt,
      });
    }

    if (payload.expired === true || payload.status === "expired") {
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
        simulated: false,
        message: "El código QR caducó. Genera uno nuevo para vincular.",
        updatedAt: expired.record.updatedAt,
      });
    }

    if (payload.cancelled === true || payload.status === "cancelled") {
      const cancelled = await this.qrSessionStore.transitionOwnedSession({
        linkSessionId: owned.record.linkSessionId,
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
        simulated: false,
        message: "Vinculación QR cancelada.",
        updatedAt: cancelled.record.updatedAt,
      });
    }

    if (
      isSafeQrDataUrl(payload.qrDataUrl) &&
      (payload.rotated === true || payload.qrDataUrl !== owned.qrDataUrl)
    ) {
      const expiresAt =
        typeof payload.expiresAt === "string"
          ? payload.expiresAt
          : typeof payload.expiresInMs === "number" && Number.isFinite(payload.expiresInMs)
            ? new Date(this.now().getTime() + payload.expiresInMs).toISOString()
            : null;
      const rotated = await this.qrSessionStore.rotateQr({
        linkSessionId: owned.record.linkSessionId,
        accountKey: accountId,
        actorUserId: input.actorUserId,
        qrDataUrl: payload.qrDataUrl,
        providerSessionKey:
          typeof payload.sessionKey === "string" ? payload.sessionKey.trim().slice(0, 200) : undefined,
        expiresAt,
      });
      return qrLinkSessionSchema.parse({
        linkSessionId: rotated.record.linkSessionId,
        accountId,
        status: "linking",
        qrDataUrl: rotated.qrDataUrl,
        expiresAt: rotated.record.expiresAt,
        connectedPhone: null,
        autoReplyBlocked: true,
        simulated: false,
        message: "Código QR renovado. Escanéalo antes de su vencimiento.",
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
      simulated: false,
      message: "Esperando escaneo del código QR.",
      updatedAt: owned.record.updatedAt,
    });
  }

  async cancelLink(input: {
    linkSessionId: string;
    accountId: string;
    actorUserId: number;
  }): Promise<QrLinkSession> {
    const accountId = this.resolveAccount(input.accountId);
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
      simulated: false,
      message: "Sesión de vinculación QR cancelada y limpiada de memoria.",
      updatedAt: cancelled.record.updatedAt,
    });
  }

  async disconnect(input: { accountId: string; actorUserId: number }): Promise<ChannelStatus> {
    const accountId = this.resolveAccount(input.accountId);
    if (!Number.isSafeInteger(input.actorUserId) || input.actorUserId < 1) {
      throw new ChannelValidationError("El identificador del operador no es válido.");
    }

    await this.qrSessionStore.cancelActiveSessionsForAccount(accountId);

    const adminCreds = readChannelAdminCredentials(this.env);
    if (!adminCreds.ok) {
      return this.buildNotConfiguredStatus(accountId);
    }

    const rpc = await this.callAdminRpc(
      "channels.logout",
      { channel: "whatsapp", accountId },
      this.rpcTimeoutMs,
    );
    const checkedAt = this.now().toISOString();
    const missingCredentials = getMissingChannelCredentials(this.env);

    if (!rpc.ok) {
      if (isPluginMissingError(rpc.code, rpc.message)) {
        return channelStatusSchema.parse({
          accountId,
          channel: "whatsapp",
          state: "plugin_missing",
          connectedPhone: null,
          lastEventAt: null,
          autoReplyBlocked: true,
          autoReplyControlProof:
            "Plugin @openclaw/whatsapp no instalado en el Gateway OpenClaw.",
          transportMode: "openclaw_gateway",
          pluginInstalled: false,
          missingCredentials,
          diagnostics: "No se cerró sesión porque @openclaw/whatsapp no está instalado.",
          checkedAt,
        });
      }
      return channelStatusSchema.parse({
        accountId,
        channel: "whatsapp",
        state: "degraded",
        connectedPhone: null,
        lastEventAt: null,
        autoReplyBlocked: true,
        autoReplyControlProof:
          "Sesiones QR locales limpiadas; OpenClaw devolvió error al cerrar sesión del canal.",
        transportMode: "openclaw_gateway",
        pluginInstalled: null,
        missingCredentials,
        diagnostics: sanitizeGatewayMessage(rpc.message, 500) || "Error al desconectar el canal en OpenClaw.",
        checkedAt,
      });
    }

    return channelStatusSchema.parse({
      accountId,
      channel: "whatsapp",
      state: "disconnected",
      connectedPhone: null,
      lastEventAt: checkedAt,
      autoReplyBlocked: true,
      autoReplyControlProof:
        "Canal desconectado vía channels.logout y sesiones QR temporales purgadas.",
      transportMode: "openclaw_gateway",
      pluginInstalled: true,
      missingCredentials,
      diagnostics: "Sesión WhatsApp cerrada correctamente en OpenClaw.",
      checkedAt,
    });
  }

  async sendApprovedMessage(intent: ApprovedSendIntent): Promise<ChannelSendResult> {
    const parsedIntent = approvedSendIntentSchema.safeParse(intent);
    if (!parsedIntent.success) {
      return channelSendResultSchema.parse({
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: false,
        errorCode: "VALIDATION_ERROR",
        errorMessage: "La intención de envío aprobado no cumple el contrato estricto.",
      });
    }

    const validIntent = parsedIntent.data;
    if (!validateAccountId(validIntent.accountKey)) {
      return channelSendResultSchema.parse({
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: false,
        errorCode: "VALIDATION_ERROR",
        errorMessage: "El identificador accountKey de la intención de envío no es válido.",
      });
    }
    const sendCreds = readChannelSendCredentials(this.env);
    if (!sendCreds.ok) {
      return channelSendResultSchema.parse({
        status: "failed",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: false,
        errorCode: "NOT_CONFIGURED",
        errorMessage:
          "El puente acotado de envío no está configurado en el servidor (faltan credenciales/URL).",
      });
    }

    try {
      const response = await this.fetchImpl(sendCreds.sendUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sendCreds.sendToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "Idempotency-Key": validIntent.idempotencyKey,
        },
        body: JSON.stringify({
          channel: "whatsapp",
          accountKey: validIntent.accountKey,
          outboundJobId: validIntent.outboundJobId,
          conversationId: validIntent.conversationId,
          externalChatId: validIntent.externalChatId,
          recipientPhone: validIntent.recipientPhone,
          finalText: validIntent.finalText,
          idempotencyKey: validIntent.idempotencyKey,
          approvedByUserId: validIntent.approvedByUserId,
          approvedAt: validIntent.approvedAt,
        }),
        signal: AbortSignal.timeout(this.sendTimeoutMs),
      });

      const rawText = await readBoundedText(response, MAX_GATEWAY_RESPONSE_BYTES);
      let body: Record<string, unknown> | null = null;
      if (rawText) {
        try {
          const decoded = JSON.parse(rawText);
          if (isRecord(decoded)) body = decoded;
        } catch {
          body = null;
        }
      }

      if (response.ok) {
        const extIdRaw = body?.externalMessageId ?? body?.messageId ?? body?.id;
        const externalMessageId =
          typeof extIdRaw === "string" && extIdRaw.trim().length > 0
            ? extIdRaw.trim().slice(0, 200)
            : null;
        if (!externalMessageId) {
          return channelSendResultSchema.parse({
            status: "unknown",
            externalMessageId: null,
            acceptedAt: null,
            retryable: false,
            simulated: false,
            errorCode: "CHANNEL_AMBIGUOUS_RESPONSE",
            errorMessage:
              "El puente respondió 2xx sin externalMessageId; requiere conciliación por recibo antes de reintentar (sin garantía exactly-once del proveedor).",
          });
        }
        const acceptedAtRaw = body?.acceptedAt;
        const acceptedAt =
          typeof acceptedAtRaw === "string" && Number.isFinite(Date.parse(acceptedAtRaw))
            ? new Date(Date.parse(acceptedAtRaw)).toISOString()
            : this.now().toISOString();
        return channelSendResultSchema.parse({
          status: "accepted_by_channel",
          externalMessageId,
          acceptedAt,
          retryable: false,
          simulated: false,
          errorCode: null,
          errorMessage: null,
        });
      }

      if (response.status === 504) {
        return channelSendResultSchema.parse({
          status: "unknown",
          externalMessageId: null,
          acceptedAt: null,
          retryable: false,
          simulated: false,
          errorCode: "TIMEOUT",
          errorMessage:
            "Tiempo de espera agotado en el puente de envío (HTTP 504); requiere conciliación por recibo antes de reintentar.",
        });
      }

      const bodyErrorCode = sanitizeGatewayMessage(body?.errorCode ?? body?.code, 80);
      const bodyErrorMessage = sanitizeGatewayMessage(
        body?.errorMessage ?? body?.error ?? body?.message,
        450,
      );

      if (response.status >= 400 && response.status < 500) {
        const retryable = response.status === 429;
        const fallbackCode =
          response.status === 401 || response.status === 403
            ? "UNAUTHORIZED"
            : response.status === 429
              ? "RATE_LIMITED"
              : "VALIDATION_ERROR";
        return channelSendResultSchema.parse({
          status: "failed",
          externalMessageId: null,
          acceptedAt: null,
          retryable,
          simulated: false,
          errorCode: bodyErrorCode || fallbackCode,
          errorMessage:
            bodyErrorMessage || `El puente rechazó la intención antes de enviarla (HTTP ${response.status}).`,
        });
      }

      // 5xx responses: only mark as clear pre-acceptance failure when the bridge explicitly reports accepted === false
      // or a known pre-dispatch condition; otherwise return unknown for reconciliation (never blind retry).
      const explicitPreAcceptance =
        body?.accepted === false ||
        bodyErrorCode === "CHANNEL_PLUGIN_MISSING" ||
        bodyErrorCode === "NOT_CONFIGURED";
      if (explicitPreAcceptance) {
        const nonRetryable =
          bodyErrorCode === "CHANNEL_PLUGIN_MISSING" ||
          bodyErrorCode === "NOT_CONFIGURED" ||
          bodyErrorCode === "AUTO_REPLY_GUARD_FAILED";
        return channelSendResultSchema.parse({
          status: "failed",
          externalMessageId: null,
          acceptedAt: null,
          retryable: !nonRetryable,
          simulated: false,
          errorCode: bodyErrorCode || "CHANNEL_UNAVAILABLE",
          errorMessage:
            bodyErrorMessage ||
            `El puente de envío rechazó el mensaje antes de despacharlo (HTTP ${response.status}).`,
        });
      }

      return channelSendResultSchema.parse({
        status: "unknown",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: false,
        errorCode: "CHANNEL_DELIVERY_UNCERTAIN",
        errorMessage:
          "Respuesta 5xx ambigua tras despachar al puente de envío; requiere conciliación por recibo antes de reintentar (el proveedor no garantiza entrega única).",
      });
    } catch (error) {
      const timedOut = isTimeoutError(error);
      return channelSendResultSchema.parse({
        status: "unknown",
        externalMessageId: null,
        acceptedAt: null,
        retryable: false,
        simulated: false,
        errorCode: timedOut ? "TIMEOUT" : "CHANNEL_DELIVERY_UNCERTAIN",
        errorMessage: timedOut
          ? "Tiempo de espera agotado tras despachar la intención de envío; requiere conciliación por recibo y no debe reenviarse a ciegas."
          : "Error de red tras despachar la intención de envío; requiere conciliación por recibo antes de reintentar (el proveedor no garantiza entrega única).",
      });
    }
  }

  normalizeInboundPayload(rawPayload: unknown): NormalizedChannelEvent {
    return normalizeChannelPayload(rawPayload, {
      defaultAccountKey: resolveDefaultWhatsappAccountId(this.env),
      now: this.now,
    });
  }
}

export function createOpenClawChannelAdapter(
  options?: OpenClawChannelAdapterOptions,
): OpenClawChannelAdapter {
  return new OpenClawChannelAdapter(options);
}
