'use client';

import { openResponsiva } from '@/modules/orders/responsiva-print';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Search, X, CheckCircle2, Plus } from 'lucide-react';
import { configureFormatting, type BootData, type RecordData, type Status, folio } from '@/lib/types';
import { defaultPrefs, loadPrefs, savePrefs, type UiPrefs } from '@/lib/prefs';
import { configurePaymentMethods } from '@/lib/format';
import { PosView, PaymentsView } from '@/modules/pos';
import { OrdersView, PartsView, type OrderSort } from '@/modules/orders';
import { AdminWorkspace } from '@/modules/admin';
import { SupplierView, QuotesView } from '@/modules/suppliers';
import { FinanceWorkspace, SummaryView } from '@/modules/finance';
import { AccessoryInventory } from '@/modules/inventory';
import { SettingsWorkspace } from '@/modules/settings';
import { CustomerMessagingDock } from '@/modules/customer-messaging/customer-messaging-dock';
import type { TeachRuleContext } from '@/modules/customer-messaging/inbox/types';
import { CustomerProfiles } from '@/modules/customers';
import {
  HomeView,
  AuthLogin,
  OverlayHost,
  OperatorChat,
  type OperatorChatAction,
  type OperatorChatDraft,
  type PreparedVoiceDraft,
} from '@/components/layout';
import {
  MODULE_NAV,
  MODULE_SUBTITLES,
  MODULE_TITLES,
} from '@/components/layout/navigation-config';
import type { View, Mutation, Theme, PrintItem } from '@/lib/ui';
import { initialRoute, matches, Empty, LoadingSkeleton, WorkshopLayout } from '@/lib/ui';
import {
  OrderOperationsRibbon,
  type RibbonOrder,
} from '@/components/order-operations-ribbon';
import { canViewModule, hasAnyPermission } from '@/lib/access';
import {
  orderDetailSchema,
  orderPageSchema,
  type OrderDetail,
  type OrderPage,
} from '@/lib/contracts/orders';

type WorkshopSession = {
  id: number;
  username: string;
  displayName: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
};

function hasActorPermission(actor: WorkshopSession | null, ...permissions: string[]) {
  return !!actor && hasAnyPermission(actor.permissions, permissions);
}

function localDate(timezone: string) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Tijuana',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
}

export default function Taller() {
  const [data, setData] = useState<BootData | null>(null);
  const [loading, setLoading] = useState(true);
  const [locked, setLocked] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [undoStatus, setUndoStatus] = useState<{
    id: number;
    status: Status;
    revision: number;
  } | null>(null);
  const [actor, setActor] = useState<WorkshopSession | null>(null);

  const [orderPage, setOrderPage] = useState<OrderPage | null>(null);
  const [orderPageKey, setOrderPageKey] = useState('');
  const [orderPageLoading, setOrderPageLoading] = useState(false);
  const [orderPageError, setOrderPageError] = useState('');

  const [orderDetail, setOrderDetail] = useState<OrderDetail | null>(null);
  const [orderDetailLoading, setOrderDetailLoading] = useState(false);
  const [orderDetailError, setOrderDetailError] = useState('');
  const [orderDetailRetry, setOrderDetailRetry] = useState(0);

  const [transcriptionDraft, setTranscriptionDraft] = useState<{
    id: number;
    fields: Record<string, string>;
  } | null>(null);

  const hasPermission = (...permissions: string[]) => hasActorPermission(actor, ...permissions);

  const [theme, setTheme] = useState<Theme>('system');
  const [printItem, setPrintItem] = useState<PrintItem | null>(null);
  const [warrantyClaimId, setWarrantyClaimId] = useState<number | null>(null);
  const [ribbonQuotePartId, setRibbonQuotePartId] = useState<number | null>(null);
  const [prefs, setPrefs] = useState<UiPrefs>(defaultPrefs);
  const [routeReady, setRouteReady] = useState(false);

  const [view, setView] = useState<View>(
    defaultPrefs.initialView === 'data' ? 'admin' : defaultPrefs.initialView
  );
  const [orderSection, setOrderSection] = useState<'orders' | 'parts'>('orders');
  const [filter, setFilter] = useState<Status | 'todas'>(defaultPrefs.orderFilter);
  const [quoteFilter, setQuoteFilter] = useState('pendientes');
  const [query, setQuery] = useState('');
  const [orderSort, setOrderSort] = useState<OrderSort>('date');
  const [orderSortDirection, setOrderSortDirection] = useState<'asc' | 'desc'>('desc');

  const loadSequence = useRef(0);
  const voiceDraftActorId = useRef<number | null>(null);
  const lastLoadStartedAt = useRef(0);
  const [adminLauncher, setAdminLauncher] = useState<HTMLSpanElement | null>(null);

  const [editor, setEditor] = useState<{ quote: boolean; record?: RecordData } | null>(null);
  const [detail, setDetail] = useState<{ id: number; quote: boolean } | null>(null);
  const [assistantCustomerId, setAssistantCustomerId] = useState<number | null>(null);
  const [payOrder, setPayOrder] = useState<number | null>(null);
  const [partOrder, setPartOrder] = useState<number | null>(null);
  const [partEdit, setPartEdit] = useState<number | null>(null);
  const [resolutionOrderId, setResolutionOrderId] = useState<number | null>(null);
  const [warrantyOrderId, setWarrantyOrderId] = useState<number | null>(null);
  const [receptionCustomerId, setReceptionCustomerId] = useState<number | null>(null);
  const [receptionAssistantDraft, setReceptionAssistantDraft] = useState<OperatorChatDraft | null>(
    null
  );
  const [receptionVoiceDraft, setReceptionVoiceDraft] = useState<PreparedVoiceDraft | null>(null);
  const [customerAssistantDraft, setCustomerAssistantDraft] = useState<OperatorChatDraft | null>(
    null
  );
  const [posAssistantDraft, setPosAssistantDraft] = useState<OperatorChatDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [cashMode, setCashMode] = useState<'payments' | 'cash'>('payments');
  const [cashDateOverride, setCashDateOverride] = useState<string | null>(null);
  const [messagingTeachContext, setMessagingTeachContext] = useState<TeachRuleContext | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'general' | 'warranty' | 'security' | 'messaging'>('general');
  const openNewReception = useCallback(
    (customerId?: number) => {
      setReceptionCustomerId(customerId ?? receptionVoiceDraft?.customerId ?? -1);
    },
    [receptionVoiceDraft]
  );

  const detailOrderId = detail && !detail.quote ? detail.id : null;
  const activeReceptionVoiceDraft =
    receptionVoiceDraft &&
    receptionCustomerId !== null &&
    (receptionCustomerId === -1 || receptionCustomerId === receptionVoiceDraft.customerId)
      ? receptionVoiceDraft
      : null;

  const load = useCallback(async () => {
    lastLoadStartedAt.current = Date.now();
    const sequence = ++loadSequence.current;
    try {
      const authResponse = await fetch('/api/auth', { cache: 'no-store' });
      const auth = (await authResponse.json()) as {
        setupRequired?: boolean;
        user?: WorkshopSession | null;
        error?: string;
      };
      if (sequence !== loadSequence.current) return null;
      if (!authResponse.ok) throw new Error(auth.error || 'No se pudo comprobar el acceso.');
      setSetupRequired(!!auth.setupRequired);
      if (auth.setupRequired || !auth.user) {
        if (voiceDraftActorId.current !== null) setReceptionVoiceDraft(null);
        voiceDraftActorId.current = null;
        setActor(null);
        setLocked(true);
        setData(null);
        return null;
      }
      if (voiceDraftActorId.current !== auth.user.id) {
        setReceptionVoiceDraft(null);
        voiceDraftActorId.current = auth.user.id;
      }
      setActor(auth.user);
      const r = await fetch('/api/taller', { cache: 'no-store' });
      const d = (await r.json()) as BootData & { error?: string; locked?: boolean };
      if (sequence !== loadSequence.current) return null;
      if (r.status === 401 && d.locked) {
        setReceptionVoiceDraft(null);
        voiceDraftActorId.current = null;
        setActor(null);
        setLocked(true);
        return null;
      }
      if (!r.ok) throw new Error(d.error || 'No se pudieron cargar los datos.');
      configureFormatting(d.settings);
      setLocked(false);
      setData(d);
      setError('');
      return d as BootData;
    } catch (e) {
      if (sequence !== loadSequence.current) return null;
      setError(e instanceof Error ? e.message : 'No hay conexión.');
      throw e;
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, []);

  const fetchOrderPage = useCallback(
    async (append = false, cursor?: string, signal?: AbortSignal) => {
      setOrderPageLoading(true);
      try {
        const params = new URLSearchParams({
          limit: '50',
          sort: orderSort,
          direction: orderSortDirection,
          query,
        });
        if (filter !== 'todas') params.set('status', filter);
        if (cursor) params.set('cursor', cursor);
        const response = await fetch(`/api/orders?${params}`, { cache: 'no-store', signal });
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message =
            payload &&
            typeof payload === 'object' &&
            'error' in payload &&
            typeof payload.error === 'string'
              ? payload.error
              : 'No se pudieron consultar las órdenes.';
          throw new Error(message);
        }
        const parsed = orderPageSchema.safeParse(payload);
        if (!parsed.success) {
          throw new Error(
            'El servidor devolvió una lista de órdenes con un formato inesperado. Actualiza la lista e inténtalo de nuevo.'
          );
        }
        const body = parsed.data;
        setOrderPage((current) =>
          append && current ? { ...body, items: [...current.items, ...body.items] } : body
        );
        setOrderPageKey(
          JSON.stringify([
            actor?.id,
            actor?.permissions,
            filter,
            query,
            orderSort,
            orderSortDirection,
          ])
        );
        setOrderPageError('');
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setOrderPageError(
          cause instanceof Error ? cause.message : 'No se pudieron consultar las órdenes.'
        );
      } finally {
        if (!signal?.aborted) setOrderPageLoading(false);
      }
    },
    [orderSort, orderSortDirection, filter, query, actor]
  );

  useEffect(() => {
    if (
      view !== 'orders' ||
      orderSection !== 'orders' ||
      !actor ||
      locked ||
      !hasActorPermission(actor, 'orders.read', 'orders.write', 'repairs.write')
    ) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => void fetchOrderPage(false, undefined, controller.signal),
      180
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    view,
    orderSection,
    actor,
    locked,
    filter,
    query,
    orderSort,
    orderSortDirection,
    data?.orders,
    fetchOrderPage,
  ]);

  useEffect(() => {
    if (
      detailOrderId === null ||
      !actor ||
      locked ||
      !hasActorPermission(actor, 'orders.read', 'orders.write', 'repairs.write')
    ) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      setOrderDetailLoading(true);
      setOrderDetailError('');
      try {
        const response = await fetch(`/api/orders/${detailOrderId}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message =
            payload &&
            typeof payload === 'object' &&
            'error' in payload &&
            typeof payload.error === 'string'
              ? payload.error
              : 'No se pudo consultar la orden.';
          throw new Error(message);
        }
        const parsed = orderDetailSchema.safeParse(payload);
        if (!parsed.success) {
          throw new Error('El servidor devolvió un detalle de orden con un formato inesperado.');
        }
        setOrderDetail(parsed.data);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setOrderDetailError(
          cause instanceof Error ? cause.message : 'No se pudo consultar la orden.'
        );
      } finally {
        if (!controller.signal.aborted) setOrderDetailLoading(false);
      }
    })();
    return () => controller.abort();
  }, [detailOrderId, actor, locked, orderDetailRetry, data?.orders]);

  const cashDate = cashDateOverride || localDate(data?.settings.timezone || 'America/Tijuana');

  async function unlock(username: string, password: string) {
    const r = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', username, password }),
    });
    const d = (await r.json()) as { error?: string };
    if (!r.ok) throw new Error(d.error || 'No se pudo iniciar sesión.');
    setLocked(false);
    setLoading(true);
    await load();
  }

  async function signOut() {
    try {
      const response = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'logout' }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error || 'No se pudo cerrar la sesión.');
      setActor(null);
      setReceptionVoiceDraft(null);
      voiceDraftActorId.current = null;
      setData(null);
      setLocked(true);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo cerrar la sesión.');
    }
  }

  async function revealUnlock(id: number, pin: string) {
    const r = await fetch('/api/taller', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'revealUnlock', id, pin }),
    });
    const d = (await r.json()) as { id?: string; error?: string };
    if (!r.ok) throw new Error(d.error || 'No se pudo mostrar el código.');
    return d.id || '';
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load().catch(() => {});
    const savedPrefs = loadPrefs();
    const route = initialRoute();
    setPrefs(savedPrefs);
    setView(route.view);
    setOrderSection(route.orderSection);
    setFilter(route.filter);
    setQuery(route.query);
    setRouteReady(true);
    try {
      const savedTheme = localStorage.getItem('salvacel-theme');
      if (savedTheme === 'system' || savedTheme === 'light' || savedTheme === 'dark') {
        setTheme(savedTheme);
      }
    } catch {}
  }, [load]);

  useEffect(() => {
    if (data) configurePaymentMethods(data.paymentMethods);
  }, [data]);

  // Normalize a deep link after the authenticated permission set becomes available.
  useEffect(() => {
    if (!actor || canViewModule(view, actor.permissions)) return;
    if (
      view === 'admin' &&
      !canViewModule('admin', actor.permissions) &&
      canViewModule('finance', actor.permissions)
    ) {
      // `?v=admin` was the former entry point for Finance. Keep that deep link
      // useful for finance-only accounts without granting administrative access.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setView('finance');
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView('home');
    setDetail(null);
    setError('La sección solicitada no está disponible para tu cuenta.');
  }, [actor, view]);

  useEffect(() => {
    if (!actor || locked) return;
    const refreshWhenStale = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastLoadStartedAt.current < 30000) {
        return;
      }
      void load().catch(() => {});
    };
    const timer = window.setInterval(refreshWhenStale, 30000);
    window.addEventListener('focus', refreshWhenStale);
    window.addEventListener('online', refreshWhenStale);
    document.addEventListener('visibilitychange', refreshWhenStale);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenStale);
      window.removeEventListener('online', refreshWhenStale);
      document.removeEventListener('visibilitychange', refreshWhenStale);
    };
  }, [actor, locked, load]);

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      root.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    };
    apply();
    if (theme === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
  }, [theme]);

  useEffect(() => {
    if (!routeReady) return;
    savePrefs(prefs);
    document.documentElement.dataset.density = prefs.density;
    document.documentElement.dataset.fontSize = prefs.fontSize;
  }, [prefs, routeReady]);

  useEffect(() => {
    const sync = () => {
      const next = initialRoute();
      setView(next.view);
      setOrderSection(next.orderSection);
      setFilter(next.filter);
      setQuery(next.query);
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  useEffect(() => {
    if (!routeReady) return;
    const params = new URLSearchParams();
    params.set('v', view);
    if (view === 'orders') {
      params.set('f', filter);
      if (orderSection === 'parts') params.set('section', 'parts');
    }
    if (query) params.set('q', query);
    window.history.replaceState(null, '', '?' + params.toString());
  }, [view, orderSection, filter, query, routeReady]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        event.key.toLowerCase() === 'n' &&
        view !== 'settings' &&
        hasActorPermission(actor, 'orders.write')
      ) {
        event.preventDefault();
        setView('orders');
        openNewReception();
      } else if (event.key === '/') {
        event.preventDefault();
        document.querySelector<HTMLInputElement>('input[aria-label^="Buscar"]')?.focus();
      } else if (event.key === '?') {
        event.preventDefault();
        setToast('Atajos: N nueva orden · / buscar · Esc cerrar');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, actor, openNewReception]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => {
      setToast('');
      setUndoStatus(null);
    }, 4500);
    return () => clearTimeout(t);
  }, [toast]);

  async function mutate(payload: Mutation) {
    const r = await fetch('/api/taller', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = (await r.json()) as {
      id: number;
      customerId?: number;
      receptionId?: number;
      orderIds?: number[];
      transcriptionWarning?: string;
      error?: string;
    };
    if (!r.ok) {
      if (r.status === 409) void load().catch(() => {});
      throw new Error(result.error || 'No se pudo guardar.');
    }
    try {
      const refreshed = await load();
      const refreshPending = !refreshed;
      if (refreshPending) {
        setError(
          'Se guardó la operación, pero no pude actualizar la pantalla. No la repitas; recarga la vista.'
        );
      }
      return { ...result, data: refreshed || data!, refreshPending };
    } catch {
      setError(
        'Se guardó la operación, pero no pude actualizar la pantalla. No la repitas; recarga la vista.'
      );
      return { ...result, data: data!, refreshPending: true };
    }
  }

  function chooseTheme(value: Theme) {
    setTheme(value);
    try {
      localStorage.setItem('salvacel-theme', value);
    } catch {}
  }

  function print(doc: PrintItem) {
    if (doc.type === 'responsiva') {
      if (!openResponsiva(doc.order)) setError('Permite las ventanas emergentes para abrir la responsiva.');
      return;
    }
    setPrintItem(doc);
    window.setTimeout(() => window.print(), 160);
  }

  function navigate(next: View) {
    const target = next === 'parts' ? 'orders' : next;
    if (actor && !canViewModule(next, actor.permissions)) {
      setError('Tu cuenta no tiene permiso para abrir esta sección.');
      return;
    }
    setError('');
    if (next === 'parts') {
      setOrderSection('parts');
    } else if (target === 'orders') {
      setOrderSection(
        hasPermission('orders.read', 'orders.write', 'repairs.write') ? 'orders' : 'parts'
      );
    }
    if (target !== view || next === 'parts') {
      const params = new URLSearchParams({ v: target });
      if (target === 'orders') {
        params.set('f', filter);
        if (
          next === 'parts' ||
          (next === 'orders' && !hasPermission('orders.read', 'orders.write', 'repairs.write'))
        ) {
          params.set('section', 'parts');
        }
      }
      window.history.pushState(null, '', '?' + params.toString());
    }
    setView(target);
    setQuery('');
    setDetail(null);
  }

  function handleAssistantAction(action: OperatorChatAction) {
    if (action.type === 'navigate') {
      navigate(action.view);
      return;
    }
    if (action.type === 'open_order') {
      const order = data?.orders.find((item) => item.id === action.orderId);
      if (!order || !hasPermission('orders.read', 'orders.write', 'repairs.write')) {
        setError('La orden ya no está disponible o tu cuenta no tiene permiso para verla.');
        return;
      }
      setFilter('todas');
      navigate('orders');
      setDetail({ id: order.id, quote: false });
      return;
    }
    if (action.type === 'open_customer') {
      const customer = data?.customers.find((item) => item.id === action.customerId);
      if (!customer || !hasPermission('customers.read', 'customers.write')) {
        setError('El perfil ya no está disponible o tu cuenta no tiene permiso para verlo.');
        return;
      }
      setAssistantCustomerId(customer.id);
      navigate('customers');
      return;
    }
    if (action.type === 'draft_product') {
      if (!hasPermission('admin.manage')) {
        setError('Solo una cuenta administrativa puede preparar cambios al catálogo.');
        return;
      }
      setPosAssistantDraft({ ...action.draft, __openToken: String(Date.now()) });
      navigate('admin');
      return;
    }
    if (action.type === 'draft_customer') {
      if (!hasPermission('customers.write')) {
        setError('Tu cuenta no tiene permiso para preparar clientes.');
        return;
      }
      setCustomerAssistantDraft(action.draft);
      navigate('customers');
      return;
    }
    if (!hasPermission('orders.write')) {
      setError('Tu cuenta no tiene permiso para preparar recepciones.');
      return;
    }
    setReceptionAssistantDraft(action.draft);
    setReceptionVoiceDraft(null);
    setReceptionCustomerId(-1);
    navigate('orders');
  }

  function useTranscription(id: number, fields: Record<string, string>, quote: boolean) {
    if (quote && !hasPermission('quotes.write')) {
      setError('Tu cuenta no tiene permiso para preparar un presupuesto.');
      return;
    }
    if (!quote && !hasPermission('orders.write')) {
      setError('Tu cuenta no tiene permiso para preparar una orden.');
      return;
    }
    if (!quote) {
      setReceptionAssistantDraft(fields);
      setReceptionVoiceDraft(null);
      setTranscriptionDraft(null);
      setReceptionCustomerId(-1);
      navigate('orders');
      return;
    }
    setTranscriptionDraft({ id, fields });
    setReceptionAssistantDraft(null);
    setEditor({ quote });
  }

  function prepareVoiceReceptionDraft(draft: PreparedVoiceDraft) {
    if (!hasPermission('orders.write')) {
      setError('Tu cuenta no tiene permiso para preparar una recepción.');
      return;
    }
    setReceptionVoiceDraft(draft);
    setReceptionAssistantDraft(null);
    setTranscriptionDraft(null);
    setToast('Borrador de recepción listo para revisar en Nueva orden.');
  }

  function discardVoiceReceptionDraft() {
    setReceptionVoiceDraft(null);
  }

  function clearActiveVoiceReceptionDraft() {
    if (activeReceptionVoiceDraft) setReceptionVoiceDraft(null);
  }

  async function quick(payload: Mutation, message: string) {
    setBusy(true);
    try {
      const r = await mutate(payload);
      setToast(message);
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(next: string, confirmed = false) {
    if (!selected || selected.status === next) return;
    if (next === 'cancelada') {
      setResolutionOrderId(selected.id);
      return;
    }
    const previous = selected.status!;
    const payload: Mutation = {
      action: 'status',
      id: selected.id,
      revision: selected.revision,
      status: next,
    };
    if (next === 'entregada' && selected.dueCents > 0) {
      if (!confirmed) return;
      payload.allowDebt = true;
    }
    if (previous === 'entregada' || previous === 'cancelada') {
      if (!confirmed) return;
      payload.reopen = true;
    }
    const result = await quick(
      payload,
      next === 'entregada' ? 'Orden entregada' : 'Estado actualizado'
    );
    if (result) {
      const updated = result.data.orders.find((o) => o.id === selected.id);
      if (
        updated &&
        next !== 'entregada' &&
        previous !== 'entregada' &&
        previous !== 'cancelada'
      ) {
        setUndoStatus({ id: selected.id, status: previous, revision: updated.revision });
      } else {
        setUndoStatus(null);
      }
    }
  }

  async function undoStatusChange() {
    if (!undoStatus || !data) return;
    const current = data.orders.find((o) => o.id === undoStatus.id);
    if (!current) return;
    try {
      await mutate({
        action: 'status',
        id: undoStatus.id,
        revision: current.revision,
        status: undoStatus.status,
      });
      setUndoStatus(null);
      setToast('Estado revertido');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo deshacer el cambio.');
    }
  }

  async function chooseRibbonQuote(
    orderId: number,
    partRequestId: number,
    quoteId: number
  ) {
    if (!data) return;
    const part = data.partRequests.find(
      (item) => item.id === partRequestId && item.orderId === orderId
    );
    const quote = data.partQuotes.find(
      (item) => item.id === quoteId && item.partRequestId === partRequestId
    );
    if (!part || !quote) {
      setError(
        'La cotización ya no está disponible. Actualiza los datos e inténtalo de nuevo.'
      );
      return;
    }
    if (quote.availability === 'agotada') {
      setError('No se puede elegir una cotización marcada como agotada.');
      return;
    }
    await quick(
      {
        action: 'updatePart',
        id: part.id,
        revision: part.revision,
        name: part.name,
        status: 'solicitada',
        internalCost: (quote.costCents / 100).toFixed(2),
        supplier: quote.supplierName,
        quality: quote.quality,
        note: [
          part.note,
          `Cotización elegida manualmente: ${quote.supplierName} · ${(quote.costCents / 100).toFixed(2)} ${quote.currency}.`,
        ]
          .filter(Boolean)
          .join('\n'),
      },
      'Cotización seleccionada; la pieza quedó como Solicitada. Este cambio no crea un pedido en Compras.'
    );
  }

  async function markRibbonReady(orderId: number) {
    const order = data?.orders.find((item) => item.id === orderId);
    if (!order) return;
    await quick(
      { action: 'status', id: order.id, revision: order.revision, status: 'terminada' },
      'Orden marcada como lista para entregar'
    );
  }

  const orders = useMemo(() => data?.orders || [], [data?.orders]);
  const quotes = useMemo(() => data?.quotes || [], [data?.quotes]);
  const payments = useMemo(() => data?.payments || [], [data?.payments]);
  const settings = data?.settings;

  useEffect(() => {
    if (settings) document.documentElement.dataset.paper = String(settings.ticketPaperMm);
  }, [settings]);

  const partRequests = useMemo(() => data?.partRequests || [], [data?.partRequests]);
  const partQuotes = useMemo(() => data?.partQuotes || [], [data?.partQuotes]);
  const pendingParts = partRequests.filter(
    (p) => p.status === 'por_verificar' || p.status === 'no_disponible'
  );
  const canReadOrders = hasPermission('orders.read', 'orders.write', 'repairs.write');
  const canReadParts = hasPermission(
    'parts.write',
    'procurement.read',
    'procurement.write',
    'suppliers.read'
  );
  const displayOrderSection = !canReadOrders && canReadParts ? 'parts' : orderSection;

  const selected = detail
    ? detail.quote
      ? quotes.find((r) => r.id === detail.id) || null
      : orderDetail?.id === detail.id
        ? orderDetail
        : null
    : null;
  const paying = orders.find((r) => r.id === payOrder);

  const orderQueryKey = JSON.stringify([
    actor?.id,
    actor?.permissions,
    filter,
    query,
    orderSort,
    orderSortDirection,
  ]);
  const currentOrderPage = orderPageKey === orderQueryKey ? orderPage : null;
  const pageOrderRows = currentOrderPage?.items || [];

  const visibleQuotes = useMemo(
    () =>
      quotes.filter(
        (r) =>
          (quoteFilter === 'todos' ||
            (quoteFilter === 'convertidos' ? !!r.convertedOrderId : !r.convertedOrderId)) &&
          matches(r, query, true)
      ),
    [quotes, quoteFilter, query]
  );

  const appLogo = settings?.logoDataUrl || '/salvacel-logo.png';

  const ribbonOrders: RibbonOrder[] = useMemo(
    () =>
      orders.map((order) => ({
        id: order.id,
        folio: folio(order.id),
        customerName: `${order.firstName} ${order.lastName}`.trim(),
        device: `${order.brand} ${order.model}`.trim() || 'Equipo sin identificar',
        status: order.status || 'nueva',
        promisedDate: order.promisedDate,
        createdAt: order.createdAt,
        progressLabel:
          order.status === 'esperando_refaccion'
            ? 'Esperando refacción'
            : order.status === 'terminada'
              ? 'Lista para entregar'
              : undefined,
        pendingTasks:
          order.status === 'esperando_refaccion' ? ['Pendiente de refacción'] : [],
        partRequests: partRequests
          .filter((part) => part.orderId === order.id)
          .map((part) => ({
            id: part.id,
            name: part.name,
            status: part.status,
            note: part.note,
            quotes: partQuotes
              .filter((quote) => quote.partRequestId === part.id)
              .map((quote) => ({
                id: quote.id,
                supplierName: quote.supplierName,
                costCents: quote.costCents,
                currency: quote.currency,
                availability: quote.availability,
                quality: quote.quality,
                warranty: quote.warranty,
                quotedAt: quote.quotedAt,
              })),
          })),
      })),
    [orders, partRequests, partQuotes]
  );

  const operationsRibbon =
    data && !locked ? (
      <OrderOperationsRibbon
        orders={ribbonOrders}
        urgencyThresholds={{ nearDays: 1, soonDays: 3 }}
        timezone={settings?.timezone}
        onRequestPart={(orderId) => setPartOrder(orderId)}
        onRegisterQuote={(_orderId, partRequestId) => setRibbonQuotePartId(partRequestId)}
        onChooseQuote={chooseRibbonQuote}
        onSetStatus={markRibbonReady}
        onOpenOrder={(id) => {
          navigate('orders');
          setDetail({ id, quote: false });
        }}
      />
    ) : null;

  const count = (s: Status) =>
    currentOrderPage?.statusCounts[s] ?? orders.filter((o) => o.status === s).length;

  const search = (label: string, placeholder: string) => (
    <div className="search">
      <Search size={17} />
      <input
        aria-label={label}
        placeholder={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {query && (
        <button aria-label="Limpiar búsqueda" onClick={() => setQuery('')}>
          <X size={15} />
        </button>
      )}
    </div>
  );

  const open = (r: { id: number }, quote = false) => setDetail({ id: r.id, quote });
  const visibleNav = MODULE_NAV.filter(
    (item) =>
      !!actor &&
      canViewModule(item.id, actor.permissions) &&
      !(item.id === 'finance' && canViewModule('admin', actor.permissions)) &&
      (!(['suppliers'] as const).includes(item.id as 'suppliers') ||
        !prefs.hideModules.suppliers)
  );

  if (locked) return <AuthLogin setupRequired={setupRequired} onLogin={unlock} />;

  return (
    <WorkshopLayout
      appLogo={appLogo}
      visibleNav={visibleNav}
      view={view}
      navigate={navigate}
      ordersCount={orders.length}
      settings={settings}
      sessionName={actor?.displayName}
      sessionRole={actor?.roleName}
      onLogout={() => void signOut()}
      title={
        view === 'orders' && displayOrderSection === 'parts'
          ? 'Seguimiento de refacciones'
          : MODULE_TITLES[view]
      }
      subtitle={
        view === 'orders' && displayOrderSection === 'parts'
          ? 'Piezas, costos, proveedores y cotizaciones de las órdenes.'
          : MODULE_SUBTITLES[view]
      }
      loading={loading}
      busy={busy}
      refresh={() => void load().catch(() => {})}
      newRecord={
        (view === 'orders' &&
          displayOrderSection === 'orders' &&
          hasPermission('orders.write')) ||
        (view === 'quotes' && hasPermission('quotes.write')) ||
        (view === 'customers' && hasPermission('orders.write'))
          ? () =>
              view === 'customers' || view === 'orders'
                ? openNewReception()
                : setEditor({ quote: true })
          : undefined
      }
      error={error}
      body={
        <>
          {loading && !data ? (
            <LoadingSkeleton />
          ) : !data ? (
            <Empty
              title="No se pudo abrir el taller"
              description="Revisa la conexión e intenta de nuevo."
              action={
                <button
                  className="sc-button primary"
                  onClick={() => void load().catch(() => {})}
                >
                  Reintentar
                </button>
              }
            />
          ) : (
            <>
              {view === 'home' && (
                <HomeView
                  data={data}
                  openView={navigate}
                  searchOrder={(value) => {
                    navigate('orders');
                    setQuery(value);
                  }}
                  openOrder={(id) => {
                    navigate('orders');
                    setDetail({ id, quote: false });
                  }}
                />
              )}
              {view === 'summary' && <SummaryView data={data} />}
              {view === 'finance' && <FinanceWorkspace permissions={actor?.permissions || []} />}
              {view === 'inventory' && (
                <AccessoryInventory
                  key="accessory-inventory"
                  data={data}
                  actorId={actor?.id ?? null}
                  canManageInventory={hasPermission('admin.manage')}
                  canSearchOrders={false}
                  mutate={mutate}
                  notify={setToast}
                  printSale={(sale) => print({ type: 'sale', sale })}
                />
              )}
              {view === 'orders' && (
                <>
                  {canReadOrders && canReadParts && (
                    <nav className="orders-area-nav" aria-label="Secciones de órdenes">
                      <button
                        type="button"
                        aria-current={displayOrderSection === 'orders' ? 'page' : undefined}
                        className={displayOrderSection === 'orders' ? 'active' : ''}
                        onClick={() => {
                          setOrderSection('orders');
                          setQuery('');
                          setDetail(null);
                        }}
                      >
                        Órdenes <span>{currentOrderPage?.total ?? 0}</span>
                      </button>
                      <button
                        type="button"
                        aria-current={displayOrderSection === 'parts' ? 'page' : undefined}
                        className={displayOrderSection === 'parts' ? 'active' : ''}
                        onClick={() => {
                          setOrderSection('parts');
                          setQuery('');
                          setDetail(null);
                        }}
                      >
                        Refacciones <span>{pendingParts.length} pendientes</span>
                      </button>
                    </nav>
                  )}
                  {displayOrderSection === 'parts' && canReadParts ? (
                    <PartsView
                      orders={orders}
                      parts={partRequests}
                      openOrder={(id) => {
                        setFilter('todas');
                        navigate('orders');
                        setDetail({ id, quote: false });
                      }}
                      editPart={setPartEdit}
                    />
                  ) : canReadOrders ? (
                    <OrdersView
                      visibleOrders={pageOrderRows}
                      filter={filter}
                      setFilter={setFilter}
                      count={count}
                      search={search}
                      query={query}
                      open={open}
                      create={() => openNewReception()}
                      canCreate={hasPermission('orders.write')}
                      orderSort={orderSort}
                      setOrderSort={setOrderSort}
                      orderSortDirection={orderSortDirection}
                      setOrderSortDirection={setOrderSortDirection}
                      totalCount={currentOrderPage?.total ?? 0}
                      pageHasMore={!!currentOrderPage?.nextCursor}
                      pageLoading={orderPageLoading}
                      pageError={orderPageError}
                      onLoadMore={() => {
                        if (currentOrderPage?.nextCursor) {
                          void fetchOrderPage(true, currentOrderPage.nextCursor);
                        }
                      }}
                    />
                  ) : (
                    <PartsView
                      orders={orders}
                      parts={partRequests}
                      openOrder={(id) => {
                        setDetail({ id, quote: false });
                      }}
                      editPart={setPartEdit}
                    />
                  )}
                </>
              )}
              {view === 'customers' && (
                <CustomerProfiles
                  key={`customer-profile-${assistantCustomerId ?? 'default'}`}
                  initialSelectedCustomerId={assistantCustomerId}
                  customers={data.customers}
                  canReadOrders={hasPermission(
                    'orders.read',
                    'orders.write',
                    'repairs.write'
                  )}
                  canReadSales={hasPermission('pos.write')}
                  openOrder={(id) => {
                    setView('orders');
                    setFilter('todas');
                    setDetail({ id, quote: false });
                  }}
                  onNewReception={hasPermission('orders.write') ? (id) => openNewReception(id) : undefined}
                  updateCustomer={hasPermission('customers.write') ? async (payload) => {
                    await mutate(payload as Mutation);
                    setToast('Perfil de cliente actualizado');
                  } : undefined}
                />
              )}
              {view === 'quotes' && (
                <QuotesView
                  visibleQuotes={visibleQuotes}
                  quoteFilter={quoteFilter}
                  setQuoteFilter={setQuoteFilter}
                  search={search}
                  query={query}
                  open={open}
                  create={() => setEditor({ quote: true })}
                  openConvertedOrder={(id) => {
                    navigate('orders');
                    setDetail({ id, quote: false });
                  }}
                />
              )}
              {view === 'payments' && (
                <PaymentsView
                  data={data}
                  orders={orders}
                  search={search}
                  query={query}
                  openOrder={(id) => setDetail({ id, quote: false })}
                  setPayOrder={setPayOrder}
                  print={print}
                  cashMode={cashMode}
                  setCashMode={setCashMode}
                  cashDate={cashDate}
                  setCashDate={setCashDateOverride}
                  mutate={mutate}
                  notify={setToast}
                  canReadPayments={hasPermission('payments.write')}
                />
              )}
              {view === 'admin' && (
                <AdminWorkspace
                  printSale={(sale) => print({ type: 'sale', sale })}
                  data={data}
                  mutate={mutate}
                  refresh={load}
                  newOrder={
                    hasPermission('orders.write') ? () => openNewReception() : undefined
                  }
                  onAssistantMount={setAdminLauncher}
                  permissions={actor?.permissions || []}
                  notify={setToast}
                  openOrder={(id) => {
                    navigate('orders');
                    setDetail({ id, quote: false });
                  }}
                  assistantDraft={posAssistantDraft}
                  clearAssistantDraft={() => setPosAssistantDraft(null)}
                />
              )}
              {view === 'suppliers' && (
                <SupplierView data={data} mutate={mutate} notify={setToast} />
              )}
              {view === 'pos' && (
                <PosView
                  key="pos-sales"
                  data={data}
                  actorId={actor?.id ?? null}
                  canManageInventory={hasPermission('admin.manage')}
                  canSearchOrders={canReadOrders}
                  onOpenInventory={() => navigate('inventory')}
                  mutate={mutate}
                  notify={setToast}
                  printSale={(sale) => print({ type: 'sale', sale })}
                />
              )}
              {view === 'settings' && (
                <SettingsWorkspace
                  data={data}
                  mutate={mutate}
                  notify={setToast}
                  theme={theme}
                  setTheme={chooseTheme}
                  prefs={prefs}
                  setPrefs={setPrefs}
                  actorId={actor?.id ?? 0}
                  actorPermissions={actor?.permissions ?? []}
                  canManageSettings={hasPermission('settings.write')}
                  canManageUsers={hasPermission('users.manage')}
                  canManageBackups={hasPermission('backup.manage')}
                  canAdminManage={hasPermission('admin.manage')}
                  canManageMessaging={hasPermission('messaging.read', 'messaging.teach', 'messaging.configure')}
                  messagingTeachContext={messagingTeachContext}
                  clearMessagingTeachContext={() => setMessagingTeachContext(null)}
                  initialTab={settingsInitialTab}
                />
              )}
            </>
          )}
        </>
      }
      operationsRibbon={operationsRibbon}
      overlays={
        <>
          {toast && (
            <div className="sc-toast" role="status">
              <CheckCircle2 size={19} />
              <span>{toast}</span>
              {undoStatus && (
                <button className="toast-action" onClick={() => void undoStatusChange()}>
                  Deshacer
                </button>
              )}
            </div>
          )}
          {data &&
            view !== 'orders' &&
            view !== 'admin' &&
            hasPermission('orders.write') && (
              <button
                type="button"
                className="sc-button primary global-new-order"
                onClick={() => openNewReception()}
              >
                <Plus size={18} />
                Nueva orden
              </button>
            )}
          {detail && !detail.quote && !selected && orderDetailLoading && (
            <div aria-live="polite" className="sc-toast">
              Cargando detalle de la orden…
            </div>
          )}
          {detail && !detail.quote && !selected && orderDetailError && (
            <div role="alert" className="sc-toast">
              <span>{orderDetailError}</span>
              <button
                className="toast-action"
                onClick={() => setOrderDetailRetry((value) => value + 1)}
              >
                Reintentar
              </button>
            </div>
          )}
          <OverlayHost
            editor={editor}
            setEditor={(value) => {
              setEditor(value);
              if (!value) setTranscriptionDraft(null);
            }}
            transcriptionDraft={transcriptionDraft}
            settings={settings!}
            brands={data?.brands || []}
            services={data?.services || []}
            paymentMethods={data?.paymentMethods || []}
            mutate={mutate}
            setToast={setToast}
            setDetail={(value) => setDetail(value)}
            setView={setView}
            setFilter={setFilter}
            setQuery={setQuery}
            orders={orders}
            partRequests={partRequests}
            revealUnlock={revealUnlock}
            partOrder={partOrder}
            setPartOrder={setPartOrder}
            partEdit={partEdit}
            setPartEdit={setPartEdit}
            selected={selected}
            detail={detail}
            payments={payments}
            busy={busy}
            changeStatus={changeStatus}
            print={print}
            paying={paying}
            setPayOrder={setPayOrder}
            quick={quick}
            printItem={printItem}
            appLogo={appLogo}
            bootData={data}
            ribbonQuotePartId={ribbonQuotePartId}
            setRibbonQuotePartId={setRibbonQuotePartId}
            resolutionOrder={orders.find((o) => o.id === resolutionOrderId) || null}
            setResolutionOrderId={setResolutionOrderId}
            warrantyOrder={orders.find((o) => o.id === warrantyOrderId) || null}
            setWarrantyOrderId={setWarrantyOrderId}
            warrantyClaimId={warrantyClaimId}
            setWarrantyClaimId={setWarrantyClaimId}
            receptionCustomerId={receptionCustomerId}
            setReceptionCustomerId={setReceptionCustomerId}
            assistantDraft={receptionAssistantDraft}
            clearAssistantDraft={() => setReceptionAssistantDraft(null)}
            voiceDraft={activeReceptionVoiceDraft}
            clearVoiceDraft={clearActiveVoiceReceptionDraft}
            customerDraft={customerAssistantDraft}
            clearCustomerDraft={() => setCustomerAssistantDraft(null)}
          />
          <OperatorChat
            launcherHost={view === 'admin' ? adminLauncher : null}
            key={`operator-chat-${actor?.id || 'anonymous'}`}
            onAction={handleAssistantAction}
            onUseTranscription={useTranscription}
            onPreparedVoiceDraft={prepareVoiceReceptionDraft}
            onDiscardPreparedVoiceDraft={discardVoiceReceptionDraft}
            canUseTranscriptions={hasPermission('orders.write', 'quotes.write')}
            canCreateOrder={hasPermission('orders.write')}
            canCreateQuote={hasPermission('quotes.write')}
          />
          {actor && hasPermission('messaging.read') && (
            <CustomerMessagingDock
              key={`customer-messaging-${actor.id}`}
              actorId={actor.id}
              actorDisplayName={actor.displayName}
              actorPermissions={actor.permissions}
              onOpenOrder={(orderId) => handleAssistantAction({ type: 'open_order', orderId })}
              onOpenCustomer={(customerId) => handleAssistantAction({ type: 'open_customer', customerId })}
              onOpenSettings={() => {
                setSettingsInitialTab('messaging');
                navigate('settings');
              }}
              onTeachRule={(context) => {
                setMessagingTeachContext(context);
                setSettingsInitialTab('messaging');
                navigate('settings');
              }}
              onPreferenceError={(message) => setToast(`No se guardó la preferencia del panel: ${message}`)}
            />
          )}
        </>
      }
    />
  );
}
