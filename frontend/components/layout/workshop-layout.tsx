'use client';

import { useState, type ReactNode } from 'react';
import { Accordion } from '@heroui/react';
import {
  AlertCircle,
  ChevronDown,
  LogOut,
  Plus,
  RefreshCw,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { type Settings } from '@/frontend/types';
import { type View } from '@/frontend/ui';
import {
  DESKTOP_NAV_GROUPS,
  MOBILE_PRIMARY_VIEWS,
  QUICK_ACCESS_VIEWS,
} from '@/components/layout/navigation-config';

export type NavItem = { id: View; label: string; icon: LucideIcon };

function navGroupForView(view: View) {
  return DESKTOP_NAV_GROUPS.find((group) => group.views.includes(view))?.id || 'workshop';
}

export function WorkshopLayout({
  appLogo,
  visibleNav,
  view,
  navigate,
  ordersCount,
  settings,
  sessionName,
  sessionRole,
  onLogout,
  title,
  subtitle,
  loading,
  busy,
  refresh,
  newRecord,
  error,
  body,
  toast,
  overlays,
  operationsRibbon,
}: {
  appLogo: string;
  visibleNav: readonly NavItem[];
  view: View;
  navigate: (value: View) => void;
  ordersCount: number;
  settings?: Settings;
  sessionName?: string;
  sessionRole?: string;
  onLogout?: () => void;
  title: string;
  subtitle: string;
  loading: boolean;
  busy: boolean;
  refresh: () => void;
  newRecord?: () => void;
  error: string;
  body: ReactNode;
  toast?: ReactNode;
  overlays?: ReactNode;
  operationsRibbon?: ReactNode;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreNav = visibleNav.filter(
    (item) =>
      item.id !== 'inventory' &&
      !MOBILE_PRIMARY_VIEWS.includes(item.id as (typeof MOBILE_PRIMARY_VIEWS)[number])
  );
  const primaryNav = MOBILE_PRIMARY_VIEWS
    .map((id) => visibleNav.find((item) => item.id === id))
    .filter((item): item is NavItem => !!item);
  const visibleDesktopGroups = DESKTOP_NAV_GROUPS
    .map((group) => ({
      ...group,
      items: group.views
        .map((viewId) => visibleNav.find((item) => item.id === viewId))
        .filter((item): item is NavItem => item !== undefined),
    }))
    .filter((group) => group.items.length > 0);
  const standaloneFinance = visibleNav.find((item) => item.id === 'finance');
  const activeNavGroup = navGroupForView(view);

  const renderNavItem = ({ id, label, icon: Icon }: NavItem, extraClass = '') => (
    <button
      key={id}
      className={'nav-item' + (view === id ? ' active' : '') + extraClass}
      onClick={() => navigate(id)}
      aria-current={view === id ? 'page' : undefined}
    >
      <Icon size={20} />
      <span>{label}</span>
      {id === 'orders' && ordersCount > 0 && <span className="nav-count">{ordersCount}</span>}
    </button>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo-frame">
            <img className="brand-logo" src={appLogo} alt="Logotipo de Salvacel" />
          </div>
        </div>
        <p className="nav-caption">ACCESO RÁPIDO</p>
        <nav
          className="desktop-nav"
          aria-label="Módulos"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setMoreOpen(false);
          }}
        >
          {QUICK_ACCESS_VIEWS.map((id) => {
            const item = visibleNav.find((navItem) => navItem.id === id);
            return item ? renderNavItem(item, ' nav-item-pos') : null;
          })}
          <p className="nav-caption nav-caption-groups">MÓDULOS</p>
          {standaloneFinance && renderNavItem(standaloneFinance, ' nav-item-finance')}
          <Accordion
            key={activeNavGroup}
            className="sidebar-groups"
            defaultExpandedKeys={[activeNavGroup]}
            allowsMultipleExpanded={false}
          >
            {visibleDesktopGroups.map((group) => {
              const Icon = group.icon;
              return (
                <Accordion.Item key={group.id} id={group.id} className="sidebar-group">
                  <Accordion.Heading>
                    <Accordion.Trigger className="sidebar-group-trigger">
                      <span className="sidebar-group-label">
                        <Icon size={16} />
                        <span>
                          <strong>{group.label}</strong>
                          <small>{group.description}</small>
                        </span>
                      </span>
                      <Accordion.Indicator>
                        <ChevronDown size={16} />
                      </Accordion.Indicator>
                    </Accordion.Trigger>
                  </Accordion.Heading>
                  <Accordion.Panel>
                    <Accordion.Body className="sidebar-group-items">
                      {group.items.map((item) => renderNavItem(item))}
                    </Accordion.Body>
                  </Accordion.Panel>
                </Accordion.Item>
              );
            })}
          </Accordion>
        </nav>

        <nav
          className="mobile-nav"
          aria-label="Principal"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setMoreOpen(false);
          }}
        >
          {primaryNav.map((item) => renderNavItem(item, ' mobile-primary'))}
          <div className="mobile-more">
            <button
              className={'mobile-more-trigger' + (moreNav.some((item) => item.id === view) ? ' active' : '')}
              type="button"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen(!moreOpen)}
            >
              <span aria-hidden="true">•••</span>
              <span>Más</span>
            </button>
            {moreOpen && (
              <div className="mobile-more-menu" role="menu" aria-label="Más módulos">
                {moreNav.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitem"
                    aria-current={view === id ? 'page' : undefined}
                    onClick={() => {
                      navigate(id);
                      setMoreOpen(false);
                    }}
                  >
                    <Icon size={18} />
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-account">
            <span className="sidebar-account-avatar">
              <UserRound size={17} />
            </span>
            <div className="sidebar-account-meta">
              <strong title={sessionName || 'Cuenta'}>{sessionName || 'Cuenta'}</strong>
              <span>{sessionRole || 'Usuario del taller'}</span>
            </div>
            {onLogout && (
              <button
                type="button"
                className="sidebar-account-logout"
                onClick={onLogout}
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
              >
                <LogOut size={17} />
              </button>
            )}
          </div>
        </div>
      </aside>

      <div className="workspace">
        {operationsRibbon}
        <main className={operationsRibbon ? 'main-with-operations-ribbon' : undefined}>
          <div className="page-heading">
            <div>
              <p className="eyebrow">
                {view === 'settings' ? 'TU TALLER' : view === 'pos' ? 'VENTAS' : 'MESA DE TRABAJO'}
              </p>
              <h1>{title}</h1>
              <p className="subtitle">{subtitle}</p>
            </div>
            <div className="heading-actions">
              <button
                className="icon-button refresh"
                aria-label="Actualizar datos"
                disabled={loading || busy}
                onClick={refresh}
              >
                <RefreshCw size={18} />
              </button>
              {newRecord && (
                <button className="sc-button primary" disabled={loading} onClick={newRecord}>
                  <Plus size={18} />
                  {view === 'quotes'
                    ? 'Nuevo presupuesto'
                    : view === 'customers'
                      ? 'Nueva recepción'
                      : 'Nueva orden'}
                </button>
              )}
            </div>
          </div>

          {error && (
            <div className="sc-alert" role="alert">
              <AlertCircle size={19} />
              <span>{error}</span>
              <button onClick={refresh}>Actualizar</button>
            </div>
          )}

          {body}
        </main>

        <footer className="workspace-foot">
          <span>{settings?.workshopName || 'Salvacel'} · Gestión del taller</span>
          <span>{settings?.city || 'Mexicali, Baja California'}</span>
        </footer>
      </div>

      {toast}
      {overlays}
    </div>
  );
}
