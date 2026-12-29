"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircle } from "lucide-react";
import type { MessagingConfigSnapshot } from "@/shared/customer-messaging/contracts";
import { INBOX_DEFAULT_WIDTH } from "./inbox/draft-store";
import { CustomerMessagingInbox } from "./inbox/customer-messaging-inbox";
import type { InboxCounts, TeachRuleContext } from "./inbox/types";
import { customerMessagingSettingsApi } from "./settings/api-client";
import styles from "./inbox/inbox.module.css";

type Props = {
  actorId: number;
  actorDisplayName: string;
  actorPermissions: readonly string[];
  onOpenOrder: (orderId: number) => void;
  onOpenCustomer: (customerId: number) => void;
  onOpenSettings: () => void;
  onTeachRule: (context: TeachRuleContext) => void;
  onPendingCountChange?: (counts: InboxCounts) => void;
  onPreferenceError?: (message: string) => void;
};

export function CustomerMessagingDock(props: Props) {
  const { onPreferenceError, onPendingCountChange } = props;
  const [mode, setMode] = useState<"docked" | "mobile">("docked");
  const [open, setOpen] = useState(true);
  const [width, setWidth] = useState<number | undefined>();
  const [defaultFilter, setDefaultFilter] = useState<"all" | "open" | "pending_reply" | "resolved">("all");
  const [counts, setCounts] = useState<InboxCounts>({ pending: 0, unread: 0 });
  const widthSaveTimer = useRef<number | null>(null);
  const openChangedByOperator = useRef(false);
  const widthChangedByOperator = useRef(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const syncMode = () => setMode(media.matches ? "mobile" : "docked");
    syncMode();
    media.addEventListener("change", syncMode);
    return () => media.removeEventListener("change", syncMode);
  }, []);

  useEffect(() => {
    let current = true;
    openChangedByOperator.current = false;
    widthChangedByOperator.current = false;
    void customerMessagingSettingsApi.snapshot().then((snapshot: MessagingConfigSnapshot) => {
      if (!current) return;
      if (!openChangedByOperator.current) setOpen(snapshot.operatorPrefs.panelOpen);
      if (!widthChangedByOperator.current) setWidth(snapshot.operatorPrefs.panelWidth);
      setDefaultFilter(snapshot.operatorPrefs.defaultFilter);
    }).catch(() => {
      // Use safe defaults while the manual inbox remains available if preferences fail to load.
    });
    return () => {
      current = false;
      if (widthSaveTimer.current !== null) window.clearTimeout(widthSaveTimer.current);
    };
  }, [props.actorId]);

  useEffect(() => {
    const property = "--customer-messaging-dock-width";
    const root = document.documentElement;
    if (mode !== "docked" || !open) {
      root.style.removeProperty(property);
      return;
    }

    const value = `${width ?? INBOX_DEFAULT_WIDTH}px`;
    root.style.setProperty(property, value);
    return () => {
      if (root.style.getPropertyValue(property) === value) {
        root.style.removeProperty(property);
      }
    };
  }, [mode, open, width]);

  const savePanelOpen = useCallback((nextOpen: boolean) => {
    openChangedByOperator.current = true;
    setOpen(nextOpen);
    void customerMessagingSettingsApi.updatePrefs({ panelOpen: nextOpen }).catch((error: unknown) => {
      onPreferenceError?.(error instanceof Error ? error.message : "No se pudo guardar la preferencia del panel.");
    });
  }, [onPreferenceError]);

  const savePanelWidth = useCallback((nextWidth: number) => {
    widthChangedByOperator.current = true;
    setWidth(nextWidth);
    if (widthSaveTimer.current !== null) window.clearTimeout(widthSaveTimer.current);
    widthSaveTimer.current = window.setTimeout(() => {
      void customerMessagingSettingsApi.updatePrefs({ panelWidth: nextWidth }).catch((error: unknown) => {
        onPreferenceError?.(error instanceof Error ? error.message : "No se pudo guardar el ancho del panel.");
      });
    }, 450);
  }, [onPreferenceError]);

  const reportCounts = useCallback((next: InboxCounts) => {
    setCounts(next);
    onPendingCountChange?.(next);
  }, [onPendingCountChange]);

  if (mode === "mobile" && !open) {
    return (
      <button
        type="button"
        className={styles.mobileLauncher}
        onClick={() => savePanelOpen(true)}
        aria-label={`Abrir mensajes de clientes${counts.pending + counts.unread > 0 ? `, ${counts.pending + counts.unread} pendientes` : ""}`}
      >
        <MessageCircle size={20} aria-hidden="true" />
        {counts.pending + counts.unread > 0 && <span>{counts.pending + counts.unread}</span>}
      </button>
    );
  }

  return (
    <CustomerMessagingInbox
      actorId={props.actorId}
      actorDisplayName={props.actorDisplayName}
      actorPermissions={props.actorPermissions}
      mode={mode}
      open={open}
      width={width}
      defaultFilter={defaultFilter}
      onToggleOpen={savePanelOpen}
      onCloseMobile={() => savePanelOpen(false)}
      onWidthChange={savePanelWidth}
      onOpenOrder={props.onOpenOrder}
      onOpenCustomer={props.onOpenCustomer}
      onOpenSettings={props.onOpenSettings}
      onTeachRule={props.onTeachRule}
      onPendingCountChange={reportCounts}
    />
  );
}
