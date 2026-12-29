import { randomBytes } from "node:crypto";
import { getDatabase } from "@/db";
import { validateAccountId } from "./credentials";
import {
  ChannelAuthorizationError,
  ChannelNotFoundError,
  ChannelValidationError,
} from "./errors";

export type PersistedQrSessionStatus =
  | "linking"
  | "connected"
  | "expired"
  | "cancelled"
  | "failed";

export interface QrSessionMetadataRecord {
  readonly linkSessionId: string;
  readonly accountKey: string;
  readonly actorUserId: number;
  readonly status: PersistedQrSessionStatus;
  readonly providerSessionKey: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QrSessionMetadataUpdate {
  readonly status: PersistedQrSessionStatus;
  readonly providerSessionKey?: string | null;
  readonly expiresAt?: string | null;
  readonly updatedAt: string;
}

export interface QrSessionMetadataRepository {
  create(record: QrSessionMetadataRecord): Promise<void>;
  findById(linkSessionId: string): Promise<QrSessionMetadataRecord | null>;
  updateStatus(
    linkSessionId: string,
    update: QrSessionMetadataUpdate,
  ): Promise<QrSessionMetadataRecord | null>;
  cancelActiveByAccount(accountKey: string, updatedAt: string): Promise<string[]>;
}

export interface OwnedQrSessionSnapshot {
  readonly record: QrSessionMetadataRecord;
  readonly qrDataUrl: string | null;
}

interface EphemeralQrEntry {
  readonly accountKey: string;
  readonly actorUserId: number;
  readonly qrDataUrl: string;
  readonly expiresAtMs: number;
}

export const MIN_QR_TTL_MS = 5_000;
export const MAX_QR_TTL_MS = 180_000;
export const DEFAULT_QR_TTL_MS = 60_000;
const MAX_QR_DATA_URL_LENGTH = 65_536;
const SAFE_QR_DATA_URL_REGEX =
  /^data:image\/(?:png|webp|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]{16,65480}$/;
const LINK_SESSION_ID_REGEX = /^[A-Za-z0-9._-]{8,120}$/;

const ephemeralStoreSymbol = Symbol.for("salvacel.customer-whatsapp.ephemeral-qr-store");

function getProcessEphemeralMap(): Map<string, EphemeralQrEntry> {
  const shared = globalThis as typeof globalThis & {
    [ephemeralStoreSymbol]?: Map<string, EphemeralQrEntry>;
  };
  if (!shared[ephemeralStoreSymbol]) {
    shared[ephemeralStoreSymbol] = new Map<string, EphemeralQrEntry>();
  }
  return shared[ephemeralStoreSymbol];
}

export function isSafeQrDataUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_QR_DATA_URL_LENGTH) return false;
  if (!SAFE_QR_DATA_URL_REGEX.test(value)) return false;
  if (value.startsWith("data:image/svg+xml;base64,")) {
    const encoded = value.slice("data:image/svg+xml;base64,".length);
    try {
      const decoded = Buffer.from(encoded, "base64").toString("utf8");
      if (/<script\b|javascript:|on[a-z]+\s*=/i.test(decoded)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export function validateLinkSessionId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!LINK_SESSION_ID_REGEX.test(trimmed) || trimmed.includes("..")) return null;
  return trimmed;
}

function assertPositiveActorUserId(actorUserId: number): number {
  if (!Number.isSafeInteger(actorUserId) || actorUserId < 1) {
    throw new ChannelValidationError("El identificador del operador no es válido.");
  }
  return actorUserId;
}

function assertValidAccountKey(accountKey: string): string {
  const valid = validateAccountId(accountKey);
  if (!valid) {
    throw new ChannelValidationError("El identificador de cuenta WhatsApp no es válido.");
  }
  return valid;
}

function clampExpiryIso(
  requestedExpiresAt: string | null | undefined,
  nowMs: number,
  defaultTtlMs: number,
): { expiresAt: string; expiresAtMs: number } {
  const fallbackMs = nowMs + defaultTtlMs;
  if (!requestedExpiresAt) {
    return { expiresAt: new Date(fallbackMs).toISOString(), expiresAtMs: fallbackMs };
  }
  const parsed = Date.parse(requestedExpiresAt);
  if (!Number.isFinite(parsed)) {
    return { expiresAt: new Date(fallbackMs).toISOString(), expiresAtMs: fallbackMs };
  }
  const minMs = nowMs + MIN_QR_TTL_MS;
  const maxMs = nowMs + MAX_QR_TTL_MS;
  const clamped = Math.min(Math.max(parsed, minMs), maxMs);
  return { expiresAt: new Date(clamped).toISOString(), expiresAtMs: clamped };
}

export class InMemoryQrSessionMetadataRepository implements QrSessionMetadataRepository {
  private readonly records = new Map<string, QrSessionMetadataRecord>();

  async create(record: QrSessionMetadataRecord): Promise<void> {
    this.records.set(record.linkSessionId, { ...record });
  }

  async findById(linkSessionId: string): Promise<QrSessionMetadataRecord | null> {
    const record = this.records.get(linkSessionId);
    return record ? { ...record } : null;
  }

  async updateStatus(
    linkSessionId: string,
    update: QrSessionMetadataUpdate,
  ): Promise<QrSessionMetadataRecord | null> {
    const existing = this.records.get(linkSessionId);
    if (!existing) return null;
    const next: QrSessionMetadataRecord = {
      ...existing,
      status: update.status,
      providerSessionKey:
        update.providerSessionKey !== undefined
          ? update.providerSessionKey
          : existing.providerSessionKey,
      expiresAt: update.expiresAt !== undefined ? update.expiresAt : existing.expiresAt,
      updatedAt: update.updatedAt,
    };
    this.records.set(linkSessionId, next);
    return { ...next };
  }

  async cancelActiveByAccount(accountKey: string, updatedAt: string): Promise<string[]> {
    const cancelled: string[] = [];
    for (const [id, record] of this.records.entries()) {
      if (record.accountKey === accountKey && record.status === "linking") {
        this.records.set(id, {
          ...record,
          status: "cancelled",
          updatedAt,
        });
        cancelled.push(id);
      }
    }
    return cancelled;
  }
}

export type QrSessionDatabaseLike = Pick<ReturnType<typeof getDatabase>, "prepare">;

export class PostgresQrSessionMetadataRepository implements QrSessionMetadataRepository {
  private readonly dbOverride: QrSessionDatabaseLike | null;

  constructor(db?: QrSessionDatabaseLike) {
    this.dbOverride = db ?? null;
  }

  private db(): QrSessionDatabaseLike {
    return this.dbOverride ?? getDatabase();
  }

  private async resolveAccountNumericId(accountKey: string, nowIso: string): Promise<number> {
    const db = this.db();
    const existing = (await db
      .prepare(`SELECT id FROM customer_messaging_accounts WHERE account_key = ?`)
      .bind(accountKey)
      .first()) as { id?: unknown } | null;
    if (existing && Number.isSafeInteger(Number(existing.id))) {
      return Number(existing.id);
    }

    await db
      .prepare(
        `INSERT INTO customer_messaging_accounts (account_key, channel, display_name, status, created_at, updated_at)
         VALUES (?, 'whatsapp', ?, 'disconnected', ?, ?)
         ON CONFLICT (account_key) DO NOTHING`,
      )
      .bind(accountKey, `WhatsApp ${accountKey}`, nowIso, nowIso)
      .run();

    const row = (await db
      .prepare(`SELECT id FROM customer_messaging_accounts WHERE account_key = ?`)
      .bind(accountKey)
      .first()) as { id?: unknown } | null;
    if (!row || !Number.isSafeInteger(Number(row.id))) {
      throw new Error(`No se pudo resolver customer_messaging_accounts para '${accountKey}'.`);
    }
    return Number(row.id);
  }

  async create(record: QrSessionMetadataRecord): Promise<void> {
    const db = this.db();
    const numericAccountId = await this.resolveAccountNumericId(record.accountKey, record.createdAt);
    // Explicitly persists ONLY minimal metadata. qrDataUrl is never accepted or stored.
    await db
      .prepare(
        `INSERT INTO customer_messaging_channel_sessions
          (link_session_id, account_id, actor_user_id, status, provider_session_key, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.linkSessionId,
        numericAccountId,
        record.actorUserId,
        record.status,
        record.providerSessionKey,
        record.expiresAt,
        record.createdAt,
        record.updatedAt,
      )
      .run();
  }

  async findById(linkSessionId: string): Promise<QrSessionMetadataRecord | null> {
    const db = this.db();
    const row = (await db
      .prepare(
        `SELECT s.link_session_id, a.account_key, s.actor_user_id, s.status,
                s.provider_session_key, s.expires_at, s.created_at, s.updated_at
         FROM customer_messaging_channel_sessions s
         JOIN customer_messaging_accounts a ON a.id = s.account_id
         WHERE s.link_session_id = ?`,
      )
      .bind(linkSessionId)
      .first()) as Record<string, unknown> | null;
    if (!row) return null;
    return mapDbRow(row);
  }

  async updateStatus(
    linkSessionId: string,
    update: QrSessionMetadataUpdate,
  ): Promise<QrSessionMetadataRecord | null> {
    const db = this.db();
    const existing = await this.findById(linkSessionId);
    if (!existing) return null;
    const nextProviderKey =
      update.providerSessionKey !== undefined
        ? update.providerSessionKey
        : existing.providerSessionKey;
    const nextExpiresAt =
      update.expiresAt !== undefined ? update.expiresAt : existing.expiresAt;

    await db
      .prepare(
        `UPDATE customer_messaging_channel_sessions
         SET status = ?, provider_session_key = ?, expires_at = ?, updated_at = ?
         WHERE link_session_id = ?`,
      )
      .bind(update.status, nextProviderKey, nextExpiresAt, update.updatedAt, linkSessionId)
      .run();

    return {
      ...existing,
      status: update.status,
      providerSessionKey: nextProviderKey,
      expiresAt: nextExpiresAt,
      updatedAt: update.updatedAt,
    };
  }

  async cancelActiveByAccount(accountKey: string, updatedAt: string): Promise<string[]> {
    const db = this.db();
    const result = await db
      .prepare(
        `UPDATE customer_messaging_channel_sessions s
         SET status = 'cancelled', updated_at = ?
         FROM customer_messaging_accounts a
         WHERE s.account_id = a.id
           AND a.account_key = ?
           AND s.status = 'linking'
         RETURNING s.link_session_id`,
      )
      .bind(updatedAt, accountKey)
      .all();
    return result.results.map((row) => String(row.link_session_id));
  }
}

function mapDbRow(row: Record<string, unknown>): QrSessionMetadataRecord {
  const statusRaw = String(row.status);
  const status: PersistedQrSessionStatus =
    statusRaw === "linking" ||
    statusRaw === "connected" ||
    statusRaw === "expired" ||
    statusRaw === "cancelled" ||
    statusRaw === "failed"
      ? statusRaw
      : "failed";
  return {
    linkSessionId: String(row.link_session_id),
    accountKey: String(row.account_key),
    actorUserId: Number(row.actor_user_id),
    status,
    providerSessionKey:
      row.provider_session_key == null ? null : String(row.provider_session_key),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export interface QrSessionStoreOptions {
  repository?: QrSessionMetadataRepository;
  now?: () => Date;
  defaultTtlMs?: number;
  useProcessMemoryStore?: boolean;
}

export class QrSessionStore {
  private readonly repository: QrSessionMetadataRepository;
  private readonly now: () => Date;
  private readonly defaultTtlMs: number;
  private readonly ephemeralQrMap: Map<string, EphemeralQrEntry>;

  constructor(options: QrSessionStoreOptions = {}) {
    const ttl = options.defaultTtlMs ?? DEFAULT_QR_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < MIN_QR_TTL_MS || ttl > MAX_QR_TTL_MS) {
      throw new ChannelValidationError(
        `El TTL de sesión QR debe estar entre ${MIN_QR_TTL_MS} y ${MAX_QR_TTL_MS} ms.`,
      );
    }
    this.repository = options.repository ?? new PostgresQrSessionMetadataRepository();
    this.now = options.now ?? (() => new Date());
    this.defaultTtlMs = ttl;
    this.ephemeralQrMap = options.useProcessMemoryStore
      ? getProcessEphemeralMap()
      : new Map<string, EphemeralQrEntry>();
  }

  purgeExpired(): number {
    const nowMs = this.now().getTime();
    let purged = 0;
    for (const [id, entry] of this.ephemeralQrMap.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.ephemeralQrMap.delete(id);
        purged += 1;
      }
    }
    return purged;
  }

  activeEphemeralQrCount(): number {
    this.purgeExpired();
    return this.ephemeralQrMap.size;
  }

  async createSession(input: {
    accountKey: string;
    actorUserId: number;
    providerSessionKey: string | null;
    qrDataUrl: string | null;
    expiresAt?: string | null;
    status?: PersistedQrSessionStatus;
  }): Promise<OwnedQrSessionSnapshot> {
    this.purgeExpired();
    const accountKey = assertValidAccountKey(input.accountKey);
    const actorUserId = assertPositiveActorUserId(input.actorUserId);
    const status = input.status ?? "linking";
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const nowMs = nowDate.getTime();

    let validatedQr: string | null = null;
    if (input.qrDataUrl !== null) {
      if (!isSafeQrDataUrl(input.qrDataUrl)) {
        throw new ChannelValidationError(
          "La imagen QR recibida del proveedor no tiene un formato seguro permitido.",
        );
      }
      validatedQr = input.qrDataUrl;
    }

    const linkSessionId = `qr_${randomBytes(24).toString("base64url")}`;
    const expiry =
      status === "linking"
        ? clampExpiryIso(input.expiresAt, nowMs, this.defaultTtlMs)
        : { expiresAt: null, expiresAtMs: 0 };

    const record: QrSessionMetadataRecord = {
      linkSessionId,
      accountKey,
      actorUserId,
      status,
      providerSessionKey: input.providerSessionKey
        ? input.providerSessionKey.slice(0, 200)
        : null,
      expiresAt: expiry.expiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.repository.create(record);

    if (status === "linking" && validatedQr !== null) {
      this.ephemeralQrMap.set(linkSessionId, {
        accountKey,
        actorUserId,
        qrDataUrl: validatedQr,
        expiresAtMs: expiry.expiresAtMs,
      });
    } else {
      this.ephemeralQrMap.delete(linkSessionId);
    }

    return {
      record,
      qrDataUrl: status === "linking" ? validatedQr : null,
    };
  }

  async getOwnedSession(input: {
    linkSessionId: string;
    accountKey: string;
    actorUserId: number;
  }): Promise<OwnedQrSessionSnapshot> {
    this.purgeExpired();
    const linkSessionId = validateLinkSessionId(input.linkSessionId);
    if (!linkSessionId) {
      throw new ChannelNotFoundError();
    }
    const accountKey = assertValidAccountKey(input.accountKey);
    const actorUserId = assertPositiveActorUserId(input.actorUserId);

    const record = await this.repository.findById(linkSessionId);
    if (!record) {
      this.ephemeralQrMap.delete(linkSessionId);
      throw new ChannelNotFoundError();
    }
    if (record.accountKey !== accountKey || record.actorUserId !== actorUserId) {
      throw new ChannelAuthorizationError();
    }

    const nowMs = this.now().getTime();
    if (record.status === "linking" && record.expiresAt) {
      const expiresMs = Date.parse(record.expiresAt);
      if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
        this.ephemeralQrMap.delete(linkSessionId);
        const updated =
          (await this.repository.updateStatus(linkSessionId, {
            status: "expired",
            updatedAt: new Date(nowMs).toISOString(),
          })) ?? { ...record, status: "expired" as const };
        return { record: updated, qrDataUrl: null };
      }
    }

    if (record.status !== "linking") {
      this.ephemeralQrMap.delete(linkSessionId);
      return { record, qrDataUrl: null };
    }

    const entry = this.ephemeralQrMap.get(linkSessionId);
    const qrDataUrl =
      entry &&
      entry.accountKey === accountKey &&
      entry.actorUserId === actorUserId &&
      nowMs < entry.expiresAtMs
        ? entry.qrDataUrl
        : null;

    return { record, qrDataUrl };
  }

  async rotateQr(input: {
    linkSessionId: string;
    accountKey: string;
    actorUserId: number;
    qrDataUrl: string;
    providerSessionKey?: string | null;
    expiresAt?: string | null;
  }): Promise<OwnedQrSessionSnapshot> {
    const owned = await this.getOwnedSession({
      linkSessionId: input.linkSessionId,
      accountKey: input.accountKey,
      actorUserId: input.actorUserId,
    });
    if (owned.record.status !== "linking") {
      throw new ChannelValidationError(
        "No se puede rotar el QR de una sesión que ya no está en vinculación.",
      );
    }
    if (!isSafeQrDataUrl(input.qrDataUrl)) {
      throw new ChannelValidationError(
        "La imagen QR rotada no tiene un formato seguro permitido.",
      );
    }
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const expiry = clampExpiryIso(input.expiresAt, nowMs, this.defaultTtlMs);
    const updated = await this.repository.updateStatus(owned.record.linkSessionId, {
      status: "linking",
      providerSessionKey: input.providerSessionKey,
      expiresAt: expiry.expiresAt,
      updatedAt: nowDate.toISOString(),
    });
    if (!updated) {
      this.ephemeralQrMap.delete(owned.record.linkSessionId);
      throw new ChannelNotFoundError();
    }
    this.ephemeralQrMap.set(updated.linkSessionId, {
      accountKey: updated.accountKey,
      actorUserId: updated.actorUserId,
      qrDataUrl: input.qrDataUrl,
      expiresAtMs: expiry.expiresAtMs,
    });
    return { record: updated, qrDataUrl: input.qrDataUrl };
  }

  async transitionOwnedSession(input: {
    linkSessionId: string;
    accountKey: string;
    actorUserId: number;
    status: Exclude<PersistedQrSessionStatus, "linking">;
  }): Promise<OwnedQrSessionSnapshot> {
    const owned = await this.getOwnedSession({
      linkSessionId: input.linkSessionId,
      accountKey: input.accountKey,
      actorUserId: input.actorUserId,
    });
    this.ephemeralQrMap.delete(owned.record.linkSessionId);
    const updated =
      (await this.repository.updateStatus(owned.record.linkSessionId, {
        status: input.status,
        updatedAt: this.now().toISOString(),
      })) ?? { ...owned.record, status: input.status };
    return { record: updated, qrDataUrl: null };
  }

  async cancelActiveSessionsForAccount(accountKey: string): Promise<string[]> {
    this.purgeExpired();
    const validAccount = assertValidAccountKey(accountKey);
    const cancelledIds = await this.repository.cancelActiveByAccount(
      validAccount,
      this.now().toISOString(),
    );
    for (const id of cancelledIds) {
      this.ephemeralQrMap.delete(id);
    }
    // Also clear any lingering ephemeral entries matching this account.
    for (const [id, entry] of this.ephemeralQrMap.entries()) {
      if (entry.accountKey === validAccount) {
        this.ephemeralQrMap.delete(id);
      }
    }
    return cancelledIds;
  }
}

let defaultStoreSingleton: QrSessionStore | null = null;

export function getDefaultQrSessionStore(): QrSessionStore {
  if (!defaultStoreSingleton) {
    defaultStoreSingleton = new QrSessionStore({
      repository: new PostgresQrSessionMetadataRepository(),
      useProcessMemoryStore: true,
    });
  }
  return defaultStoreSingleton;
}
