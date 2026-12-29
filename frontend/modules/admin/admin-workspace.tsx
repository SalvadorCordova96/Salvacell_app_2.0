'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { Database, WalletCards } from 'lucide-react';
import { canViewModule } from '@/lib/access';
import { FinanceWorkspace } from '@/modules/finance';
import { DatabaseWorkspace } from '@/modules/admin/database-workspace';
import type { DatabaseMutate } from '@/modules/admin/database-create';
import type { BootData, Sale } from '@/lib/types';

type Props = {
  data: BootData;
  mutate: DatabaseMutate;
  refresh: () => Promise<unknown>;
  notify: (message: string) => void;
  openOrder: (id: number) => void;
  printSale: (sale: Sale) => void;
  newOrder?: () => void;
  onAssistantMount?: (node: HTMLSpanElement | null) => void;
  permissions: readonly string[];
  assistantDraft?: Record<string, string> | null;
  clearAssistantDraft: () => void;
};

type AdminArea = 'database' | 'finance';

export function AdminWorkspace(props: Props) {
  const canDatabase = canViewModule('admin', props.permissions);
  const canFinance = canViewModule('finance', props.permissions);
  const [area, setArea] = useState<AdminArea>('database');
  const tabRefs = useRef<Record<AdminArea, HTMLButtonElement | null>>({
    database: null,
    finance: null,
  });
  const visibleArea = area === 'finance' && canFinance ? 'finance' : 'database';

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: AdminArea) {
    let next: AdminArea | null = null;
    if (event.key === 'ArrowRight') next = current === 'database' ? 'finance' : 'database';
    if (event.key === 'ArrowLeft') next = current === 'database' ? 'finance' : 'database';
    if (event.key === 'Home') next = 'database';
    if (event.key === 'End') next = 'finance';
    if (!next) return;

    event.preventDefault();
    setArea(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="admin-area-workspace">
      {canDatabase && canFinance && (
        <nav
          className="admin-area-tabs"
          role="tablist"
          aria-label="Secciones de Administración"
        >
          <button
            type="button"
            role="tab"
            id="admin-database-tab"
            ref={(node) => { tabRefs.current.database = node; }}
            aria-controls="admin-area-panel"
            aria-selected={visibleArea === 'database'}
            tabIndex={visibleArea === 'database' ? 0 : -1}
            className={visibleArea === 'database' ? 'active' : ''}
            onClick={() => setArea('database')}
            onKeyDown={(event) => onTabKeyDown(event, 'database')}
          >
            <Database size={16} />
            Base de datos
          </button>
          <button
            type="button"
            role="tab"
            id="admin-finance-tab"
            ref={(node) => { tabRefs.current.finance = node; }}
            aria-controls="admin-area-panel"
            aria-selected={visibleArea === 'finance'}
            tabIndex={visibleArea === 'finance' ? 0 : -1}
            className={visibleArea === 'finance' ? 'active' : ''}
            onClick={() => setArea('finance')}
            onKeyDown={(event) => onTabKeyDown(event, 'finance')}
          >
            <WalletCards size={16} />
            Finanzas
          </button>
        </nav>
      )}
      {canDatabase && canFinance ? (
        <div
          id="admin-area-panel"
          role="tabpanel"
          aria-labelledby={visibleArea === 'finance' ? 'admin-finance-tab' : 'admin-database-tab'}
        >
          {visibleArea === 'finance' ? (
            <FinanceWorkspace permissions={props.permissions} />
          ) : (
            <DatabaseWorkspace key={props.assistantDraft?.__openToken || 'database'} {...props} />
          )}
        </div>
      ) : canDatabase ? (
        <DatabaseWorkspace key={props.assistantDraft?.__openToken || 'database'} {...props} />
      ) : null}
    </div>
  );
}
