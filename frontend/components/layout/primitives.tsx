'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ClipboardList, X } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { type Status, statusLabels } from '@/frontend/types';
import { methods } from '@/lib/format';

export function Modal({
  title,
  eyebrow,
  close,
  children,
  sheet = false,
}: {
  title: string;
  eyebrow?: string;
  close: () => void;
  children?: ReactNode;
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<Element | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    returnFocus.current = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (returnFocus.current instanceof HTMLElement) {
        returnFocus.current.focus();
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={sheet ? 'dialog sheet' : 'dialog'}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const dialog = event.currentTarget;
        const focusable = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])'
          )
        ).filter((element) => element.getClientRects().length > 0);

        const first = focusable[0];
        const last = focusable.at(-1);
        if (!first || !last) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div className="dialog-head">
        <div>
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h2>{title}</h2>
        </div>
        <button className="icon-button" aria-label="Cerrar" onClick={close}>
          <X size={21} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Badge({ status }: { status: Status }) {
  return <span className={'sc-badge ' + status}>{statusLabels[status]}</span>;
}

export function Field({
  label,
  children,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <label className={'field ' + (wide ? 'wide' : '')}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Method({
  value,
  onChange,
  options = Object.entries(methods).map(([key, label]) => ({ key, label })),
}: {
  value: string;
  onChange: (s: string) => void;
  options?: { key: string; label: string }[];
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((item) => (
        <option key={item.key} value={item.key}>
          {item.label}
        </option>
      ))}
    </select>
  );
}

export function Empty({
  title,
  description,
  action,
  icon: Icon = ClipboardList,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  icon?: typeof ClipboardList;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={29} />
      </div>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}

export function LoadingSkeleton() {
  return (
    <div className="loading-skeleton" aria-label="Cargando taller" aria-busy="true">
      <div className="stat-grid">
        {[1, 2, 3].map((key) => (
          <div className="stat-card" key={key}>
            <Skeleton className="skeleton-icon" />
            <div>
              <Skeleton className="skeleton-line skeleton-line-short" />
              <Skeleton className="skeleton-line skeleton-value" />
            </div>
            <Skeleton className="skeleton-line skeleton-note" />
          </div>
        ))}
      </div>
      <section className="panel">
        <div className="panel-tools">
          <Skeleton className="skeleton-search" />
          <Skeleton className="skeleton-tab" />
        </div>
        <div className="skeleton-rows">
          {[1, 2, 3, 4, 5].map((key) => (
            <div className="skeleton-row" key={key}>
              <Skeleton />
              <Skeleton />
              <Skeleton />
              <Skeleton />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
