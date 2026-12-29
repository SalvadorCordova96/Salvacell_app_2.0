"use client";

import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  ExternalLink,
  LoaderCircle,
  MessageCircle,
  MoreHorizontal,
  RefreshCw,
  Search,
  Send,
  Settings2,
  UserRound,
  UserRoundCheck,
  UserRoundX,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  MESSAGING_LIMITS,
  type Conversation,
  type Message,
} from "@/shared/customer-messaging/contracts";
import {
  formatCompactTime,
  formatFileSize,
  formatMessageTimestamp,
  formatMoneyFromCents,
  getAttachmentKindLabel,
  getChannelStatePresentation,
  getConversationPrimaryLabel,
  getConversationStatusPresentation,
  getDeliveryStatePresentation,
  getIdentityStatusPresentation,
  getMessageOriginLabel,
  getOrderStatusLabel,
  getProposalStatusPresentation,
} from "./formatters";
import { clampInboxWidth } from "./draft-store";
import { useCustomerInbox } from "./use-customer-inbox";
import type { CustomerMessagingInboxProps, PollingConnectionState } from "./types";
import styles from "./inbox.module.css";

function toneClass(tone: "default" | "accent" | "success" | "warning" | "danger"): string {
  return styles[`pill${tone[0]!.toUpperCase()}${tone.slice(1)}`] ?? styles.pillDefault;
}

function StatusPill({
  label,
  tone = "default",
}: {
  label: string;
  tone?: "default" | "accent" | "success" | "warning" | "danger";
}) {
  return <span className={`${styles.pill} ${toneClass(tone)}`}>{label}</span>;
}

function PollingLabel({ state }: { state: PollingConnectionState }) {
  const labels: Record<PollingConnectionState, string> = {
    connecting: "Conectando…",
    connected: "Actualizado en vivo",
    reconnecting: "Reconectando…",
    disconnected: "Sin actualización en vivo",
  };
  return (
    <span className={styles.statusLine}>
      <span
        aria-hidden="true"
        className={`${styles.statusDot} ${state === "connected" ? styles.toneSuccessDot : state === "disconnected" ? styles.toneDangerDot : styles.toneWarningDot}`}
      />
      {labels[state]}
    </span>
  );
}

function MessageBubble({ message }: { message: Message }) {
  const presentation = getDeliveryStatePresentation(message.deliveryState, message.reconcileRequired);
  const className = message.direction === "inbound" ? styles.messageInbound : styles.messageOutbound;
  const bubbleClass = message.origin === "phone_sync"
    ? styles.bubblePhoneSync
    : message.direction === "inbound"
      ? styles.bubbleInbound
      : styles.bubbleOutbound;
  return (
    <article className={`${styles.messageRow} ${className}`}>
      <div className={`${styles.messageBubble} ${bubbleClass}`}>
        {message.bodyText || "(Mensaje sin texto)"}
        {message.attachments.length > 0 && (
          <ul className={styles.attachmentsList} aria-label="Adjuntos">
            {message.attachments.map((attachment, index) => (
              <li className={styles.attachmentChip} key={`${message.id}-${attachment.externalId ?? index}`}>
                <span className={styles.attachmentInfo}>
                  <CircleHelp aria-hidden="true" size={14} />
                  <span>
                    {getAttachmentKindLabel(attachment.kind)}
                    {attachment.fileName ? ` · ${attachment.fileName}` : ""}
                    {attachment.sizeBytes ? ` · ${formatFileSize(attachment.sizeBytes)}` : ""}
                  </span>
                </span>
                <span>Revisión manual</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className={styles.messageMetaRow}>
        <span>{getMessageOriginLabel(message.origin)}</span>
        <time dateTime={message.occurredAt}>{formatMessageTimestamp(message.occurredAt)}</time>
        {message.direction === "outbound" && <StatusPill label={presentation.label} tone={presentation.tone} />}
      </div>
      {message.errorMessage && <p className={styles.deliveryErrorText}>{message.errorMessage}</p>}
    </article>
  );
}

function ConversationRow({
  conversation,
  selected,
  onSelect,
}: {
  conversation: Conversation;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = getConversationStatusPresentation(conversation.status);
  return (
    <button
      type="button"
      className={`${styles.conversationRow} ${selected ? styles.conversationRowActive : ""}`}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
    >
      <span className={styles.conversationTop}>
        <span className={styles.conversationName}>{getConversationPrimaryLabel(conversation)}</span>
        <time className={styles.conversationTime} dateTime={conversation.lastMessageAt ?? conversation.updatedAt}>
          {formatCompactTime(conversation.lastMessageAt ?? conversation.updatedAt)}
        </time>
      </span>
      <span className={styles.conversationPreviewRow}>
        <span className={styles.conversationPreview}>{conversation.lastMessagePreview || "Sin mensajes"}</span>
        {conversation.unreadCount > 0 && <span className={styles.countBadge}>{conversation.unreadCount}</span>}
      </span>
      <span className={styles.conversationMeta}>
        <StatusPill label={status.label} tone={status.tone} />
        {conversation.hasPendingProposal && <StatusPill label="Borrador IA" tone="accent" />}
        {conversation.hasReconciliationPending && <StatusPill label="Revisar envío" tone="warning" />}
      </span>
    </button>
  );
}

export function CustomerMessagingInbox(props: CustomerMessagingInboxProps) {
  const inbox = useCustomerInbox({
    actorId: props.actorId,
    actorPermissions: props.actorPermissions,
    open: props.open,
    defaultFilter: props.defaultFilter,
    defaultWidth: props.width,
    transport: props.transport,
    onPendingCountChange: props.onPendingCountChange,
  });
  const [resizeActive, setResizeActive] = useState(false);
  const resizePointer = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const isMobile = props.mode === "mobile";
  const activeConversation = inbox.activeConversation;
  const channelPresentation = inbox.channelStatus
    ? getChannelStatePresentation(inbox.channelStatus.state)
    : null;
  const identityPresentation = activeConversation
    ? getIdentityStatusPresentation(activeConversation.identityStatus)
    : null;
  const proposalPresentation = inbox.activeProposal
    ? getProposalStatusPresentation(inbox.activeProposal.status)
    : null;
  const latestInbound = useMemo(
    () => [...inbox.messages].reverse().find((message) => message.direction === "inbound") ?? null,
    [inbox.messages],
  );
  const isBusy = inbox.mutatingAction !== null || inbox.sending;
  const proposalBusy = inbox.mutatingAction?.startsWith("proposal-") ?? false;
  const readyProposal = Boolean(
    inbox.activeProposal &&
    (inbox.activeProposal.status === "ready" || inbox.activeProposal.status === "needs_clarification") &&
    inbox.activeProposal.baseRevision === activeConversation?.revision,
  );

  const beginResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (isMobile || event.button !== 0) return;
    event.preventDefault();
    resizePointer.current = event.pointerId;
    setResizeActive(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (resizePointer.current !== event.pointerId || typeof window === "undefined") return;
    const next = clampInboxWidth(window.innerWidth - event.clientX);
    inbox.persistPanelWidth(next);
    props.onWidthChange?.(next);
  };

  const endResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (resizePointer.current !== event.pointerId) return;
    resizePointer.current = null;
    setResizeActive(false);
    event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const closeOrCollapse = () => {
    if (isMobile) props.onCloseMobile?.();
    else props.onToggleOpen(false);
  };

  const listVisible = isMobile
    ? inbox.mobilePane === "list"
    : activeConversation === null;
  const threadVisible = isMobile
    ? inbox.mobilePane === "thread"
    : activeConversation !== null;

  if (!props.open && !isMobile) {
    return (
      <aside className={styles.dockedCollapsed} aria-label="Bandeja de mensajes">
        <button className={styles.collapsedToggle} type="button" onClick={() => props.onToggleOpen(true)} aria-label="Abrir bandeja de mensajes">
          <MessageCircle size={18} aria-hidden="true" />
          {inbox.counts.pending + inbox.counts.unread > 0 && <span className={styles.countBadge}>{inbox.counts.pending + inbox.counts.unread}</span>}
          <span className={styles.collapsedLabel}>Mensajes</span>
        </button>
      </aside>
    );
  }
  if (!props.open && isMobile) return null;

  const rootClass = isMobile ? styles.mobileShell : styles.dockedShell;
  const rootStyle = !isMobile ? { width: `${inbox.storedPanelWidth}px` } : undefined;

  return (
    <aside className={`${rootClass} ${resizeActive ? styles.resizing : ""}`} style={rootStyle} aria-label="Bandeja de mensajes de clientes">
      {!isMobile && (
        <button
          type="button"
          className={styles.resizeHandle}
          aria-label="Cambiar ancho de la bandeja"
          title="Arrastra para cambiar el ancho"
          onPointerDown={beginResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
        />
      )}
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          {isMobile && inbox.mobilePane === "thread" && (
            <button type="button" className={styles.mobileReturnButton} onClick={() => inbox.setMobilePane("list")}>
              <ArrowLeft size={16} aria-hidden="true" /> Bandeja
            </button>
          )}
          <div className={styles.headerTitleGroup}>
            <div className={styles.headerTitleRow}>
              <MessageCircle size={17} aria-hidden="true" />
              <strong className={styles.headerTitle}>{activeConversation && threadVisible ? getConversationPrimaryLabel(activeConversation) : "Mensajes de clientes"}</strong>
              {inbox.counts.pending > 0 && <span className={`${styles.countBadge} ${styles.countBadgeWarning}`}>{inbox.counts.pending} pendientes</span>}
            </div>
            <div className={styles.statusLine}>
              <PollingLabel state={inbox.pollingState} />
              {channelPresentation && <StatusPill label={channelPresentation.label} tone={channelPresentation.tone} />}
              {inbox.transportKind === "simulated" && <StatusPill label="Vista de prueba" tone="warning" />}
            </div>
          </div>
        </div>
        <div className={styles.headerActions}>
          {props.onOpenSettings && inbox.canConfigure && (
            <button type="button" className={styles.iconBtn} onClick={props.onOpenSettings} aria-label="Abrir configuración de mensajes" title="Configuración">
              <Settings2 size={17} aria-hidden="true" />
            </button>
          )}
          <button type="button" className={styles.iconBtn} onClick={inbox.retryNow} aria-label="Actualizar conversaciones" title="Actualizar">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button type="button" className={styles.iconBtn} onClick={closeOrCollapse} aria-label={isMobile ? "Salir de mensajes" : "Contraer bandeja"} title={isMobile ? "Volver a la aplicación" : "Contraer"}>
            {isMobile ? <X size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
          </button>
        </div>
      </header>

      {inbox.pollingError && (
        <div className={`${styles.strip} ${styles.stripWarning}`} role="status">
          <span className={styles.stripContent}><AlertCircle size={15} aria-hidden="true" />{inbox.pollingError}</span>
          <button className={styles.compactBtn} type="button" onClick={inbox.retryNow}>Reintentar</button>
        </div>
      )}

      <div className={styles.body}>
        {listVisible && (
          <section className={`${styles.listPane} ${threadVisible && isMobile ? styles.hiddenPane : ""}`} aria-label="Lista de conversaciones">
            <div className={styles.listFilters}>
              <div className={styles.filterRow} role="tablist" aria-label="Filtrar conversaciones por estado">
                {([
                  ["all", "Todas"], ["pending_reply", "Pendientes"], ["open", "Abiertas"], ["resolved", "Resueltas"],
                ] as const).map(([status, label]) => (
                  <button
                    key={status}
                    type="button"
                    role="tab"
                    aria-selected={inbox.statusFilter === status}
                    className={`${styles.filterTab} ${inbox.statusFilter === status ? styles.filterTabActive : ""}`}
                    onClick={() => inbox.setStatusFilter(status)}
                  >{label}</button>
                ))}
              </div>
              <div className={styles.filterRow}>
                <div className={styles.searchRow} role="search">
                  <label className={styles.searchBox}>
                    <Search size={15} aria-hidden="true" />
                    <span className={styles.srOnly}>Buscar en conversaciones</span>
                    <input className={styles.searchInput} value={inbox.searchQuery} onChange={(event) => inbox.setSearchQuery(event.target.value)} placeholder="Nombre, teléfono o mensaje" maxLength={120} />
                  </label>
                </div>
                <label className={styles.srOnly} htmlFor="customer-messaging-assigned-filter">Responsable</label>
                <select id="customer-messaging-assigned-filter" className={styles.assigneeSelect} value={inbox.assignedFilter} onChange={(event) => inbox.setAssignedFilter(event.target.value as "all" | "me" | "unassigned")}>
                  <option value="all">Cualquier responsable</option>
                  <option value="me">Asignadas a mí</option>
                  <option value="unassigned">Sin asignar</option>
                </select>
              </div>
            </div>
            <div className={styles.listScroll} aria-live="polite">
              {!inbox.canRead ? (
                <div className={styles.emptyState}><UserRoundX size={24} aria-hidden="true" /><strong>Sin permiso para leer mensajes</strong><span>Solicita el permiso de lectura de mensajería al administrador.</span></div>
              ) : inbox.listLoading && inbox.conversations.length === 0 ? (
                <div className={styles.emptyState}><LoaderCircle className={styles.spin} size={22} aria-hidden="true" /><span>Cargando conversaciones…</span></div>
              ) : inbox.listError ? (
                <div className={styles.emptyState}><AlertCircle size={22} aria-hidden="true" /><strong>No se pudo cargar la bandeja</strong><span>{inbox.listError}</span><button className={styles.compactBtn} type="button" onClick={inbox.retryNow}>Reintentar</button></div>
              ) : inbox.conversations.length === 0 ? (
                <div className={styles.emptyState}><MessageCircle size={24} aria-hidden="true" /><strong>No hay conversaciones aquí</strong><span>Cuando lleguen mensajes aparecerán en esta lista.</span></div>
              ) : (
                <>
                  {inbox.conversations.map((conversation) => (
                    <ConversationRow key={conversation.id} conversation={conversation} selected={conversation.id === inbox.selectedConversationId} onSelect={() => { inbox.selectConversation(conversation.id); if (isMobile) inbox.setMobilePane("thread"); }} />
                  ))}
                  {inbox.listNextCursor && <div className={styles.loadMoreWrap}><button className={styles.compactBtn} type="button" onClick={inbox.loadMoreConversations} disabled={inbox.loadingMoreList}>{inbox.loadingMoreList ? "Cargando…" : "Cargar más"}</button></div>}
                </>
              )}
            </div>
          </section>
        )}

        {threadVisible && (
          <section className={`${styles.threadPane} ${!activeConversation ? styles.threadEmpty : ""} ${listVisible && isMobile ? styles.hiddenPane : ""}`} aria-label="Hilo de conversación">
            {!activeConversation ? (
              <div className={styles.emptyState}><MessageCircle size={26} aria-hidden="true" /><strong>Elige una conversación</strong><span>Selecciona un mensaje para ver el historial y responder.</span></div>
            ) : (
              <>
                <div className={styles.threadSubHeader}>
                  <div className={styles.threadNavRow}>
                    {!isMobile && (
                      <button type="button" className={styles.backToListBtn} onClick={() => inbox.selectConversation(null)}>
                        <ChevronDown size={14} aria-hidden="true" /> Bandeja
                      </button>
                    )}
                    <div className={styles.threadContact}>
                      <span className={styles.threadContactName}>{getConversationPrimaryLabel(activeConversation)}</span>
                      <span className={styles.threadContactPhone}>{activeConversation.contactPhoneRaw || activeConversation.contactPhoneNormalized}</span>
                    </div>
                    {activeConversation.unreadCount > 0 && inbox.canSend && <button className={styles.compactBtn} type="button" onClick={inbox.markAsRead} disabled={isBusy}><CheckCheck size={14} aria-hidden="true" />Marcar leída</button>}
                    {inbox.canSend && <button className={styles.iconBtn} type="button" aria-label="Más acciones" title="Más acciones" onClick={() => inbox.setConversationStatus(activeConversation.status === "resolved" ? "open" : "resolved")} disabled={isBusy}>{activeConversation.status === "resolved" ? <MoreHorizontal size={17} /> : <Check size={17} />}</button>}
                  </div>
                  <div className={styles.threadToolbar}>
                    <StatusPill label={getConversationStatusPresentation(activeConversation.status).label} tone={getConversationStatusPresentation(activeConversation.status).tone} />
                    <label className={styles.srOnly} htmlFor="conversation-assignee">Responsable de la conversación</label>
                    <select id="conversation-assignee" className={styles.assigneeSelect} value={activeConversation.assignedUserId ?? ""} onChange={(event) => inbox.assignConversation(event.target.value ? Number(event.target.value) : null)} disabled={!inbox.canSend || isBusy}>
                      <option value="">Sin asignar</option>
                      <option value={props.actorId}>{props.actorDisplayName} (yo)</option>
                      {activeConversation.assignedUserId !== null && activeConversation.assignedUserId !== props.actorId && <option value={activeConversation.assignedUserId}>{activeConversation.assignedDisplayName ?? `Usuario ${activeConversation.assignedUserId}`}</option>}
                    </select>
                    {activeConversation.assignedUserId === null ? (
                      <button className={styles.compactBtn} type="button" onClick={() => inbox.assignConversation(props.actorId)} disabled={!inbox.canSend || isBusy}><UserRoundCheck size={14} aria-hidden="true" />Asignarme</button>
                    ) : (
                      <span className={styles.mutedNotice}><UserRound size={13} aria-hidden="true" />{activeConversation.assignedDisplayName ?? "Responsable asignado"}</span>
                    )}
                  </div>
                </div>

                <section className={styles.identitySection} aria-label="Identidad del cliente">
                  <div className={styles.identityHeader}>
                    <div className={styles.identityHeading}>
                      <strong>{identityPresentation?.label}</strong>
                      <span>{identityPresentation?.description}</span>
                    </div>
                    <StatusPill label={`${activeConversation.candidates.length} coincidencia${activeConversation.candidates.length === 1 ? "" : "s"}`} tone={activeConversation.candidates.length > 1 ? "warning" : "default"} />
                  </div>
                  {activeConversation.identityStatus !== "confirmed" && activeConversation.candidates.length > 0 && (
                    <div className={styles.candidateList}>
                      {activeConversation.candidates.map((candidate) => (
                        <div className={styles.candidateCard} key={candidate.customerId}>
                          <div className={styles.candidateInfo}>
                            <strong>{candidate.displayName}</strong>
                            <small>{candidate.phone}{candidate.openOrdersCount > 0 ? ` · ${candidate.openOrdersCount} órdenes abiertas` : ""}</small>
                          </div>
                          {inbox.canOpenCustomers && inbox.canSend ? (
                            <button className={`${styles.compactBtn} ${styles.compactBtnPrimary}`} type="button" onClick={() => inbox.confirmCustomer(candidate.customerId)} disabled={isBusy}>
                              <UserRoundCheck size={14} aria-hidden="true" />Confirmar
                            </button>
                          ) : <span className={styles.mutedNotice}>Sin permiso para vincular</span>}
                        </div>
                      ))}
                      <p className={styles.mutedNotice}>Salvacel no vincula el perfil por sí solo. Confirma con el cliente antes de elegir.</p>
                    </div>
                  )}
                  {activeConversation.identityStatus === "confirmed" && activeConversation.customerId !== null && inbox.canOpenCustomers && (
                    <button className={styles.compactBtn} type="button" onClick={() => props.onOpenCustomer(activeConversation.customerId!)}>
                      <ExternalLink size={14} aria-hidden="true" />Abrir perfil de cliente
                    </button>
                  )}
                  {inbox.authorizedOrders.length > 0 && (
                    <div className={styles.ordersStrip}>
                      <strong className={styles.mutedNotice}>Órdenes autorizadas del perfil confirmado</strong>
                      {inbox.authorizedOrders.map((order) => (
                        <article key={order.orderId} className={`${styles.orderCard} ${inbox.draft?.selectedOrderId === order.orderId ? styles.orderCardSelected : ""}`}>
                          <div className={styles.orderCardTop}>
                            <span className={styles.orderFolio}>{order.folio} · {order.brand} {order.model}</span>
                            <StatusPill label={getOrderStatusLabel(order.status)} />
                          </div>
                          <div className={styles.orderDetail}>{order.repairSummary}</div>
                          <div className={styles.orderAmounts}>
                            <span>Total {formatMoneyFromCents(order.publicTotalCents, order.currency)}</span>
                            <span>Saldo {formatMoneyFromCents(order.dueCents, order.currency)}</span>
                            {order.promisedDate && <span>Entrega {order.promisedDate}</span>}
                          </div>
                          <div className={styles.orderActions}>
                            {inbox.canOpenOrders && <button className={styles.compactBtn} type="button" onClick={() => props.onOpenOrder(order.orderId)}><ExternalLink size={13} aria-hidden="true" />Abrir</button>}
                            {inbox.canSend && <button className={styles.compactBtn} type="button" onClick={() => inbox.setSelectedOrderId(inbox.draft?.selectedOrderId === order.orderId ? null : order.orderId)} disabled={isBusy}>{inbox.draft?.selectedOrderId === order.orderId ? "Quitar contexto" : "Usar en propuesta"}</button>}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>

                {inbox.actionNotice && (
                  <div className={`${styles.strip} ${styles[`strip${inbox.actionNotice.tone[0]!.toUpperCase()}${inbox.actionNotice.tone.slice(1)}`] ?? styles.stripDefault}`} role={inbox.actionNotice.tone === "danger" ? "alert" : "status"}>
                    <span className={styles.stripContent}>{inbox.actionNotice.tone === "success" ? <Check size={15} /> : inbox.actionNotice.tone === "danger" ? <AlertCircle size={15} /> : <CircleHelp size={15} />}{inbox.actionNotice.message}</span>
                    <button type="button" className={styles.iconBtn} aria-label="Cerrar aviso" onClick={inbox.clearActionNotice}><X size={15} /></button>
                  </div>
                )}
                {inbox.proposalsPausedNotice && <div className={`${styles.strip} ${styles.stripWarning}`} role="status"><span className={styles.stripContent}><AlertCircle size={15} />{inbox.proposalsPausedNotice}</span></div>}
                {inbox.threadError && <div className={`${styles.strip} ${styles.stripDanger}`} role="alert"><span className={styles.stripContent}><AlertCircle size={15} />{inbox.threadError}</span><button className={styles.compactBtn} type="button" onClick={inbox.retryNow}>Reintentar</button></div>}

                <div className={styles.messagesScroll} ref={scrollRef} aria-live="polite" aria-label="Mensajes de la conversación">
                  {inbox.messagesNextCursor && <div className={styles.olderBtnWrap}><button className={styles.compactBtn} type="button" onClick={inbox.loadOlderMessages} disabled={inbox.loadingOlderMessages}>{inbox.loadingOlderMessages ? "Cargando…" : "Ver mensajes anteriores"}</button></div>}
                  {inbox.threadLoading && inbox.messages.length === 0 ? <div className={styles.emptyState}><LoaderCircle className={styles.spin} size={20} />Cargando mensajes…</div> : inbox.messages.length === 0 ? <div className={styles.emptyState}><span>Aún no hay mensajes en esta conversación.</span></div> : inbox.messages.map((message) => <MessageBubble key={message.id} message={message} />)}
                  {inbox.activeProposal && proposalPresentation && (
                    <section className={styles.proposalBox} aria-label="Estado de la propuesta">
                      <div className={styles.proposalHeader}>
                        <strong>Propuesta del asistente</strong>
                        <StatusPill label={proposalPresentation.label} tone={proposalPresentation.tone} />
                      </div>
                      {inbox.activeProposal.explanation && <p className={styles.proposalExplanation}>{inbox.activeProposal.explanation}</p>}
                      {inbox.activeProposal.doubts.length > 0 && <ul className={styles.doubtsList}>{inbox.activeProposal.doubts.map((doubt, index) => <li key={`${index}-${doubt}`}>{doubt}</li>)}</ul>}
                      {inbox.activeProposal.status === "failed" && inbox.activeProposal.errorMessage && <p className={styles.deliveryErrorText}>{inbox.activeProposal.errorMessage}</p>}
                    </section>
                  )}
                  {inbox.messages.length > 0 && !latestInbound && <div className={styles.mutedNotice}><Clock3 size={13} />No hay mensaje reciente del cliente para responder.</div>}
                </div>

                <div className={styles.composerDock}>
                  {inbox.draft?.staleReason && (
                    <div className={styles.staleCard} role="alert"><strong>Llegó actividad nueva</strong><span>{inbox.draft.staleReason}</span><button className={styles.compactBtn} type="button" onClick={inbox.acknowledgeStaleOrConflict}>Revisé la conversación</button></div>
                  )}
                  {inbox.draft?.conflictNotice && (
                    <div className={styles.conflictCard} role="alert"><strong>Revisa antes de continuar</strong><span>{inbox.draft.conflictNotice}</span><button className={styles.compactBtn} type="button" onClick={inbox.acknowledgeStaleOrConflict}>Confirmar revisión</button></div>
                  )}
                  {inbox.hasFreshProposalWhileHumanEdited && (
                    <div className={styles.stripContent} role="status"><span>Hay una nueva propuesta; tu edición se conserva.</span><button className={styles.compactBtn} type="button" onClick={inbox.applyLatestProposalToDraft}>Ver nueva propuesta</button></div>
                  )}
                  {inbox.activeProposal?.status === "analyzing" && <div className={styles.mutedNotice}><LoaderCircle className={styles.spin} size={14} />La IA está preparando una propuesta. También puedes responder manualmente.</div>}
                  {inbox.draft?.mode === "assisted" && inbox.draft.sourceProposalId && <div className={styles.proposalHeader}><span className={styles.mutedNotice}>Borrador asistido · revisa y edita antes de enviar</span><button type="button" className={styles.compactBtn} onClick={inbox.switchToManualMode}>Pasar a manual</button></div>}
                  <label className={styles.srOnly} htmlFor="customer-message-draft">Respuesta para {activeConversation.contactDisplayName || activeConversation.contactPhoneRaw}</label>
                  <textarea
                    id="customer-message-draft"
                    ref={composerRef}
                    className={styles.composerTextarea}
                    value={inbox.draft?.text ?? ""}
                    onChange={(event) => inbox.setDraftText(event.target.value)}
                    maxLength={MESSAGING_LIMITS.maxMessageText}
                    placeholder="Escribe una respuesta o prepara una propuesta…"
                    disabled={!inbox.canSend || isBusy || activeConversation.status === "resolved"}
                  />
                  <div className={styles.recipientBar}>
                    <span>Destinatario visible: <strong>{activeConversation.contactPhoneRaw || activeConversation.contactPhoneNormalized || "Sin teléfono"}</strong></span>
                    <span>{(inbox.draft?.text.length ?? 0)} / {MESSAGING_LIMITS.maxMessageText}</span>
                  </div>
                  {inbox.draft?.guidanceText !== undefined && (
                    <div className={styles.guidanceRow}>
                      <label className={styles.srOnly} htmlFor="customer-ai-guidance">Indicaciones para la propuesta</label>
                      <input id="customer-ai-guidance" className={styles.guidanceInput} value={inbox.draft.guidanceText} onChange={(event) => inbox.setDraftGuidance(event.target.value)} placeholder="Indicaciones opcionales para la IA" maxLength={500} disabled={!inbox.canSend || isBusy} />
                    </div>
                  )}
                  {inbox.canTeach && props.onTeachRule && latestInbound && (
                    <button className={styles.compactBtn} type="button" onClick={() => props.onTeachRule?.({ conversationId: activeConversation.id, customerId: activeConversation.customerId, lastCustomerMessage: latestInbound.bodyText, currentDraftText: inbox.draft?.text ?? "", proposalId: inbox.activeProposal?.id ?? null })}>
                      Enseñar una regla a partir de este caso
                    </button>
                  )}
                  <div className={styles.actionRow}>
                    <button className={styles.compactBtn} type="button" onClick={() => inbox.requestProposalAction(readyProposal ? "regenerate" : "generate")} disabled={!inbox.canSend || isBusy || !latestInbound || activeConversation.status === "resolved"}>
                      {proposalBusy ? <LoaderCircle className={styles.spin} size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
                      {readyProposal ? "Regenerar propuesta" : "Generar propuesta"}
                    </button>
                    {inbox.activeProposal && inbox.activeProposal.status !== "discarded" && inbox.activeProposal.status !== "approved" && (
                      <button className={`${styles.compactBtn} ${styles.compactBtnDanger}`} type="button" onClick={() => inbox.requestProposalAction("discard")} disabled={!inbox.canSend || isBusy}>Descartar propuesta</button>
                    )}
                    <button className={`${styles.compactBtn} ${styles.compactBtnPrimary}`} type="button" onClick={inbox.approveAndSend} disabled={!inbox.canSend || isBusy || !inbox.draft?.text.trim() || activeConversation.status === "resolved" || Boolean(inbox.draft?.conflictRequiresReview)}>
                      {inbox.sending ? <LoaderCircle className={styles.spin} size={14} /> : <Send size={14} aria-hidden="true" />}
                      Aceptar y enviar
                    </button>
                    <button className={styles.iconBtn} type="button" onClick={() => inbox.setConversationStatus(activeConversation.status === "resolved" ? "open" : "resolved")} disabled={!inbox.canSend || isBusy} aria-label={activeConversation.status === "resolved" ? "Reabrir conversación" : "Resolver conversación"} title={activeConversation.status === "resolved" ? "Reabrir" : "Resolver"}>
                      {activeConversation.status === "resolved" ? <ChevronDown size={16} /> : <Check size={16} />}
                    </button>
                  </div>
                  {!inbox.canSend && <span className={styles.mutedNotice}>Tienes acceso de lectura; solicita permiso de envío para responder.</span>}
                  {activeConversation.status === "resolved" && <span className={styles.mutedNotice}>Esta conversación está resuelta. Reábrela para responder.</span>}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}

export default CustomerMessagingInbox;
