import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import {
  compiledInstructionBundleSchema,
  CUSTOMER_MESSAGING_CONTRACT_VERSION,
  isoTimestampSchema,
  publishInstructionResultSchema,
  type CompiledInstructionBundle,
  type PublishInstructionResult,
} from "@/shared/customer-messaging/contracts";
import { BUNDLE_FILE_NAMES, computeBundleManifestHash, sha256Hex, type BundleFileName } from "./compiler";

const MANIFEST_FILE_NAME = "manifest.json" as const;
const ALL_PUBLISHED_FILES = [...BUNDLE_FILE_NAMES, MANIFEST_FILE_NAME] as const;
type PublishedFileName = (typeof ALL_PUBLISHED_FILES)[number];

const publishedFileEntrySchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().nonnegative(),
}).strict();

export const publishedManifestSchema = z.object({
  contractVersion: z.literal(CUSTOMER_MESSAGING_CONTRACT_VERSION),
  versionNumber: z.number().int().positive(),
  versionId: z.number().int().positive(),
  manifestHash: z.string().regex(/^[0-9a-f]{64}$/),
  publishedAt: isoTimestampSchema,
  files: z.object({
    "AGENTS.md": publishedFileEntrySchema,
    "SOUL.md": publishedFileEntrySchema,
    "IDENTITY.md": publishedFileEntrySchema,
    "RULES.md": publishedFileEntrySchema,
  }).strict(),
}).strict();
export type PublishedManifest = z.infer<typeof publishedManifestSchema>;

export interface PublisherOptions {
  workspaceDir?: string;
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
}

export interface VerifyPublishedVersionResult {
  versionNumber: number | null;
  manifestHash: string | null;
  error: string | null;
}

function resolveWorkspaceDir(options?: PublisherOptions): { dir: string | null; error: string | null } {
  const raw = options?.workspaceDir !== undefined
    ? options.workspaceDir
    : (process.env.SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR ?? "");
  const trimmed = raw.trim();
  if (!trimmed) {
    return { dir: null, error: "SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR no está configurado." };
  }
  if (trimmed.includes("\0")) {
    return { dir: null, error: "La ruta de SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR contiene caracteres inválidos." };
  }
  if (!isAbsolute(trimmed)) {
    return { dir: null, error: "SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR debe ser una ruta absoluta." };
  }
  return { dir: resolve(trimmed), error: null };
}

async function writeTempFileSynced(filePath: string, content: string): Promise<void> {
  const handle = await open(filePath, "w", 0o640);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function snapshotExistingFiles(workspaceDir: string): Promise<Map<PublishedFileName, string | null>> {
  const snapshot = new Map<PublishedFileName, string | null>();
  for (const fileName of ALL_PUBLISHED_FILES) {
    try {
      const content = await readFile(join(workspaceDir, fileName), "utf8");
      snapshot.set(fileName, content);
    } catch {
      snapshot.set(fileName, null);
    }
  }
  return snapshot;
}

async function restoreSnapshot(
  workspaceDir: string,
  snapshot: Map<PublishedFileName, string | null>,
  txId: string,
): Promise<void> {
  // Restore markdown files first, manifest.json last (using real rename so rollback succeeds).
  for (const fileName of ALL_PUBLISHED_FILES) {
    const targetPath = join(workspaceDir, fileName);
    const previous = snapshot.get(fileName) ?? null;
    if (previous === null) {
      await rm(targetPath, { force: true }).catch(() => undefined);
    } else {
      const rollbackTmp = join(workspaceDir, `.rollback-${txId}-${fileName}`);
      try {
        await writeTempFileSynced(rollbackTmp, previous);
        await rename(rollbackTmp, targetPath);
      } catch {
        await rm(rollbackTmp, { force: true }).catch(() => undefined);
      }
    }
  }
}

export async function verifyPublishedVersion(options?: PublisherOptions): Promise<VerifyPublishedVersionResult> {
  const resolved = resolveWorkspaceDir(options);
  if (!resolved.dir) {
    return { versionNumber: null, manifestHash: null, error: resolved.error };
  }

  const manifestPath = join(resolved.dir, MANIFEST_FILE_NAME);
  let manifestRaw: string;
  try {
    manifestRaw = await readFile(manifestPath, "utf8");
  } catch {
    return {
      versionNumber: null,
      manifestHash: null,
      error: "No existe una versión publicada en el workspace (falta manifest.json).",
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(manifestRaw);
  } catch {
    return {
      versionNumber: null,
      manifestHash: null,
      error: "manifest.json está dañado o no contiene JSON válido.",
    };
  }

  const manifestParsed = publishedManifestSchema.safeParse(parsedJson);
  if (!manifestParsed.success) {
    return {
      versionNumber: null,
      manifestHash: null,
      error: "manifest.json no cumple el esquema esperado de publicación.",
    };
  }
  const manifest = manifestParsed.data;

  const filesRead: Partial<Record<BundleFileName, string>> = {};
  for (const fileName of BUNDLE_FILE_NAMES) {
    const filePath = join(resolved.dir, fileName);
    let content: string;
    try {
      content = await readFile(filePath, "utf8");
    } catch {
      return {
        versionNumber: null,
        manifestHash: null,
        error: `Falta el archivo publicado requerido: ${fileName}.`,
      };
    }
    const expected = manifest.files[fileName];
    const actualSha = sha256Hex(content);
    const actualBytes = Buffer.byteLength(content, "utf8");
    if (actualSha !== expected.sha256 || actualBytes !== expected.bytes) {
      return {
        versionNumber: null,
        manifestHash: null,
        error: `Integridad inválida en ${fileName}: el hash o tamaño en disco no coincide con manifest.json.`,
      };
    }
    filesRead[fileName] = content;
  }

  const recomputedManifestHash = computeBundleManifestHash({
    versionId: manifest.versionId,
    versionNumber: manifest.versionNumber,
    files: {
      "AGENTS.md": filesRead["AGENTS.md"]!,
      "SOUL.md": filesRead["SOUL.md"]!,
      "IDENTITY.md": filesRead["IDENTITY.md"]!,
      "RULES.md": filesRead["RULES.md"]!,
    },
  });

  if (recomputedManifestHash !== manifest.manifestHash) {
    return {
      versionNumber: null,
      manifestHash: null,
      error: "El manifestHash del workspace no coincide con el contenido real de los archivos publicados.",
    };
  }

  return {
    versionNumber: manifest.versionNumber,
    manifestHash: manifest.manifestHash,
    error: null,
  };
}

export async function publishInstructionBundle(
  bundleInput: CompiledInstructionBundle,
  options?: PublisherOptions,
): Promise<PublishInstructionResult> {
  const parsed = compiledInstructionBundleSchema.safeParse(bundleInput);
  if (!parsed.success) {
    return {
      ok: false,
      versionNumber: typeof bundleInput?.versionNumber === "number" && bundleInput.versionNumber >= 1 ? Math.trunc(bundleInput.versionNumber) : 1,
      manifestHash: typeof bundleInput?.manifestHash === "string" && bundleInput.manifestHash.length >= 16 ? bundleInput.manifestHash.slice(0, 128) : "0".repeat(64),
      verified: false,
      publishedAt: null,
      error: "El paquete compilado de instrucciones no cumple el contrato esperado.",
    };
  }
  const bundle = parsed.data;

  const expectedHash = computeBundleManifestHash(bundle);
  if (expectedHash !== bundle.manifestHash) {
    return publishInstructionResultSchema.parse({
      ok: false,
      versionNumber: bundle.versionNumber,
      manifestHash: bundle.manifestHash,
      verified: false,
      publishedAt: null,
      error: "El manifestHash del paquete no coincide con su contenido; publicación rechazada.",
    });
  }

  const resolved = resolveWorkspaceDir(options);
  if (!resolved.dir) {
    return publishInstructionResultSchema.parse({
      ok: false,
      versionNumber: bundle.versionNumber,
      manifestHash: bundle.manifestHash,
      verified: false,
      publishedAt: null,
      error: resolved.error,
    });
  }

  const workspaceDir = resolved.dir;
  const renameOp = options?.renameFn ?? rename;
  const txId = randomUUID().slice(0, 12);
  const publishedAt = new Date().toISOString();
  const tempPaths: string[] = [];
  let previousSnapshot: Map<PublishedFileName, string | null> | null = null;
  let startedCommit = false;

  try {
    await mkdir(workspaceDir, { recursive: true });
    previousSnapshot = await snapshotExistingFiles(workspaceDir);

    const manifest: PublishedManifest = publishedManifestSchema.parse({
      contractVersion: CUSTOMER_MESSAGING_CONTRACT_VERSION,
      versionNumber: bundle.versionNumber,
      versionId: bundle.versionId,
      manifestHash: bundle.manifestHash,
      publishedAt,
      files: {
        "AGENTS.md": {
          sha256: sha256Hex(bundle.files["AGENTS.md"]),
          bytes: Buffer.byteLength(bundle.files["AGENTS.md"], "utf8"),
        },
        "SOUL.md": {
          sha256: sha256Hex(bundle.files["SOUL.md"]),
          bytes: Buffer.byteLength(bundle.files["SOUL.md"], "utf8"),
        },
        "IDENTITY.md": {
          sha256: sha256Hex(bundle.files["IDENTITY.md"]),
          bytes: Buffer.byteLength(bundle.files["IDENTITY.md"], "utf8"),
        },
        "RULES.md": {
          sha256: sha256Hex(bundle.files["RULES.md"]),
          bytes: Buffer.byteLength(bundle.files["RULES.md"], "utf8"),
        },
      },
    });

    const payloads: Record<PublishedFileName, string> = {
      "AGENTS.md": bundle.files["AGENTS.md"],
      "SOUL.md": bundle.files["SOUL.md"],
      "IDENTITY.md": bundle.files["IDENTITY.md"],
      "RULES.md": bundle.files["RULES.md"],
      "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
    };

    // Phase 1: Stage and fsync all temporary files before replacing any live file.
    const stagedPairs: Array<{ tmpPath: string; livePath: string }> = [];
    for (const fileName of ALL_PUBLISHED_FILES) {
      const tmpPath = join(workspaceDir, `.tmp-${txId}-${fileName}`);
      const livePath = join(workspaceDir, fileName);
      tempPaths.push(tmpPath);
      await writeTempFileSynced(tmpPath, payloads[fileName]);
      stagedPairs.push({ tmpPath, livePath });
    }

    // Phase 2: Atomic renames (Markdown files first, manifest.json commit marker last).
    startedCommit = true;
    for (const { tmpPath, livePath } of stagedPairs) {
      await renameOp(tmpPath, livePath);
    }

    // Phase 3: Real read-back verification from the published directory.
    const verification = await verifyPublishedVersion({ workspaceDir });
    if (
      verification.error !== null
      || verification.versionNumber !== bundle.versionNumber
      || verification.manifestHash !== bundle.manifestHash
    ) {
      throw new Error(verification.error ?? "La verificación posterior a la publicación no coincidió.");
    }

    return publishInstructionResultSchema.parse({
      ok: true,
      versionNumber: bundle.versionNumber,
      manifestHash: bundle.manifestHash,
      verified: true,
      publishedAt,
      error: null,
    });
  } catch (error) {
    if (startedCommit && previousSnapshot) {
      await restoreSnapshot(workspaceDir, previousSnapshot, txId);
    }
    for (const tmpPath of tempPaths) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
    }
    const reason = error instanceof Error ? error.message : "Error desconocido al publicar instrucciones.";
    return publishInstructionResultSchema.parse({
      ok: false,
      versionNumber: bundle.versionNumber,
      manifestHash: bundle.manifestHash,
      verified: false,
      publishedAt: null,
      error: `No se pudo publicar la versión v${bundle.versionNumber}; se conservó la versión anterior (${reason.slice(0, 320)}).`.slice(0, 500),
    });
  }
}
