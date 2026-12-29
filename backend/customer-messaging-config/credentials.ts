import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  CREDENTIAL_REFERENCES,
  credentialDiagnosticSchema,
  type CredentialDiagnostic,
  type CredentialReference,
} from "@/shared/customer-messaging/contracts";

const MIN_SECRET_LENGTH = 32;
const MAX_SECRET_FILE_BYTES = 4_096;
const IDENTIFIER_PATTERN = /^[a-zA-Z0-9._-]{2,80}$/;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

function isPrivateOrInternalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (isLoopbackHost(lower)) return true;
  if (lower === "salvacel-openclaw-gateway" || lower.endsWith(".openclaw-gateway") || lower.endsWith(".salvacel-agent-link")) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) return false;
    const [a, b] = octets;
    if (a === 10 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

function defaultCheckSecretFile(filePath: string): boolean {
  if (!filePath || filePath.includes("\0")) return false;
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size === 0 || stats.size > MAX_SECRET_FILE_BYTES) return false;
    const raw = readFileSync(filePath, "utf8").trim();
    if (raw.length < MIN_SECRET_LENGTH) return false;
    if (/[\s\u0000-\u001F\u007F]/.test(raw)) return false;
    return true;
  } catch {
    return false;
  }
}

function isValidUrlValue(rawValue: string, envVar: string): boolean {
  if (!rawValue || rawValue.includes("\0")) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawValue);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (envVar === "LOCAL_LLM_URL") {
    return isLoopbackHost(parsed.hostname);
  }
  return isPrivateOrInternalHost(parsed.hostname);
}

function isCredentialConfigured(
  ref: CredentialReference,
  env: NodeJS.ProcessEnv,
  checkSecretFile: (filePath: string) => boolean,
): boolean {
  const raw = env[ref.envVar];
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0")) return false;

  switch (ref.kind) {
    case "secret_file":
      return checkSecretFile(trimmed);
    case "url":
      return isValidUrlValue(trimmed, ref.envVar);
    case "config_path":
      return isAbsolute(trimmed);
    case "identifier":
      return IDENTIFIER_PATTERN.test(trimmed);
    default:
      return false;
  }
}

/**
 * Devuelve diagnósticos estrictamente booleanos (configured: boolean) a partir de CREDENTIAL_REFERENCES.
 * Jamás lee ni serializa valores de secretos, rutas locales ni URLs privadas.
 */
export function collectCredentialDiagnostics(options?: {
  env?: NodeJS.ProcessEnv;
  checkSecretFile?: (filePath: string) => boolean;
}): CredentialDiagnostic[] {
  const env = options?.env ?? process.env;
  const checkSecretFile = options?.checkSecretFile ?? defaultCheckSecretFile;

  return CREDENTIAL_REFERENCES.map((ref) =>
    credentialDiagnosticSchema.parse({
      envVar: ref.envVar,
      configured: isCredentialConfigured(ref, env, checkSecretFile),
      scope: ref.scope,
      purpose: ref.purpose.slice(0, 300),
      requiredForRealOperation: ref.requiredForRealOperation,
    }),
  );
}
