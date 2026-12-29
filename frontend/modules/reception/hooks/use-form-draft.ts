"use client";

import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { Modal } from '@/lib/ui';

export type FormDraftKind = "order" | "reception";
export type WorkshopDraft<T> = {
  id: string;
  kind: FormDraftKind;
  payload: T;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
type DraftApiRow = Omit<WorkshopDraft<unknown>, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };
type DraftSaveSnapshot = { id: string; kind: FormDraftKind; serializedPayload: string; hasContent: boolean };

export function useFormDraft<T>({ kind, payload, enabled, hasContent, restore }: {
  kind: FormDraftKind;
  payload: T;
  enabled: boolean;
  hasContent: boolean;
  restore: (payload: T) => void;
}) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const activeDraftId = useRef(id);
  const draftRevisions = useRef(new Map<string, number>());
  const completedDraftIds = useRef(new Set<string>());
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const queuedPayloads = useRef(new Map<string, string>());
  const savedPayloads = useRef(new Map<string, string>());
  const [drafts, setDrafts] = useState<WorkshopDraft<T>[]>([]);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState("");
  const serializedPayload = JSON.stringify(payload);
  const latestSnapshot = useRef<DraftSaveSnapshot>({ id, kind, serializedPayload, hasContent });
  latestSnapshot.current = { id, kind, serializedPayload, hasContent };

  const enqueueSave = useCallback((snapshot: DraftSaveSnapshot) => {
    if (!snapshot.hasContent || completedDraftIds.current.has(snapshot.id)) return;
    if (savedPayloads.current.get(snapshot.id) === snapshot.serializedPayload) return;
    if (queuedPayloads.current.get(snapshot.id) === snapshot.serializedPayload) return;
    queuedPayloads.current.set(snapshot.id, snapshot.serializedPayload);
    const operation = saveQueue.current.catch(() => undefined).then(async () => {
      if (completedDraftIds.current.has(snapshot.id)) return;
      if (savedPayloads.current.get(snapshot.id) === snapshot.serializedPayload) return;
      if (activeDraftId.current === snapshot.id) {
        setStatus("saving");
        setError("");
      }
      const response = await fetch("/api/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: snapshot.id,
          kind: snapshot.kind,
          payload: JSON.parse(snapshot.serializedPayload),
          revision: draftRevisions.current.get(snapshot.id),
        }),
      });
      const result = await response.json() as { error?: string; revision?: number; updatedAt?: string };
      if (!response.ok) throw new Error(result.error || "No se pudo guardar el borrador.");
      const revision = result.revision || draftRevisions.current.get(snapshot.id) || 1;
      draftRevisions.current.set(snapshot.id, revision);
      savedPayloads.current.set(snapshot.id, snapshot.serializedPayload);
      if (activeDraftId.current === snapshot.id) setStatus("saved");
      const savedAt = result.updatedAt || new Date().toISOString();
      setDrafts((current) => {
        const existing = current.find((draft) => draft.id === snapshot.id);
        const savedDraft: WorkshopDraft<T> = {
          id: snapshot.id,
          kind: snapshot.kind,
          payload: JSON.parse(snapshot.serializedPayload) as T,
          revision: revision || existing?.revision || 1,
          createdAt: existing?.createdAt || savedAt,
          updatedAt: savedAt,
        };
        return [savedDraft, ...current.filter((draft) => draft.id !== snapshot.id)].slice(0, 20);
      });
    }).catch((cause) => {
      if (activeDraftId.current === snapshot.id) {
        setStatus("error");
        setError(cause instanceof Error ? cause.message : "No se pudo guardar el borrador.");
      }
    }).finally(() => {
      if (queuedPayloads.current.get(snapshot.id) === snapshot.serializedPayload) {
        queuedPayloads.current.delete(snapshot.id);
      }
    });
    saveQueue.current = operation;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetch("/api/drafts", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("No se pudieron consultar los borradores.");
        const result = await response.json() as { drafts?: DraftApiRow[] };
        setDrafts((result.drafts ?? []).filter((draft): draft is WorkshopDraft<T> => draft.kind === kind));
      })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudieron consultar los borradores."); })
      .finally(() => { if (!controller.signal.aborted) setReady(true); });
    return () => controller.abort();
  }, [enabled, kind]);

  useEffect(() => {
    if (!enabled || !ready || !hasContent || completedDraftIds.current.has(id)) return;
    const timer = window.setTimeout(() => {
      enqueueSave({ id, kind, serializedPayload, hasContent });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [enabled, enqueueSave, hasContent, id, kind, ready, serializedPayload]);

  useEffect(() => {
    if (!enabled) return;
    return () => enqueueSave(latestSnapshot.current);
  }, [enabled, enqueueSave]);

  const restoreDraft = useCallback((draft: WorkshopDraft<T>) => {
    completedDraftIds.current.delete(draft.id);
    activeDraftId.current = draft.id;
    draftRevisions.current.set(draft.id, draft.revision);
    savedPayloads.current.set(draft.id, JSON.stringify(draft.payload));
    setId(draft.id);
    setStatus("saved");
    restore(draft.payload);
  }, [restore]);

  const discard = useCallback(async (draftId = id) => {
    completedDraftIds.current.add(draftId);
    await saveQueue.current;
    try {
      const response = await fetch("/api/drafts", {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: draftId }),
      });
      if (!response.ok && response.status !== 404) {
        const result = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(result.error || "No se pudo descartar el borrador.");
      }
    } catch (cause) {
      completedDraftIds.current.delete(draftId);
      throw cause;
    }
    draftRevisions.current.delete(draftId);
    savedPayloads.current.delete(draftId);
    setDrafts((current) => current.filter((draft) => draft.id !== draftId));
    if (activeDraftId.current === draftId) setStatus("idle");
  }, [id]);

  return { drafts, status, error, restoreDraft, discard, ready };
}

export function DraftRecovery<T>({ drafts, onRestore, onDiscard, compact }: {
  drafts: WorkshopDraft<T>[];
  onRestore: (draft: WorkshopDraft<T>) => void;
  onDiscard: (draft: WorkshopDraft<T>) => void;
  compact?: boolean;
}) {
  if (!drafts.length) return null;
  return createElement(DraftRecoveryList<T>, { drafts, onRestore, onDiscard, compact });
}

function DraftRecoveryList<T>({ drafts, onRestore, onDiscard, compact }: {
  drafts: WorkshopDraft<T>[];
  onRestore: (draft: WorkshopDraft<T>) => void;
  onDiscard: (draft: WorkshopDraft<T>) => void;
  compact?: boolean;
}) {
  const [discarding, setDiscarding] = useState<WorkshopDraft<T> | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const draftItems = drafts.map((draft) => createElement("li", { key: draft.id },
    createElement("span", null,
      createElement("strong", null, draftLabel(draft)),
      createElement("small", null, `Guardado ${new Date(draft.updatedAt).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" })}`)),
    createElement("span", { className: "row-actions" },
      createElement("button", { type: "button", className: "sc-button secondary small", onClick: () => { setMenuOpen(false); onRestore(draft); } }, "Recuperar"),
      createElement("button", { type: "button", className: "link-button", onClick: () => { setMenuOpen(false); setDiscarding(draft); } }, "Descartar"))));
  const list = compact
    ? createElement("div", { className: "guided-draft-menu-wrap" },
        createElement("button", {
          type: "button",
          className: "guided-draft-trigger",
          "aria-expanded": menuOpen,
          onClick: () => setMenuOpen((open) => !open),
        }, `Borradores (${drafts.length})`),
        menuOpen ? createElement("div", { className: "guided-draft-popover", role: "region", "aria-label": "Borradores guardados" },
          createElement("ul", null, ...draftItems)) : null)
    : createElement("details", { className: "form-draft-recovery" },
        createElement("summary", null, `Recuperar borrador guardado (${drafts.length})`),
        createElement("ul", null, ...draftItems));
  const dialogContent = discarding ? createElement("div", null,
    createElement("div", { className: "form-body" },
      createElement("p", null, "Se eliminará solo el borrador guardado. Esto no crea ni modifica una orden registrada.")),
    createElement("div", { className: "dialog-actions" },
      createElement("button", { type: "button", className: "sc-button secondary", onClick: () => setDiscarding(null) }, "Conservar borrador"),
      createElement("button", { type: "button", className: "sc-button danger", onClick: () => { onDiscard(discarding); setDiscarding(null); } }, "Descartar borrador"))) : null;
  const dialog = discarding && dialogContent ? createElement(Modal, {
    title: "Descartar borrador",
    eyebrow: discarding.kind === "order" ? "ORDEN RÁPIDA" : "RECEPCIÓN",
    close: () => setDiscarding(null),
  }, dialogContent) : null;
  return createElement("div", null, list, dialog);
}

function draftLabel<T>(draft: WorkshopDraft<T>) {
  const payload = draft.payload && typeof draft.payload === "object" ? draft.payload as Record<string, unknown> : {};
  const customer = payload.customer && typeof payload.customer === "object" ? payload.customer as Record<string, unknown> : {};
  const firstName = typeof customer.firstName === "string" ? customer.firstName.trim() : typeof payload.firstName === "string" ? payload.firstName.trim() : "";
  const lastName = typeof customer.lastName === "string" ? customer.lastName.trim() : typeof payload.lastName === "string" ? payload.lastName.trim() : "";
  const name = `${firstName} ${lastName}`.trim();
  const kind = draft.kind === "order" ? "Orden rápida" : "Recepción";
  return name ? `${kind} · ${name}` : kind;
}
