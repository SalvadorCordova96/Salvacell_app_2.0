"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MESSAGING_LIMITS,
  type AuthorizedOrderReference,
  type ChannelStatus,
  type Conversation,
  type ConversationStatus,
  type Message,
  type ReplyProposal,
} from "@/shared/customer-messaging/contracts";
import { canReadData, hasAnyPermission, MESSAGING_PERMISSIONS } from "@/shared/access";
import {
  createHttpCustomerMessagingTransport,
  isCustomerMessagingClientError,
  toFriendlyErrorMessage,
} from "./api-client";
import {
  clearConversationDraft,
  createEmptyDraft,
  getConversationDraft,
  loadActorInboxSnapshot,
  reconcileDraftWithThread,
  resolveStableIdempotencyKey,
  saveConversationDraft,
  saveInboxUiState,
} from "./draft-store";
import { getDeliveryStatePresentation } from "./formatters";
import type {
  AssignedFilter,
  ConversationDraftEntry,
  ConversationStatusFilter,
  CustomerMessagingTransport,
  InboxCounts,
  PollingConnectionState,
} from "./types";

export type ActionNotice = {
  tone: "default" | "accent" | "success" | "warning" | "danger";
  message: string;
};

export type UseCustomerInboxOptions = {
  actorId: number;
  actorPermissions: readonly string[];
  open: boolean;
  defaultFilter?: ConversationStatusFilter;
  defaultWidth?: number;
  transport?: CustomerMessagingTransport;
  onPendingCountChange?: (counts: InboxCounts) => void;
};

function mergeMessagesById(existing: Message[], incoming: Message[], prepend: boolean): Message[] {
  const byId = new Map<number, Message>();
  const ordered = prepend ? [...incoming, ...existing] : [...existing, ...incoming];
  for (const msg of ordered) {
    byId.set(msg.id, msg);
  }
  return [...byId.values()].sort((a, b) => {
    const timeCmp = a.occurredAt.localeCompare(b.occurredAt);
    return timeCmp !== 0 ? timeCmp : a.id - b.id;
  });
}

function upsertConversationInList(list: Conversation[], updated: Conversation): Conversation[] {
  const index = list.findIndex((item) => item.id === updated.id);
  if (index === -1) return list;
  const copy = [...list];
  copy[index] = updated;
  return copy;
}

export function useCustomerInbox(options: UseCustomerInboxOptions) {
  const {
    actorId,
    actorPermissions,
    open,
    defaultFilter = "all",
    defaultWidth,
    transport: injectedTransport,
    onPendingCountChange,
  } = options;

  const canRead = useMemo(
    () => hasAnyPermission(actorPermissions, [MESSAGING_PERMISSIONS.read]),
    [actorPermissions],
  );
  const canSend = useMemo(
    () => hasAnyPermission(actorPermissions, [MESSAGING_PERMISSIONS.send]),
    [actorPermissions],
  );
  const canTeach = useMemo(
    () =>
      hasAnyPermission(actorPermissions, [
        MESSAGING_PERMISSIONS.teach,
        MESSAGING_PERMISSIONS.configure,
      ]),
    [actorPermissions],
  );
  const canConfigure = useMemo(
    () => hasAnyPermission(actorPermissions, [MESSAGING_PERMISSIONS.configure]),
    [actorPermissions],
  );
  const canOpenOrders = useMemo(
    () => canReadData("orders", actorPermissions),
    [actorPermissions],
  );
  const canOpenCustomers = useMemo(
    () => canReadData("customers", actorPermissions),
    [actorPermissions],
  );

  const defaultHttpTransport = useMemo(() => createHttpCustomerMessagingTransport(), []);
  const transport = injectedTransport ?? defaultHttpTransport;

  // Hydrate persisted UI state synchronously on mount (no effect-driven flash).
  const initialSnapshot = useMemo(
    () =>
      loadActorInboxSnapshot(actorId, {
        defaultFilter,
        defaultWidth,
      }),
    [actorId, defaultFilter, defaultWidth],
  );

  const [statusFilter, setStatusFilterState] = useState<ConversationStatusFilter>(
    () => initialSnapshot.ui.statusFilter,
  );
  const [assignedFilter, setAssignedFilterState] = useState<AssignedFilter>(
    () => initialSnapshot.ui.assignedFilter,
  );
  const [searchQuery, setSearchQueryState] = useState<string>(
    () => initialSnapshot.ui.searchQuery,
  );
  const [selectedConversationId, setSelectedConversationIdState] = useState<number | null>(
    () => initialSnapshot.ui.selectedConversationId,
  );
  const [mobilePane, setMobilePaneState] = useState<"list" | "thread">(
    () => initialSnapshot.ui.mobilePane,
  );
  const [storedPanelWidth, setStoredPanelWidthState] = useState<number>(
    () => initialSnapshot.ui.panelWidth,
  );

  // List state
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [listTotal, setListTotal] = useState(0);
  const [listNextCursor, setListNextCursor] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [loadingMoreList, setLoadingMoreList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Active thread state
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [activeProposal, setActiveProposal] = useState<ReplyProposal | null>(null);
  const [authorizedOrders, setAuthorizedOrders] = useState<AuthorizedOrderReference[]>([]);
  const [messagesNextCursor, setMessagesNextCursor] = useState<string | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [proposalsPausedNotice, setProposalsPausedNotice] = useState<string | null>(null);

  // Draft for the currently selected conversation
  const [draft, setDraft] = useState<ConversationDraftEntry | null>(() =>
    initialSnapshot.ui.selectedConversationId !== null
      ? getConversationDraft(actorId, initialSnapshot.ui.selectedConversationId) ??
        createEmptyDraft(initialSnapshot.ui.selectedConversationId)
      : null,
  );

  // Live polling & counts state
  const [counts, setCounts] = useState<InboxCounts>({ pending: 0, unread: 0 });
  const [channelStatus, setChannelStatus] = useState<ChannelStatus | null>(null);
  const [pollingState, setPollingState] = useState<PollingConnectionState>("connecting");
  const [pollingError, setPollingError] = useState<string | null>(null);

  // Mutation busy / feedback state
  const [sending, setSending] = useState(false);
  const [mutatingAction, setMutatingAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);

  // Refs for race-free async orchestration & stable polling
  const selectedIdRef = useRef<number | null>(selectedConversationId);
  const filtersRef = useRef({ statusFilter, assignedFilter, searchQuery });
  const onPendingCountChangeRef = useRef(onPendingCountChange);
  const lastReportedCountsRef = useRef<InboxCounts>({ pending: -1, unread: -1 });
  const seenRevisionsRef = useRef<Map<number, number>>(new Map());
  const cursorRef = useRef<number>(0);
  const listRequestSeqRef = useRef(0);
  const threadRequestSeqRef = useRef(0);
  const sendInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const pollNowRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    selectedIdRef.current = selectedConversationId;
  }, [selectedConversationId]);

  useEffect(() => {
    filtersRef.current = { statusFilter, assignedFilter, searchQuery };
  }, [statusFilter, assignedFilter, searchQuery]);

  useEffect(() => {
    onPendingCountChangeRef.current = onPendingCountChange;
  }, [onPendingCountChange]);

  const reportCounts = useCallback((next: InboxCounts) => {
    setCounts(next);
    if (
      lastReportedCountsRef.current.pending !== next.pending ||
      lastReportedCountsRef.current.unread !== next.unread
    ) {
      lastReportedCountsRef.current = next;
      onPendingCountChangeRef.current?.(next);
    }
  }, []);

  const persistPanelWidth = useCallback(
    (width: number) => {
      const next = saveInboxUiState(actorId, { panelWidth: width });
      setStoredPanelWidthState(next.panelWidth);
      return next.panelWidth;
    },
    [actorId],
  );

  const setStatusFilter = useCallback(
    (nextStatus: ConversationStatusFilter) => {
      setStatusFilterState(nextStatus);
      saveInboxUiState(actorId, { statusFilter: nextStatus });
    },
    [actorId],
  );

  const setAssignedFilter = useCallback(
    (nextAssigned: AssignedFilter) => {
      setAssignedFilterState(nextAssigned);
      saveInboxUiState(actorId, { assignedFilter: nextAssigned });
    },
    [actorId],
  );

  const setSearchQuery = useCallback(
    (nextQuery: string) => {
      const clamped = nextQuery.slice(0, 120);
      setSearchQueryState(clamped);
      saveInboxUiState(actorId, { searchQuery: clamped });
    },
    [actorId],
  );

  const setMobilePane = useCallback(
    (pane: "list" | "thread") => {
      setMobilePaneState(pane);
      saveInboxUiState(actorId, { mobilePane: pane });
    },
    [actorId],
  );

  const loadConversations = useCallback(
    async (opts?: { cursor?: string | null; append?: boolean; silent?: boolean }) => {
      if (!canRead) return;
      const append = Boolean(opts?.append);
      const silent = Boolean(opts?.silent);
      const seq = ++listRequestSeqRef.current;

      if (!silent) {
        if (append) {
          setLoadingMoreList(true);
        } else {
          setListLoading(true);
        }
      }
      if (!append) {
        setListError(null);
      }

      const { statusFilter: status, assignedFilter: assignedTo, searchQuery: query } =
        filtersRef.current;

      try {
        const page = await transport.listConversations({
          status,
          assignedTo,
          query: query.trim(),
          ...(opts?.cursor ? { cursor: opts.cursor } : {}),
          limit: MESSAGING_LIMITS.defaultPageLimit,
        });
        if (!mountedRef.current || seq !== listRequestSeqRef.current) return;

        setConversations((current) => {
          if (!append) return page.items;
          const byId = new Map<number, Conversation>();
          for (const item of current) byId.set(item.id, item);
          for (const item of page.items) byId.set(item.id, item);
          return [...byId.values()];
        });
        setListTotal(page.total);
        setListNextCursor(page.nextCursor);
        setListError(null);
        reportCounts({ pending: page.pendingCount, unread: page.unreadCount });
      } catch (error) {
        if (!mountedRef.current || seq !== listRequestSeqRef.current) return;
        if (error instanceof Error && error.name === "AbortError") return;
        setListError(
          toFriendlyErrorMessage(error, "No se pudo cargar la lista de conversaciones."),
        );
      } finally {
        if (mountedRef.current && seq === listRequestSeqRef.current) {
          setListLoading(false);
          setLoadingMoreList(false);
        }
      }
    },
    [canRead, transport, reportCounts],
  );

  const loadThread = useCallback(
    async (
      conversationId: number,
      opts?: { cursor?: string | null; prepend?: boolean; silent?: boolean },
    ) => {
      if (!canRead) return;
      const prepend = Boolean(opts?.prepend);
      const silent = Boolean(opts?.silent);
      const seq = ++threadRequestSeqRef.current;

      if (!silent) {
        if (prepend) {
          setLoadingOlderMessages(true);
        } else {
          setThreadLoading(true);
        }
      }
      if (!prepend) {
        setThreadError(null);
      }

      try {
        const page = await transport.getConversationMessages(conversationId, {
          ...(opts?.cursor ? { cursor: opts.cursor } : {}),
          limit: 50,
        });
        // Guard against stale async responses from previously viewed conversations.
        if (
          !mountedRef.current ||
          seq !== threadRequestSeqRef.current ||
          selectedIdRef.current !== conversationId
        ) {
          return;
        }

        const prevSeenRevision = seenRevisionsRef.current.get(conversationId) ?? null;
        seenRevisionsRef.current.set(conversationId, page.conversation.revision);

        setActiveConversation(page.conversation);
        setMessages((current) =>
          prepend
            ? mergeMessagesById(current, page.messages, true)
            : page.messages,
        );
        setActiveProposal(page.activeProposal);
        setAuthorizedOrders(page.authorizedOrders);
        setMessagesNextCursor(page.nextCursor);
        setThreadError(null);
        setConversations((current) => upsertConversationInList(current, page.conversation));

        // Reconcile draft cleanly without EVER overwriting human edits.
        const storedDraft = getConversationDraft(actorId, conversationId);
        const reconciled = reconcileDraftWithThread({
          existingDraft: storedDraft,
          conversation: page.conversation,
          activeProposal: page.activeProposal,
          previousSeenRevision: prevSeenRevision,
        });
        saveConversationDraft(actorId, reconciled);
        setDraft(reconciled);
      } catch (error) {
        if (
          !mountedRef.current ||
          seq !== threadRequestSeqRef.current ||
          selectedIdRef.current !== conversationId
        ) {
          return;
        }
        if (error instanceof Error && error.name === "AbortError") return;
        setThreadError(
          toFriendlyErrorMessage(error, "No se pudo cargar el hilo de la conversación."),
        );
      } finally {
        if (mountedRef.current && seq === threadRequestSeqRef.current) {
          setThreadLoading(false);
          setLoadingOlderMessages(false);
        }
      }
    },
    [actorId, canRead, transport],
  );

  // Select a conversation (preserving previous conversation's draft in store).
  const selectConversation = useCallback(
    (conversationId: number | null) => {
      selectedIdRef.current = conversationId;
      setSelectedConversationIdState(conversationId);
      setActionNotice(null);
      setProposalsPausedNotice(null);
      setThreadError(null);

      if (conversationId === null) {
        saveInboxUiState(actorId, { selectedConversationId: null, mobilePane: "list" });
        setMobilePaneState("list");
        setActiveConversation(null);
        setMessages([]);
        setActiveProposal(null);
        setAuthorizedOrders([]);
        setMessagesNextCursor(null);
        setDraft(null);
        return;
      }

      saveInboxUiState(actorId, {
        selectedConversationId: conversationId,
        mobilePane: "thread",
      });
      setMobilePaneState("thread");

      const cachedDraft =
        getConversationDraft(actorId, conversationId) ?? createEmptyDraft(conversationId);
      setDraft(cachedDraft);

      // Show optimistic header immediately from list while loading full thread.
      setConversations((current) => {
        const match = current.find((c) => c.id === conversationId) ?? null;
        if (match) setActiveConversation(match);
        return current;
      });
      setMessages([]);
      setActiveProposal(null);
      setAuthorizedOrders([]);
      setMessagesNextCursor(null);

      void loadThread(conversationId);
    },
    [actorId, loadThread],
  );

  // Initial list load and filter-triggered reload (debounced for search query).
  useEffect(() => {
    if (!canRead) return;
    const delayMs = searchQuery.trim() ? 220 : 0;
    const timer = window.setTimeout(() => {
      void loadConversations();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [canRead, statusFilter, assignedFilter, searchQuery, loadConversations]);

  // Hydrate previously selected conversation thread on mount / open.
  useEffect(() => {
    if (!canRead || !open) return;
    const currentSelected = selectedIdRef.current;
    if (currentSelected !== null) {
      void loadThread(currentSelected, { silent: false });
    }
  }, [canRead, open, loadThread]);

  // Incremental cursor polling (GET /events?cursor=...) with visibility awareness & backoff.
  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    let timerId: number | null = null;
    let consecutiveErrors = 0;
    let activeController: AbortController | null = null;

    const getPollIntervalMs = () => {
      const hidden =
        typeof document !== "undefined" && document.visibilityState === "hidden";
      const base = hidden
        ? MESSAGING_LIMITS.eventsHiddenPollIntervalMs
        : MESSAGING_LIMITS.eventsPollIntervalMs;
      if (consecutiveErrors === 0) return base;
      return Math.min(30_000, base * 2 ** Math.min(consecutiveErrors, 4));
    };

    const scheduleNext = (delayMs?: number) => {
      if (cancelled) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        void pollOnce();
      }, delayMs ?? getPollIntervalMs());
    };

    const pollOnce = async () => {
      if (cancelled) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      try {
        let shouldRefreshList = false;
        let shouldRefreshActiveThread = false;
        let catchUpLoops = 0;

        while (!cancelled && catchUpLoops < 5) {
          const page = await transport.getEvents(
            {
              cursor: cursorRef.current,
              limit: MESSAGING_LIMITS.defaultEventsLimit,
            },
            controller.signal,
          );
          if (cancelled || !mountedRef.current) return;

          cursorRef.current = page.nextCursor;
          consecutiveErrors = 0;
          setPollingState("connected");
          setPollingError(null);
          setChannelStatus(page.channelStatus);
          reportCounts({ pending: page.pendingCount, unread: page.unreadCount });

          const currentSelected = selectedIdRef.current;
          for (const event of page.events) {
            if (event.eventType !== "channel_status_updated") {
              shouldRefreshList = true;
            }
            if (currentSelected !== null && event.conversationId === currentSelected) {
              shouldRefreshActiveThread = true;
            }
          }

          catchUpLoops += 1;
          if (!page.hasMore) break;
        }

        if (shouldRefreshList && mountedRef.current) {
          void loadConversations({ silent: true });
        }
        if (shouldRefreshActiveThread && selectedIdRef.current !== null && mountedRef.current) {
          void loadThread(selectedIdRef.current, { silent: true });
        }
      } catch (error) {
        if (cancelled || !mountedRef.current) return;
        if (error instanceof Error && error.name === "AbortError") return;
        consecutiveErrors += 1;
        setPollingState(consecutiveErrors >= 3 ? "disconnected" : "reconnecting");
        setPollingError(
          toFriendlyErrorMessage(
            error,
            "Se perdió la conexión de actualización con Salvacel. Reintentando automáticamente.",
          ),
        );
      } finally {
        scheduleNext();
      }
    };

    const triggerImmediatePoll = () => {
      if (cancelled) return;
      if (timerId !== null) window.clearTimeout(timerId);
      void pollOnce();
    };
    pollNowRef.current = triggerImmediatePoll;

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        triggerImmediatePoll();
      }
    };

    const handleOnline = () => {
      consecutiveErrors = 0;
      triggerImmediatePoll();
    };

    void pollOnce();

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", handleOnline);
    }

    return () => {
      cancelled = true;
      pollNowRef.current = null;
      activeController?.abort();
      if (timerId !== null) window.clearTimeout(timerId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("online", handleOnline);
      }
    };
  }, [canRead, transport, reportCounts, loadConversations, loadThread]);

  // Draft mutators (every keystroke persists immediately to sessionStorage + memory).
  const updateDraft = useCallback(
    (updater: (current: ConversationDraftEntry) => ConversationDraftEntry) => {
      const conversationId = selectedIdRef.current;
      if (conversationId === null) return;
      setDraft((prev) => {
        const base =
          prev && prev.conversationId === conversationId
            ? prev
            : getConversationDraft(actorId, conversationId) ??
              createEmptyDraft(conversationId);
        const next = updater(base);
        const stamped: ConversationDraftEntry = {
          ...next,
          conversationId,
          updatedAt: new Date().toISOString(),
        };
        saveConversationDraft(actorId, stamped);
        return stamped;
      });
    },
    [actorId],
  );

  const setDraftText = useCallback(
    (nextText: string) => {
      const clamped = nextText.slice(0, MESSAGING_LIMITS.maxMessageText);
      updateDraft((current) => ({
        ...current,
        text: clamped,
        humanEdited: true,
        // Editing text after seeing a 409 conflict invalidates the previous attempt key
        // and lets the operator prepare their updated reply.
        pendingIdempotencyKey: null,
        pendingAttemptSignature: null,
      }));
    },
    [updateDraft],
  );

  const setDraftGuidance = useCallback(
    (guidanceText: string) => {
      updateDraft((current) => ({
        ...current,
        guidanceText: guidanceText.slice(0, 500),
      }));
    },
    [updateDraft],
  );

  const setSelectedOrderId = useCallback(
    (orderId: number | null) => {
      updateDraft((current) => ({
        ...current,
        selectedOrderId: orderId,
      }));
    },
    [updateDraft],
  );

  const switchToManualMode = useCallback(() => {
    updateDraft((current) => ({
      ...current,
      mode: "manual",
      sourceProposalId: null,
      sourceProposalBaseRevision: null,
      humanEdited: true,
      pendingIdempotencyKey: null,
      pendingAttemptSignature: null,
    }));
  }, [updateDraft]);

  const acknowledgeStaleOrConflict = useCallback(() => {
    updateDraft((current) => ({
      ...current,
      staleReason: null,
      staleAtRevision: null,
      conflictNotice: null,
      conflictRequiresReview: false,
      pendingIdempotencyKey: null,
      pendingAttemptSignature: null,
    }));
    setActionNotice(null);
  }, [updateDraft]);

  const applyLatestProposalToDraft = useCallback(() => {
    if (!activeProposal || !activeConversation) return;
    if (
      (activeProposal.status !== "ready" &&
        activeProposal.status !== "needs_clarification") ||
      activeProposal.baseRevision !== activeConversation.revision
    ) {
      return;
    }
    updateDraft((current) => ({
      ...current,
      text: activeProposal.draftText,
      mode: "assisted",
      sourceProposalId: activeProposal.id,
      sourceProposalBaseRevision: activeProposal.baseRevision,
      humanEdited: false,
      staleReason: null,
      staleAtRevision: null,
      conflictNotice: null,
      conflictRequiresReview: false,
      pendingIdempotencyKey: null,
      pendingAttemptSignature: null,
    }));
    setActionNotice({
      tone: "accent",
      message: "Se cargó la propuesta más reciente en el editor.",
    });
  }, [activeProposal, activeConversation, updateDraft]);

  // Helper to handle 409 CONFLICT_REVISION cleanly across mutations.
  const handleConflictRefresh = useCallback(
    async (conversationId: number, customNotice: string, markDraftConflict = false) => {
      if (markDraftConflict) {
        updateDraft((current) => ({
          ...current,
          conflictNotice: customNotice,
          conflictRequiresReview: true,
          pendingIdempotencyKey: null,
          pendingAttemptSignature: null,
        }));
      }
      setActionNotice({ tone: "warning", message: customNotice });
      await Promise.all([
        loadThread(conversationId, { silent: true }),
        loadConversations({ silent: true }),
      ]);
    },
    [updateDraft, loadThread, loadConversations],
  );

  // Domain action: confirm or unlink customer profile.
  const confirmCustomer = useCallback(
    async (customerId: number | null) => {
      if (!canSend || !activeConversation) return;
      const convId = activeConversation.id;
      setMutatingAction("confirm-customer");
      setActionNotice(null);
      try {
        const result = await transport.confirmCustomer(convId, {
          customerId,
          expectedRevision: activeConversation.revision,
        });
        if (!mountedRef.current || selectedIdRef.current !== convId) return;
        seenRevisionsRef.current.set(convId, result.conversation.revision);
        setActiveConversation(result.conversation);
        setAuthorizedOrders(result.authorizedOrders);
        setConversations((current) => upsertConversationInList(current, result.conversation));
        setActionNotice({
          tone: "success",
          message:
            customerId !== null
              ? "Perfil de cliente confirmado para esta conversación."
              : "Se desvinculó el perfil de cliente.",
        });
        void loadThread(convId, { silent: true });
      } catch (error) {
        if (!mountedRef.current) return;
        if (isCustomerMessagingClientError(error) && error.isConflictRevision) {
          await handleConflictRefresh(
            convId,
            "La conversación cambió antes de confirmar el cliente. Se cargó el estado actual.",
          );
          return;
        }
        setActionNotice({
          tone: "danger",
          message: toFriendlyErrorMessage(error, "No se pudo confirmar el cliente."),
        });
      } finally {
        if (mountedRef.current) setMutatingAction(null);
      }
    },
    [canSend, activeConversation, transport, loadThread, handleConflictRefresh],
  );

  // Domain action: assign / unassign conversation.
  const assignConversation = useCallback(
    async (assignedUserId: number | null) => {
      if (!canSend || !activeConversation) return;
      const convId = activeConversation.id;
      setMutatingAction("assign");
      setActionNotice(null);
      try {
        const result = await transport.assignConversation(convId, {
          assignedUserId,
          expectedRevision: activeConversation.revision,
        });
        if (!mountedRef.current || selectedIdRef.current !== convId) return;
        seenRevisionsRef.current.set(convId, result.conversation.revision);
        setActiveConversation(result.conversation);
        setConversations((current) => upsertConversationInList(current, result.conversation));
        setActionNotice({
          tone: "success",
          message:
            assignedUserId === actorId
              ? "Conversación asignada a ti."
              : assignedUserId === null
                ? "Conversación liberada (sin asignar)."
                : "Responsable actualizado.",
        });
      } catch (error) {
        if (!mountedRef.current) return;
        if (isCustomerMessagingClientError(error) && error.isConflictRevision) {
          await handleConflictRefresh(
            convId,
            "La conversación cambió mientras actualizabas el responsable. Revisa el estado actual.",
          );
          return;
        }
        setActionNotice({
          tone: "danger",
          message: toFriendlyErrorMessage(error, "No se pudo actualizar el responsable."),
        });
      } finally {
        if (mountedRef.current) setMutatingAction(null);
      }
    },
    [canSend, activeConversation, transport, actorId, handleConflictRefresh],
  );

  // Domain action: mark read ONLY (does NOT change pending_reply/open/resolved or revision).
  const markAsRead = useCallback(async () => {
    if (!canSend || !activeConversation || activeConversation.unreadCount === 0) return;
    const convId = activeConversation.id;
    setMutatingAction("mark-read");
    setActionNotice(null);
    try {
      const result = await transport.resolveConversation(convId, {
        status: activeConversation.status,
        expectedRevision: activeConversation.revision,
        markRead: true,
      });
      if (!mountedRef.current || selectedIdRef.current !== convId) return;
      seenRevisionsRef.current.set(convId, result.conversation.revision);
      setActiveConversation(result.conversation);
      setConversations((current) => upsertConversationInList(current, result.conversation));
      setActionNotice({
        tone: "default",
        message: "Marcada como leída (el estado de respuesta no cambió).",
      });
      void loadConversations({ silent: true });
    } catch (error) {
      if (!mountedRef.current) return;
      if (isCustomerMessagingClientError(error) && error.isConflictRevision) {
        await handleConflictRefresh(
          convId,
          "Llegó actividad nueva antes de marcar como leída. Se actualizó la conversación.",
        );
        return;
      }
      setActionNotice({
        tone: "danger",
        message: toFriendlyErrorMessage(error, "No se pudo marcar como leída."),
      });
    } finally {
      if (mountedRef.current) setMutatingAction(null);
    }
  }, [canSend, activeConversation, transport, loadConversations, handleConflictRefresh]);

  // Domain action: change status (pending_reply | open | resolved).
  const setConversationStatus = useCallback(
    async (nextStatus: ConversationStatus) => {
      if (!canSend || !activeConversation) return;
      const convId = activeConversation.id;
      setMutatingAction(`status-${nextStatus}`);
      setActionNotice(null);
      try {
        const result = await transport.resolveConversation(convId, {
          status: nextStatus,
          expectedRevision: activeConversation.revision,
          markRead: nextStatus === "resolved" ? true : undefined,
        });
        if (!mountedRef.current || selectedIdRef.current !== convId) return;
        seenRevisionsRef.current.set(convId, result.conversation.revision);
        setActiveConversation(result.conversation);
        setConversations((current) => upsertConversationInList(current, result.conversation));
        setActionNotice({
          tone: "success",
          message:
            nextStatus === "resolved"
              ? "Conversación marcada como resuelta."
              : nextStatus === "pending_reply"
                ? "Conversación marcada como pendiente de respuesta."
                : "Conversación reabierta.",
        });
        void loadConversations({ silent: true });
      } catch (error) {
        if (!mountedRef.current) return;
        if (isCustomerMessagingClientError(error) && error.isConflictRevision) {
          await handleConflictRefresh(
            convId,
            "La conversación cambió antes de actualizar su estado. Revisa los mensajes recientes.",
          );
          return;
        }
        setActionNotice({
          tone: "danger",
          message: toFriendlyErrorMessage(error, "No se pudo cambiar el estado."),
        });
      } finally {
        if (mountedRef.current) setMutatingAction(null);
      }
    },
    [canSend, activeConversation, transport, loadConversations, handleConflictRefresh],
  );

  // Domain action: generate / regenerate / discard AI proposal.
  const requestProposalAction = useCallback(
    async (action: "generate" | "regenerate" | "discard") => {
      if (!canSend || !activeConversation) return;
      const convId = activeConversation.id;
      setMutatingAction(`proposal-${action}`);
      setActionNotice(null);
      setProposalsPausedNotice(null);
      try {
        const result = await transport.requestProposal(convId, {
          action,
          expectedRevision: activeConversation.revision,
          ...(action !== "discard" && draft?.guidanceText.trim()
            ? { guidance: draft.guidanceText.trim() }
            : {}),
          ...(action !== "discard" && draft?.selectedOrderId
            ? { selectedOrderId: draft.selectedOrderId }
            : {}),
          ...(activeProposal ? { discardProposalId: activeProposal.id } : {}),
        });
        if (!mountedRef.current || selectedIdRef.current !== convId) return;

        seenRevisionsRef.current.set(convId, result.conversation.revision);
        setActiveConversation(result.conversation);
        setConversations((current) => upsertConversationInList(current, result.conversation));
        setActiveProposal(result.proposal);

        if (result.proposalsPaused) {
          setProposalsPausedNotice(
            result.message ??
              "Las propuestas de IA están pausadas en configuración; puedes responder manualmente.",
          );
          return;
        }

        if (action === "discard") {
          // Discard proposal: NEVER deletes customer messages and NEVER marks conversation resolved.
          updateDraft((current) => ({
            ...current,
            text: current.humanEdited ? current.text : "",
            mode: "manual",
            sourceProposalId: null,
            sourceProposalBaseRevision: null,
            staleReason: null,
            staleAtRevision: null,
            pendingIdempotencyKey: null,
            pendingAttemptSignature: null,
          }));
          setActionNotice({
            tone: "default",
            message:
              "Propuesta descartada. El mensaje del cliente sigue intacto y puedes responder manualmente.",
          });
          return;
        }

        if (
          result.proposal &&
          (result.proposal.status === "ready" ||
            result.proposal.status === "needs_clarification")
        ) {
          // Operator explicitly clicked Generate/Regenerate -> load fresh proposal if no unsaved manual lock,
          // or if operator requested regeneration explicitly, load into composer.
          updateDraft((current) => ({
            ...current,
            text: result.proposal!.draftText,
            mode: "assisted",
            sourceProposalId: result.proposal!.id,
            sourceProposalBaseRevision: result.proposal!.baseRevision,
            humanEdited: false,
            staleReason: null,
            staleAtRevision: null,
            conflictNotice: null,
            conflictRequiresReview: false,
            pendingIdempotencyKey: null,
            pendingAttemptSignature: null,
          }));
          setActionNotice({
            tone: "success",
            message:
              action === "regenerate"
                ? "Propuesta regenerada para revisión."
                : "Propuesta generada para revisión.",
          });
        } else {
          setActionNotice({
            tone: "accent",
            message:
              "Solicitud enviada a la IA. Mientras se prepara puedes escribir una respuesta manual.",
          });
        }
      } catch (error) {
        if (!mountedRef.current) return;
        if (isCustomerMessagingClientError(error) && error.isConflictRevision) {
          await handleConflictRefresh(
            convId,
            "La conversación cambió antes de actualizar la propuesta. Se recargó el hilo.",
          );
          return;
        }
        setActionNotice({
          tone: "danger",
          message: toFriendlyErrorMessage(
            error,
            "No se pudo procesar la propuesta. La respuesta manual sigue disponible.",
          ),
        });
      } finally {
        if (mountedRef.current) setMutatingAction(null);
      }
    },
    [
      canSend,
      activeConversation,
      transport,
      draft,
      activeProposal,
      updateDraft,
      handleConflictRefresh,
    ],
  );

  // Domain action: Approve & Send (anti-double-click, stable idempotencyKey, honest 409/unknown states).
  const approveAndSend = useCallback(async () => {
    if (!canSend || !activeConversation || !draft) return;
    // Synchronous re-entrancy lock prevents double-click / double-submit in the same tick.
    if (sendInFlightRef.current) return;

    const finalText = draft.text.trim();
    if (!finalText) {
      setActionNotice({
        tone: "warning",
        message: "Escribe una respuesta antes de pulsar Aceptar y enviar.",
      });
      return;
    }

    if (draft.conflictRequiresReview) {
      setActionNotice({
        tone: "warning",
        message:
          "Confirma primero que revisaste los mensajes nuevos antes de reenviar.",
      });
      return;
    }

    const expectedRecipientPhone =
      activeConversation.contactPhoneRaw.trim() ||
      activeConversation.contactPhoneNormalized.trim();
    if (!expectedRecipientPhone) {
      setActionNotice({
        tone: "danger",
        message: "No hay un teléfono de destinatario visible para esta conversación.",
      });
      return;
    }

    // Only attach proposalId if the proposal still belongs to the current revision and is ready/needs_clarification.
    const validProposalId =
      draft.mode === "assisted" &&
      draft.sourceProposalId !== null &&
      activeProposal !== null &&
      activeProposal.id === draft.sourceProposalId &&
      activeProposal.baseRevision === activeConversation.revision &&
      (activeProposal.status === "ready" ||
        activeProposal.status === "needs_clarification")
        ? activeProposal.id
        : null;

    const { idempotencyKey, attemptSignature } = resolveStableIdempotencyKey({
      existingDraft: draft,
      actorId,
      conversationId: activeConversation.id,
      expectedRevision: activeConversation.revision,
      proposalId: validProposalId,
      recipientPhone: expectedRecipientPhone,
      finalText,
    });

    // Persist idempotencyKey BEFORE launching the request so retries reuse the exact same key.
    const stampedDraft: ConversationDraftEntry = {
      ...draft,
      pendingIdempotencyKey: idempotencyKey,
      pendingAttemptSignature: attemptSignature,
      updatedAt: new Date().toISOString(),
    };
    saveConversationDraft(actorId, stampedDraft);
    setDraft(stampedDraft);

    sendInFlightRef.current = true;
    setSending(true);
    setActionNotice(null);

    const convId = activeConversation.id;

    try {
      const response = await transport.approveAndSend(convId, {
        expectedRevision: activeConversation.revision,
        proposalId: validProposalId,
        finalText,
        expectedRecipientPhone,
        idempotencyKey,
      });

      if (!mountedRef.current) return;

      seenRevisionsRef.current.set(convId, response.conversation.revision);

      if (selectedIdRef.current === convId) {
        setActiveConversation(response.conversation);
        setMessages((current) => mergeMessagesById(current, [response.message], false));
        setActiveProposal(null);
      }
      setConversations((current) => upsertConversationInList(current, response.conversation));

      // Clear draft after confirmed acceptance/persistence on server.
      clearConversationDraft(actorId, convId);
      if (selectedIdRef.current === convId) {
        setDraft(createEmptyDraft(convId));
      }

      const deliveryInfo = getDeliveryStatePresentation(
        response.deliveryState,
        response.reconcileRequired,
      );
      if (response.reconcileRequired || response.deliveryState === "unknown") {
        setActionNotice({
          tone: "warning",
          message:
            "Resultado desconocido: el envío quedó pendiente de conciliación con el canal. No reenvíes a ciegas.",
        });
      } else if (response.deliveryState === "failed") {
        setActionNotice({
          tone: "danger",
          message:
            response.message.errorMessage ||
            "El envío falló en el canal WhatsApp. Revisa el estado del canal.",
        });
      } else if (response.deduplicated) {
        setActionNotice({
          tone: "default",
          message: `Envío ya registrado previamente (${deliveryInfo.label.toLowerCase()}). No se duplicó.`,
        });
      } else {
        setActionNotice({
          tone: deliveryInfo.tone === "success" ? "success" : "accent",
          message: `${deliveryInfo.label}: ${deliveryInfo.description}`,
        });
      }

      void loadConversations({ silent: true });
    } catch (error) {
      if (!mountedRef.current) return;

      if (isCustomerMessagingClientError(error) && error.isConflictRevision) {
        await handleConflictRefresh(
          convId,
          "La conversación cambió mientras revisabas (409). Se cargaron los mensajes actuales y se conservó tu texto; revisa antes de volver a enviar.",
          true,
        );
        return;
      }

      if (isCustomerMessagingClientError(error) && error.isDuplicateApproval) {
        setActionNotice({
          tone: "warning",
          message:
            "Esta propuesta o intento ya fue aprobado previamente. Se actualizó el historial.",
        });
        await Promise.all([
          loadThread(convId, { silent: true }),
          loadConversations({ silent: true }),
        ]);
        return;
      }

      // Network / timeout / unknown error: keep draft AND keep the same pendingIdempotencyKey!
      setActionNotice({
        tone: "danger",
        message: toFriendlyErrorMessage(
          error,
          "No se recibió confirmación del envío. Verifica el hilo antes de reintentar.",
        ),
      });
      void loadThread(convId, { silent: true });
    } finally {
      sendInFlightRef.current = false;
      if (mountedRef.current) {
        setSending(false);
      }
    }
  }, [
    canSend,
    activeConversation,
    draft,
    activeProposal,
    actorId,
    transport,
    loadConversations,
    loadThread,
    handleConflictRefresh,
  ]);

  const loadMoreConversations = useCallback(() => {
    if (!listNextCursor || loadingMoreList) return;
    void loadConversations({ cursor: listNextCursor, append: true });
  }, [listNextCursor, loadingMoreList, loadConversations]);

  const loadOlderMessages = useCallback(() => {
    if (!activeConversation || !messagesNextCursor || loadingOlderMessages) return;
    void loadThread(activeConversation.id, { cursor: messagesNextCursor, prepend: true });
  }, [activeConversation, messagesNextCursor, loadingOlderMessages, loadThread]);

  const retryNow = useCallback(() => {
    pollNowRef.current?.();
    void loadConversations();
    if (selectedIdRef.current !== null) {
      void loadThread(selectedIdRef.current);
    }
  }, [loadConversations, loadThread]);

  const hasFreshProposalWhileHumanEdited = useMemo(() => {
    if (!draft || !draft.humanEdited || !activeProposal || !activeConversation) return false;
    if (
      activeProposal.status !== "ready" &&
      activeProposal.status !== "needs_clarification"
    ) {
      return false;
    }
    if (activeProposal.baseRevision !== activeConversation.revision) return false;
    return activeProposal.id !== draft.sourceProposalId;
  }, [draft, activeProposal, activeConversation]);

  return {
    // Permissions
    canRead,
    canSend,
    canTeach,
    canConfigure,
    canOpenOrders,
    canOpenCustomers,
    // Transport metadata
    transportKind: transport.kind,
    simulatedLabel: transport.simulatedLabel ?? null,
    // Filters & persisted UI
    statusFilter,
    setStatusFilter,
    assignedFilter,
    setAssignedFilter,
    searchQuery,
    setSearchQuery,
    selectedConversationId,
    selectConversation,
    mobilePane,
    setMobilePane,
    storedPanelWidth,
    persistPanelWidth,
    // List state
    conversations,
    listTotal,
    listNextCursor,
    listLoading,
    loadingMoreList,
    listError,
    loadMoreConversations,
    // Active thread state
    activeConversation,
    messages,
    activeProposal,
    authorizedOrders,
    messagesNextCursor,
    threadLoading,
    loadingOlderMessages,
    threadError,
    loadOlderMessages,
    proposalsPausedNotice,
    // Draft & composer state
    draft,
    setDraftText,
    setDraftGuidance,
    setSelectedOrderId,
    switchToManualMode,
    acknowledgeStaleOrConflict,
    applyLatestProposalToDraft,
    hasFreshProposalWhileHumanEdited,
    // Live polling & channel status
    counts,
    channelStatus,
    pollingState,
    pollingError,
    retryNow,
    // Actions & busy flags
    sending,
    mutatingAction,
    actionNotice,
    clearActionNotice: () => setActionNotice(null),
    confirmCustomer,
    assignConversation,
    markAsRead,
    setConversationStatus,
    requestProposalAction,
    approveAndSend,
  };
}
