import {
  MESSAGING_LIMITS,
  attachmentMetadataSchema,
  normalizeCustomerPhone,
  normalizedChannelEventSchema,
  type AttachmentKind,
  type AttachmentMetadata,
  type ChannelState,
  type NormalizedChannelEvent,
} from "@/shared/customer-messaging/contracts";
import { validateAccountId } from "./credentials";
import { ChannelNormalizationError } from "./errors";

export type DeliveryReceiptState = "accepted_by_channel" | "delivered" | "read" | "failed";

export interface NormalizePayloadOptions {
  defaultAccountKey?: string;
  now?: () => Date;
}

export interface NormalizedEventBatchResult {
  events: NormalizedChannelEvent[];
  duplicateCount: number;
}

const DELIVERY_RECEIPT_RANK: Record<Exclude<DeliveryReceiptState, "failed">, number> = {
  accepted_by_channel: 1,
  delivered: 2,
  read: 3,
};

const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);
const MAX_VALID_EPOCH_MS = Date.UTC(2100, 0, 1);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function normalizeTimestamp(raw: unknown, now: () => Date): string {
  if (raw === undefined || raw === null || raw === "") {
    return now().toISOString();
  }
  let ms: number;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      throw new ChannelNormalizationError("La marca temporal del evento no es válida.");
    }
    ms = raw < 1_000_000_000_000 ? raw * 1000 : raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const parsedNum = Number(trimmed);
      ms = parsedNum < 1_000_000_000_000 ? parsedNum * 1000 : parsedNum;
    } else {
      ms = Date.parse(trimmed);
    }
  } else {
    throw new ChannelNormalizationError("La marca temporal del evento tiene un tipo no soportado.");
  }
  if (!Number.isFinite(ms) || ms < MIN_VALID_EPOCH_MS || ms > MAX_VALID_EPOCH_MS) {
    throw new ChannelNormalizationError("La marca temporal del evento está fuera de rango.");
  }
  return new Date(ms).toISOString();
}

function assertSupportedIndividualChat(chatId: string, record: Record<string, unknown>): string {
  const trimmed = chatId.trim();
  const lower = trimmed.toLocaleLowerCase("en-US");
  if (!trimmed || trimmed.length > 200) {
    throw new ChannelNormalizationError("El identificador de conversación externa no es válido.");
  }
  if (
    record.isGroup === true ||
    lower.endsWith("@g.us") ||
    lower.endsWith("@broadcast") ||
    lower === "status@broadcast" ||
    lower.endsWith("@newsletter")
  ) {
    throw new ChannelNormalizationError(
      "Los chats grupales, estados y canales de difusión están fuera del alcance de atención individual.",
      { externalChatId: trimmed },
    );
  }
  return trimmed;
}

function extractPhoneFromChatId(chatId: string): string | null {
  const match = /^(\d{7,15})@(?:s\.whatsapp\.net|c\.us)$/i.exec(chatId.trim());
  return match ? `+${match[1]}` : null;
}

function normalizePhonePair(
  rawCandidate: string | null,
  chatId: string,
  fieldLabel: string,
): { raw: string; normalized: string } {
  const chosenRaw = rawCandidate ?? extractPhoneFromChatId(chatId);
  if (!chosenRaw) {
    throw new ChannelNormalizationError(`Falta el teléfono de ${fieldLabel} en el evento del canal.`);
  }
  const trimmedRaw = chosenRaw.slice(0, 64);
  const normalized = normalizeCustomerPhone(trimmedRaw);
  if (normalized.length < 7 || normalized.length > 32) {
    throw new ChannelNormalizationError(`El teléfono de ${fieldLabel} no es válido.`, {
      field: fieldLabel,
    });
  }
  return { raw: trimmedRaw, normalized };
}

function mapAttachmentKind(rawKind: unknown, mimeType: string | null): AttachmentKind {
  const normalizedKind = typeof rawKind === "string" ? rawKind.trim().toLocaleLowerCase("en-US") : "";
  if (
    normalizedKind === "image" ||
    normalizedKind === "photo" ||
    normalizedKind === "imagemessage" ||
    normalizedKind.startsWith("image/")
  ) {
    return "image";
  }
  if (
    normalizedKind === "audio" ||
    normalizedKind === "ptt" ||
    normalizedKind === "voice" ||
    normalizedKind === "audiomessage" ||
    normalizedKind.startsWith("audio/")
  ) {
    return "audio";
  }
  if (
    normalizedKind === "video" ||
    normalizedKind === "videomessage" ||
    normalizedKind.startsWith("video/")
  ) {
    return "video";
  }
  if (
    normalizedKind === "document" ||
    normalizedKind === "file" ||
    normalizedKind === "pdf" ||
    normalizedKind === "documentmessage"
  ) {
    return "document";
  }
  if (normalizedKind === "sticker" || normalizedKind === "stickermessage") {
    return "sticker";
  }
  if (mimeType) {
    const mimeLower = mimeType.toLocaleLowerCase("en-US");
    if (mimeLower.startsWith("image/webp") && normalizedKind.includes("stick")) return "sticker";
    if (mimeLower.startsWith("image/")) return "image";
    if (mimeLower.startsWith("audio/")) return "audio";
    if (mimeLower.startsWith("video/")) return "video";
    if (
      mimeLower === "application/pdf" ||
      mimeLower.startsWith("application/") ||
      mimeLower.startsWith("text/")
    ) {
      return "document";
    }
  }
  return "other";
}

function normalizeAttachments(record: Record<string, unknown>): AttachmentMetadata[] {
  const rawItems: unknown[] = [];
  if (Array.isArray(record.attachments)) {
    rawItems.push(...record.attachments);
  }
  if (isRecord(record.attachment)) {
    rawItems.push(record.attachment);
  }
  if (isRecord(record.media)) {
    rawItems.push(record.media);
  }

  if (rawItems.length === 0) return [];

  const bounded = rawItems.slice(0, MESSAGING_LIMITS.maxAttachmentsPerMessage);
  const result: AttachmentMetadata[] = [];
  for (const item of bounded) {
    if (!isRecord(item)) {
      throw new ChannelNormalizationError("Un adjunto del evento tiene formato inválido.");
    }
    const mimeRaw = firstString(item, ["mimeType", "mimetype", "contentType"]);
    const mimeType = mimeRaw ? mimeRaw.slice(0, 120) : null;
    const kind = mapAttachmentKind(item.kind ?? item.type ?? item.mediaType, mimeType);
    const externalIdRaw = firstString(item, ["externalId", "id", "mediaId"]);
    const fileNameRaw = firstString(item, ["fileName", "filename", "name"]);
    const captionRaw = firstString(item, ["caption"]);
    const rawSize = item.sizeBytes ?? item.size ?? item.fileLength;
    const sizeBytes =
      typeof rawSize === "number" && Number.isInteger(rawSize) && rawSize >= 0
        ? rawSize
        : typeof rawSize === "string" && /^\d+$/.test(rawSize.trim())
          ? Number(rawSize.trim())
          : null;

    // Metadata-only projection: binary data, base64 payloads, buffers, and media URLs are never copied.
    const metadata = attachmentMetadataSchema.parse({
      externalId: externalIdRaw ? externalIdRaw.slice(0, 160) : null,
      kind,
      mimeType,
      fileName: fileNameRaw ? fileNameRaw.slice(0, 240) : null,
      sizeBytes: sizeBytes !== null && Number.isSafeInteger(sizeBytes) ? sizeBytes : null,
      caption: captionRaw ? captionRaw.slice(0, 1000) : null,
      requiresManualAttention: true,
    });
    result.push(metadata);
  }
  return result;
}

function mapReceiptState(record: Record<string, unknown>): DeliveryReceiptState {
  const raw = record.state ?? record.status ?? record.receiptState ?? record.ack;
  if (typeof raw === "number") {
    if (raw === 0) return "failed";
    if (raw === 1 || raw === 2) return "accepted_by_channel";
    if (raw === 3) return "delivered";
    if (raw === 4 || raw === 5) return "read";
  }
  if (typeof raw === "string") {
    const normalized = raw.trim().toLocaleLowerCase("en-US");
    if (
      normalized === "accepted_by_channel" ||
      normalized === "accepted" ||
      normalized === "sent" ||
      normalized === "server_ack" ||
      normalized === "ack" ||
      normalized === "1" ||
      normalized === "2"
    ) {
      return "accepted_by_channel";
    }
    if (normalized === "delivered" || normalized === "delivery_ack" || normalized === "3") {
      return "delivered";
    }
    if (normalized === "read" || normalized === "played" || normalized === "4" || normalized === "5") {
      return "read";
    }
    if (normalized === "failed" || normalized === "error" || normalized === "0") {
      return "failed";
    }
  }
  throw new ChannelNormalizationError("El estado del recibo de entrega no es reconocido.");
}

function mapConnectionState(record: Record<string, unknown>): ChannelState {
  const raw = record.state ?? record.connection ?? record.status;
  if (typeof raw !== "string") {
    throw new ChannelNormalizationError("Falta el estado de conexión en el evento del canal.");
  }
  const normalized = raw.trim().toLocaleLowerCase("en-US");
  if (normalized === "connected" || normalized === "open" || normalized === "ready") {
    return "connected";
  }
  if (
    normalized === "disconnected" ||
    normalized === "close" ||
    normalized === "closed" ||
    normalized === "logged_out" ||
    normalized === "offline"
  ) {
    return "disconnected";
  }
  if (normalized === "linking" || normalized === "connecting" || normalized === "qr") {
    return "linking";
  }
  if (normalized === "degraded" || normalized === "reconnecting" || normalized === "error") {
    return "degraded";
  }
  if (normalized === "plugin_missing" || normalized === "not_installed") {
    return "plugin_missing";
  }
  if (normalized === "not_configured" || normalized === "unconfigured") {
    return "not_configured";
  }
  throw new ChannelNormalizationError("El estado de conexión del canal no es reconocido.");
}

function resolveEventKind(record: Record<string, unknown>): NormalizedChannelEvent["type"] {
  const rawType = firstString(record, ["type", "event", "kind"])?.toLocaleLowerCase("en-US") ?? "";
  if (rawType === "delivery_receipt" || rawType === "receipt" || rawType === "message.receipt" || rawType === "ack") {
    return "delivery_receipt";
  }
  if (
    rawType === "connection_state" ||
    rawType === "connection.update" ||
    rawType === "channel.status" ||
    rawType === "connection"
  ) {
    return "connection_state";
  }
  if (rawType === "outbound_sync" || rawType === "message_sent" || rawType === "message.sent") {
    return "outbound_sync";
  }
  if (
    rawType === "message_received" ||
    rawType === "message.received" ||
    rawType === "message" ||
    rawType === "inbound_message"
  ) {
    return record.fromMe === true ? "outbound_sync" : "message_received";
  }
  throw new ChannelNormalizationError("Tipo de evento de canal desconocido o ausente.");
}

export function normalizeChannelPayload(
  rawPayload: unknown,
  options: NormalizePayloadOptions = {},
): NormalizedChannelEvent {
  if (!isRecord(rawPayload)) {
    throw new ChannelNormalizationError("El payload del canal debe ser un objeto JSON.");
  }

  const envelope = isRecord(rawPayload.payload)
    ? { ...rawPayload.payload, ...rawPayload, payload: undefined }
    : rawPayload;

  const rawChannel = firstString(envelope, ["channel"]);
  if (rawChannel && rawChannel.toLocaleLowerCase("en-US") !== "whatsapp") {
    throw new ChannelNormalizationError("Solo se aceptan eventos del canal whatsapp.", {
      channel: rawChannel,
    });
  }

  const rawAccount = firstString(envelope, ["accountKey", "accountId"]);
  const defaultAccount = validateAccountId(options.defaultAccountKey) ?? "default";
  const accountKey = rawAccount ? validateAccountId(rawAccount) : defaultAccount;
  if (!accountKey) {
    throw new ChannelNormalizationError("El identificador de cuenta del evento no es válido.");
  }

  const now = options.now ?? (() => new Date());
  const occurredAt = normalizeTimestamp(
    envelope.occurredAt ?? envelope.timestamp ?? envelope.messageTimestamp ?? envelope.createdAt ?? envelope.at,
    now,
  );
  const eventKind = resolveEventKind(envelope);

  if (eventKind === "message_received") {
    const externalMessageId = firstString(envelope, ["externalMessageId", "messageId", "id"]);
    if (!externalMessageId || externalMessageId.length > 200) {
      throw new ChannelNormalizationError("El mensaje entrante debe incluir externalMessageId válido.");
    }
    const rawChatId = firstString(envelope, ["externalChatId", "chatId", "remoteJid", "conversationId"]);
    if (!rawChatId) {
      throw new ChannelNormalizationError("El mensaje entrante debe incluir externalChatId.");
    }
    const externalChatId = assertSupportedIndividualChat(rawChatId, envelope);
    const phone = normalizePhonePair(
      firstString(envelope, ["senderPhoneRaw", "from", "sender", "phone"]),
      externalChatId,
      "remitente",
    );
    const senderDisplayName = (firstString(envelope, ["senderDisplayName", "pushName", "senderName", "contactName"]) ?? "").slice(0, 200);
    const rawBody = firstString(envelope, ["bodyText", "body", "text", "message"]) ?? "";
    const bodyText = rawBody.slice(0, MESSAGING_LIMITS.maxMessageText);
    const attachments = normalizeAttachments(envelope);

    if (bodyText.length === 0 && attachments.length === 0) {
      throw new ChannelNormalizationError(
        "El mensaje entrante debe contener texto o al menos un adjunto identificable.",
      );
    }

    return normalizedChannelEventSchema.parse({
      type: "message_received",
      accountKey,
      channel: "whatsapp",
      externalMessageId,
      externalChatId,
      senderPhoneRaw: phone.raw,
      senderPhoneNormalized: phone.normalized,
      senderDisplayName,
      bodyText,
      attachments,
      occurredAt,
    });
  }

  if (eventKind === "outbound_sync") {
    const externalMessageId = firstString(envelope, ["externalMessageId", "messageId", "id"]);
    if (!externalMessageId || externalMessageId.length > 200) {
      throw new ChannelNormalizationError("El evento outbound_sync debe incluir externalMessageId válido.");
    }
    const rawChatId = firstString(envelope, ["externalChatId", "chatId", "remoteJid", "conversationId"]);
    if (!rawChatId) {
      throw new ChannelNormalizationError("El evento outbound_sync debe incluir externalChatId.");
    }
    const externalChatId = assertSupportedIndividualChat(rawChatId, envelope);
    const phone = normalizePhonePair(
      firstString(envelope, ["recipientPhoneRaw", "to", "recipient", "phone"]),
      externalChatId,
      "destinatario",
    );
    const rawBody = firstString(envelope, ["bodyText", "body", "text", "message"]) ?? "";
    const bodyText = rawBody.slice(0, MESSAGING_LIMITS.maxMessageText);
    const attachments = normalizeAttachments(envelope);

    if (bodyText.length === 0 && attachments.length === 0) {
      throw new ChannelNormalizationError(
        "El evento outbound_sync debe contener texto o al menos un adjunto identificable.",
      );
    }

    return normalizedChannelEventSchema.parse({
      type: "outbound_sync",
      accountKey,
      channel: "whatsapp",
      externalMessageId,
      externalChatId,
      recipientPhoneRaw: phone.raw,
      recipientPhoneNormalized: phone.normalized,
      bodyText,
      attachments,
      occurredAt,
    });
  }

  if (eventKind === "delivery_receipt") {
    const externalMessageId = firstString(envelope, ["externalMessageId", "messageId", "id"]);
    if (!externalMessageId || externalMessageId.length > 200) {
      throw new ChannelNormalizationError("El recibo debe incluir externalMessageId válido.");
    }
    const state = mapReceiptState(envelope);
    const errorCode = firstString(envelope, ["errorCode", "code"])?.slice(0, 80) ?? null;
    const errorMessage = firstString(envelope, ["errorMessage", "error", "reason"])?.slice(0, 500) ?? null;

    return normalizedChannelEventSchema.parse({
      type: "delivery_receipt",
      accountKey,
      channel: "whatsapp",
      externalMessageId,
      state,
      occurredAt,
      errorCode,
      errorMessage,
    });
  }

  const state = mapConnectionState(envelope);
  const connectedPhone = firstString(envelope, ["connectedPhone", "phone", "selfPhone"])?.slice(0, 64) ?? null;
  const reason = firstString(envelope, ["reason", "message", "error"])?.slice(0, 400) ?? null;

  return normalizedChannelEventSchema.parse({
    type: "connection_state",
    accountKey,
    channel: "whatsapp",
    state,
    connectedPhone,
    occurredAt,
    reason,
  });
}

export function computeChannelEventDedupKey(event: NormalizedChannelEvent): string {
  switch (event.type) {
    case "message_received":
      return `message_received:${event.accountKey}:${event.externalMessageId}`;
    case "outbound_sync":
      return `outbound_sync:${event.accountKey}:${event.externalMessageId}`;
    case "delivery_receipt":
      return `delivery_receipt:${event.accountKey}:${event.externalMessageId}:${event.state}`;
    case "connection_state":
      return `connection_state:${event.accountKey}:${event.state}:${event.occurredAt}`;
  }
}

export function shouldAdvanceDeliveryReceiptState(
  currentState: DeliveryReceiptState | null,
  incomingState: DeliveryReceiptState,
): boolean {
  if (!currentState) return true;
  if (currentState === incomingState) return false;
  if (currentState === "read") return false;
  if (incomingState === "failed") {
    return currentState === "accepted_by_channel";
  }
  if (currentState === "failed") {
    return true;
  }
  return DELIVERY_RECEIPT_RANK[incomingState] > DELIVERY_RECEIPT_RANK[currentState];
}

function eventOrderPriority(event: NormalizedChannelEvent): number {
  switch (event.type) {
    case "connection_state":
      return 0;
    case "message_received":
      return 1;
    case "outbound_sync":
      return 2;
    case "delivery_receipt":
      return event.state === "failed" ? 6 : 2 + DELIVERY_RECEIPT_RANK[event.state];
  }
}

function eventSortIdentifier(event: NormalizedChannelEvent): string {
  return event.type === "connection_state" ? event.state : event.externalMessageId;
}

export function compareNormalizedChannelEvents(
  left: NormalizedChannelEvent,
  right: NormalizedChannelEvent,
): number {
  const timeDelta = Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
  if (timeDelta !== 0) return timeDelta;
  const priorityDelta = eventOrderPriority(left) - eventOrderPriority(right);
  if (priorityDelta !== 0) return priorityDelta;
  return eventSortIdentifier(left).localeCompare(eventSortIdentifier(right), "en-US");
}

export function normalizeChannelPayloadBatch(
  rawPayloads: readonly unknown[],
  options: NormalizePayloadOptions = {},
): NormalizedEventBatchResult {
  const seen = new Set<string>();
  const events: NormalizedChannelEvent[] = [];
  let duplicateCount = 0;

  for (const raw of rawPayloads) {
    const normalized = normalizeChannelPayload(raw, options);
    const dedupKey = computeChannelEventDedupKey(normalized);
    if (seen.has(dedupKey)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(dedupKey);
    events.push(normalized);
  }

  events.sort(compareNormalizedChannelEvents);
  return { events, duplicateCount };
}
