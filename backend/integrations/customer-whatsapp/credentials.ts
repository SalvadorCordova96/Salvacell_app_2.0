import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import {
  CREDENTIAL_REFERENCES,
  credentialDiagnosticSchema,
  type CredentialDiagnostic,
} from "@/shared/customer-messaging/contracts";

export const MIN_CHANNEL_SECRET_LENGTH = 32;
export const MAX_CHANNEL_SECRET_LENGTH = 512;
const MAX_SECRET_FILE_BYTES = 4096;
const ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9._-]{1,80}$/;

export const CHANNEL_CREDENTIAL_ENV_VARS = {
  ingressTokenFile: "SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE",
  sendTokenFile: "SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE",
  gatewayAdminTokenFile: "OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE",
  adminRpcUrl: "OPENCLAW_ADMIN_RPC_URL",
  customerSendUrl: "OPENCLAW_CUSTOMER_SEND_URL",
  whatsappAccountId: "SALVACEL_CUSTOMER_WHATSAPP_ACCOUNT_ID",
} as const;

export type ChannelAdminCredentialsResult =
  | { ok: true; adminRpcUrl: string; adminToken: string }
  | { ok: false; missingCredentials: string[] };

export type ChannelSendCredentialsResult =
  | { ok: true; sendUrl: string; sendToken: string }
  | { ok: false; missingCredentials: string[] };

export type ChannelIngressVerificationResult =
  | { status: "ok" }
  | { status: "not_configured" }
  | { status: "unauthorized" };

function lookupReferencePurpose(envVar: string, fallback: string): string {
  const ref = CREDENTIAL_REFERENCES.find((item) => item.envVar === envVar);
  return ref ? ref.purpose : fallback;
}

export function readSecretFromFileEnv(
  envVar: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const rawPath = env[envVar];
  if (typeof rawPath !== "string") return null;
  const filePath = rawPath.trim();
  if (!filePath || filePath.includes("\0")) return null;
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size === 0 || stats.size > MAX_SECRET_FILE_BYTES) {
      return null;
    }
    const secret = readFileSync(filePath, "utf8").trim();
    if (
      secret.length < MIN_CHANNEL_SECRET_LENGTH ||
      secret.length > MAX_CHANNEL_SECRET_LENGTH ||
      /[\s\x00-\x1f\x7f]/.test(secret)
    ) {
      return null;
    }
    return secret;
  } catch {
    return null;
  }
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLocaleLowerCase("en-US").replace(/^\[|\]$/g, "");
  if (!normalized) return false;
  if (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "localhost" ||
    normalized === "salvacel-openclaw-gateway" ||
    normalized === "openclaw-gateway" ||
    normalized.endsWith(".openclaw-gateway") ||
    normalized.endsWith(".salvacel-agent-link")
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  if (!ipv4Match) return false;
  const octets = ipv4Match.slice(1).map(Number);
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function validatePrivateServiceUrl(rawUrl: string | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    if (!isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function validateAccountId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  if (!ACCOUNT_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function resolveDefaultWhatsappAccountId(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = validateAccountId(env[CHANNEL_CREDENTIAL_ENV_VARS.whatsappAccountId]);
  return configured ?? "default";
}

export function extractBearerToken(authorizationHeader: string | null): string | null {
  if (typeof authorizationHeader !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const token = match[1];
  if (!token || token.length > MAX_CHANNEL_SECRET_LENGTH) return null;
  return token;
}

export function timingSafeSecretEqual(expected: string, supplied: string): boolean {
  if (
    expected.length < MIN_CHANNEL_SECRET_LENGTH ||
    supplied.length === 0 ||
    supplied.length > MAX_CHANNEL_SECRET_LENGTH
  ) {
    return false;
  }
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const suppliedDigest = createHash("sha256").update(supplied, "utf8").digest();
  const digestEqual = timingSafeEqual(expectedDigest, suppliedDigest);

  const expectedBuf = Buffer.from(expected, "utf8");
  const suppliedBuf = Buffer.from(supplied, "utf8");
  const lengthEqual = expectedBuf.length === suppliedBuf.length;
  const rawEqual = lengthEqual ? timingSafeEqual(expectedBuf, suppliedBuf) : false;

  return digestEqual && rawEqual;
}

export function verifyBearerToken(
  authorizationHeader: string | null,
  expectedSecret: string | null,
): boolean {
  if (!expectedSecret) return false;
  const supplied = extractBearerToken(authorizationHeader);
  if (!supplied) return false;
  return timingSafeSecretEqual(expectedSecret, supplied);
}

export function verifyChannelIngressRequest(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
): ChannelIngressVerificationResult {
  const expected = readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.ingressTokenFile, env);
  if (!expected) {
    return { status: "not_configured" };
  }
  const matches = verifyBearerToken(request.headers.get("authorization"), expected);
  return matches ? { status: "ok" } : { status: "unauthorized" };
}

export function readChannelAdminCredentials(
  env: NodeJS.ProcessEnv = process.env,
): ChannelAdminCredentialsResult {
  const adminRpcUrl = validatePrivateServiceUrl(env[CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl]);
  const adminToken = readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile, env);
  const missingCredentials: string[] = [];
  if (!adminRpcUrl) missingCredentials.push(CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl);
  if (!adminToken) missingCredentials.push(CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile);
  if (missingCredentials.length > 0 || !adminRpcUrl || !adminToken) {
    return { ok: false, missingCredentials };
  }
  return { ok: true, adminRpcUrl, adminToken };
}

export function readChannelSendCredentials(
  env: NodeJS.ProcessEnv = process.env,
): ChannelSendCredentialsResult {
  const sendUrl = validatePrivateServiceUrl(env[CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl]);
  const sendToken = readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile, env);
  const missingCredentials: string[] = [];
  if (!sendUrl) missingCredentials.push(CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl);
  if (!sendToken) missingCredentials.push(CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile);
  if (missingCredentials.length > 0 || !sendUrl || !sendToken) {
    return { ok: false, missingCredentials };
  }
  return { ok: true, sendUrl, sendToken };
}

export function getMissingChannelCredentials(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const missing: string[] = [];
  if (!validatePrivateServiceUrl(env[CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl])) {
    missing.push(CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl);
  }
  if (!readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile, env)) {
    missing.push(CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile);
  }
  if (!validatePrivateServiceUrl(env[CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl])) {
    missing.push(CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl);
  }
  if (!readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile, env)) {
    missing.push(CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile);
  }
  if (!readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.ingressTokenFile, env)) {
    missing.push(CHANNEL_CREDENTIAL_ENV_VARS.ingressTokenFile);
  }
  return missing;
}

export function getChannelCredentialDiagnostics(
  env: NodeJS.ProcessEnv = process.env,
): CredentialDiagnostic[] {
  const items: CredentialDiagnostic[] = [
    {
      envVar: CHANNEL_CREDENTIAL_ENV_VARS.ingressTokenFile,
      configured: readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.ingressTokenFile, env) !== null,
      scope: "salvacel_server",
      purpose: lookupReferencePurpose(
        CHANNEL_CREDENTIAL_ENV_VARS.ingressTokenFile,
        "Autentica eventos entrantes del canal hacia Salvacel.",
      ),
      requiredForRealOperation: true,
    },
    {
      envVar: CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile,
      configured: readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile, env) !== null,
      scope: "salvacel_server",
      purpose: lookupReferencePurpose(
        CHANNEL_CREDENTIAL_ENV_VARS.sendTokenFile,
        "Autentica intenciones aprobadas enviadas al puente acotado de envío.",
      ),
      requiredForRealOperation: true,
    },
    {
      envVar: CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile,
      configured: readSecretFromFileEnv(CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile, env) !== null,
      scope: "salvacel_server",
      purpose: lookupReferencePurpose(
        CHANNEL_CREDENTIAL_ENV_VARS.gatewayAdminTokenFile,
        "Autentica llamadas server-side hacia admin-http-rpc de OpenClaw.",
      ),
      requiredForRealOperation: true,
    },
    {
      envVar: CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl,
      configured: validatePrivateServiceUrl(env[CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl]) !== null,
      scope: "salvacel_server",
      purpose: lookupReferencePurpose(
        CHANNEL_CREDENTIAL_ENV_VARS.adminRpcUrl,
        "Endpoint privado HTTP de admin-http-rpc en OpenClaw Gateway.",
      ),
      requiredForRealOperation: true,
    },
    {
      envVar: CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl,
      configured: validatePrivateServiceUrl(env[CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl]) !== null,
      scope: "salvacel_server",
      purpose: lookupReferencePurpose(
        CHANNEL_CREDENTIAL_ENV_VARS.customerSendUrl,
        "Endpoint privado del puente acotado de envío aprobado en OpenClaw.",
      ),
      requiredForRealOperation: true,
    },
    {
      envVar: CHANNEL_CREDENTIAL_ENV_VARS.whatsappAccountId,
      configured: validateAccountId(env[CHANNEL_CREDENTIAL_ENV_VARS.whatsappAccountId]) !== null,
      scope: "salvacel_server",
      purpose: "Identificador de cuenta WhatsApp en OpenClaw (si no se define, usa 'default').",
      requiredForRealOperation: false,
    },
  ];
  return items.map((item) => credentialDiagnosticSchema.parse(item));
}
