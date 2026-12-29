'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Wrench, ShoppingBag, ChevronRight } from 'lucide-react';
import { Description, Label, ListBox, SearchField, Tabs } from '@heroui/react';
import { date, folio, money } from '@/frontend/types';
import { customerHistoryPageSchema, type CustomerOrderHistoryItem, type CustomerSaleHistoryItem } from '@/shared/contracts/customer-history';

export type CustomerProfileRecord = {
  id: number; firstName: string; lastName: string; phone: string; phoneAdditional?: string; notes?: string; revision?: number;
  createdAt?: string; updatedAt?: string; orderCount?: number;
};
/** Customer directory and unified profile/history. POS purchases appear only when linked to a profile. */
export function CustomerProfiles({ customers, canReadOrders, canReadSales, openOrder, onNewReception, updateCustomer, initialSelectedCustomerId }: {
  customers: CustomerProfileRecord[];
  canReadOrders: boolean;
  canReadSales: boolean;
  openOrder?: (orderId: number) => void;
  onNewReception?: (customerId: number) => void;
  updateCustomer?: (payload: Record<string, unknown>) => Promise<void>;
  initialSelectedCustomerId?: number | null;
}) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedCustomerId ?? customers[0]?.id ?? null);
  const [historyTab, setHistoryTab] = useState('repairs');
  const [orders, setOrders] = useState<CustomerOrderHistoryItem[]>([]);
  const [sales, setSales] = useState<CustomerSaleHistoryItem[]>([]);
  const [orderTotal, setOrderTotal] = useState(0);
  const [salesTotal, setSalesTotal] = useState(0);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [editing, setEditing] = useState(false);
  const [editingCustomerId, setEditingCustomerId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [draft, setDraft] = useState({ firstName: '', lastName: '', phone: '', phoneAdditional: '', notes: '' });
  const historyRequestId = useRef(0);
  const historyRequest = useRef<AbortController | null>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const digits = q.replace(/\D/g, '');
    return customers.filter(customer => !q || `${customer.firstName} ${customer.lastName} ${customer.phone} ${customer.phoneAdditional || ''}`.toLocaleLowerCase().includes(q) || digits.length >= 3 && [customer.phone, customer.phoneAdditional || ''].some(phone => phone.replace(/\D/g, '').includes(digits)));
  }, [customers, query]);
  const selected = customers.find(customer => customer.id === selectedId) ?? filtered[0];
  const selectedCustomerId = selected?.id;
  const historyOrders = orders;
  const historySales = sales;

  useEffect(() => {
    if (!selectedCustomerId || (historyTab === 'repairs' ? !canReadOrders : !canReadSales)) return;
    const controller = new AbortController();
    historyRequest.current?.abort();
    historyRequest.current = controller;
    const requestId = ++historyRequestId.current;
    let active = true;
    const kind = historyTab === 'repairs' ? 'orders' : 'sales';
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the loading state belongs to the request started by this selection.
    setHistoryLoading(true);
    setHistoryError('');
    setHistoryCursor(null);
    void (async () => {
      try {
        const response = await fetch(`/api/customers/${selectedCustomerId}/history?kind=${kind}&limit=50`, { cache: 'no-store', signal: controller.signal });
        const payload: unknown = await response.json();
        if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudo consultar el historial.');
        const parsed = customerHistoryPageSchema.safeParse(payload);
        if (!parsed.success || parsed.data.kind !== kind) throw new Error('El servidor devolvió un historial con un formato inesperado.');
        if (!active || controller.signal.aborted || historyRequestId.current !== requestId) return;
        if (kind === 'orders') { setOrders(parsed.data.items.filter((item): item is CustomerOrderHistoryItem => 'repairTypes' in item)); setOrderTotal(parsed.data.total); }
        else { setSales(parsed.data.items.filter((item): item is CustomerSaleHistoryItem => 'items' in item)); setSalesTotal(parsed.data.total); }
        setHistoryCursor(parsed.data.nextCursor);
      } catch (error) {
        if (active && !controller.signal.aborted && historyRequestId.current === requestId) setHistoryError(error instanceof Error ? error.message : 'No se pudo consultar el historial.');
      } finally { if (active && !controller.signal.aborted && historyRequestId.current === requestId) setHistoryLoading(false); }
    })();
    return () => {
      active = false;
      controller.abort();
      if (historyRequest.current === controller) historyRequest.current = null;
    };
  }, [selectedCustomerId, historyTab, canReadOrders, canReadSales]);

  async function loadMoreHistory() {
    if (!selected || !historyCursor || historyLoading) return;
    const selectedIdForRequest = selected.id;
    const cursorForRequest = historyCursor;
    const kind = historyTab === 'repairs' ? 'orders' : 'sales';
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    const requestId = ++historyRequestId.current;
    setHistoryLoading(true); setHistoryError('');
    try {
      const response = await fetch(`/api/customers/${selectedIdForRequest}/history?kind=${kind}&limit=50&cursor=${encodeURIComponent(cursorForRequest)}`, { cache: 'no-store', signal: controller.signal });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudo consultar el historial.');
      const parsed = customerHistoryPageSchema.safeParse(payload);
      if (!parsed.success || parsed.data.kind !== kind) throw new Error('El servidor devolvió un historial con un formato inesperado.');
      if (controller.signal.aborted || historyRequestId.current !== requestId || selectedId !== selectedIdForRequest || historyTab !== (kind === 'orders' ? 'repairs' : 'sales')) return;
      if (kind === 'orders') { setOrders(current => [...current, ...parsed.data.items.filter((item): item is CustomerOrderHistoryItem => 'repairTypes' in item)]); setOrderTotal(parsed.data.total); }
      else { setSales(current => [...current, ...parsed.data.items.filter((item): item is CustomerSaleHistoryItem => 'items' in item)]); setSalesTotal(parsed.data.total); }
      setHistoryCursor(parsed.data.nextCursor);
    } catch (error) { if (!controller.signal.aborted && historyRequestId.current === requestId) setHistoryError(error instanceof Error ? error.message : 'No se pudo consultar el historial.'); }
    finally {
      if (!controller.signal.aborted && historyRequestId.current === requestId) setHistoryLoading(false);
      if (historyRequest.current === controller) historyRequest.current = null;
    }
  }

  return <div className="customer-profiles">
    <section className="panel">
      <div className="section-heading"><div><h2>Clientes</h2><span className="muted">Perfiles e historial vinculado</span></div><span>{customers.length}</span></div>
      <SearchField className="customer-search" value={query} onChange={setQuery} aria-label="Buscar clientes">
        <Label className="sr-only">Buscar clientes</Label>
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="Nombre, apellido o teléfono" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      {filtered.length ? <ListBox
        aria-label="Perfiles de clientes"
        className="customer-list"
        selectedKeys={selected ? new Set([selected.id]) : new Set()}
        selectionMode="single"
        onSelectionChange={keys => {
          const nextId = Array.from(keys)[0];
          if (nextId !== undefined && Number.isSafeInteger(Number(nextId))) {
            const nextCustomerId = Number(nextId);
            if (saving || nextCustomerId === selectedId) return;
            historyRequest.current?.abort();
            historyRequest.current = null;
            historyRequestId.current++;
            setHistoryLoading(false);
            setHistoryError('');
            setEditing(false);
            setEditingCustomerId(null);
            setSaveError('');
            setOrders([]); setSales([]); setOrderTotal(0); setSalesTotal(0); setHistoryCursor(null);
            setSelectedId(nextCustomerId);
          }
        }}
      >
        {filtered.map(customer => {
          const count = canReadOrders ? customer.id === selected?.id ? orderTotal : customer.orderCount ?? 0 : undefined;
          return <ListBox.Item className="customer-option" key={customer.id} id={customer.id} textValue={`${customer.firstName} ${customer.lastName}`}>
            <span className="client-avatar">{customer.firstName.slice(0, 1)}{customer.lastName.slice(0, 1)}</span>
            <span className="customer-option-copy"><Label>{customer.firstName} {customer.lastName}</Label><Description>{[customer.phone, customer.phoneAdditional].filter(Boolean).join(' · ') || 'Sin teléfono'}{count === undefined ? '' : ` · ${count} ${count === 1 ? 'equipo' : 'equipos'}`}</Description></span>
            <ListBox.ItemIndicator><ChevronRight size={17} /></ListBox.ItemIndicator>
          </ListBox.Item>;
        })}
      </ListBox> : <p className="help customer-list-empty">{query ? 'No hay perfiles que coincidan.' : 'Los perfiles creados al recibir equipos aparecerán aquí.'}</p>}
    </section>
    {selected && <section className="panel customer-profile-detail">
      <div className="section-heading"><div><p className="eyebrow">PERFIL DEL CLIENTE</p><h2>{selected.firstName} {selected.lastName}</h2><span className="muted">{[selected.phone, selected.phoneAdditional].filter(Boolean).join(' · ') || 'Sin teléfono registrado'}</span></div><div className="row-actions">{updateCustomer && <button className="sc-button secondary small" type="button" disabled={saving} onClick={() => { if (editing) { setEditing(false); setEditingCustomerId(null); setSaveError(''); return; } setEditingCustomerId(selected.id); setDraft({ firstName: selected.firstName, lastName: selected.lastName, phone: selected.phone, phoneAdditional: selected.phoneAdditional || '', notes: selected.notes || '' }); setSaveError(''); setEditing(true); }}> {editing ? 'Cerrar edición' : 'Editar perfil'}</button>}{onNewReception && <button className="sc-button primary small" disabled={saving} onClick={() => onNewReception(selected.id)}><Wrench size={16} />Nueva recepción</button>}</div></div>
      {editing && editingCustomerId === selected.id && <form className="customer-profile-edit" onSubmit={async event => { event.preventDefault(); if (!updateCustomer || !editingCustomerId || editingCustomerId !== selected.id || selected.revision === undefined) return; setSaving(true); setSaveError(''); try { await updateCustomer({ action: 'updateCustomer', id: editingCustomerId, revision: selected.revision, customer: draft }); setEditing(false); setEditingCustomerId(null); } catch (error) { setSaveError(error instanceof Error ? error.message : 'No se pudo actualizar el perfil.'); } finally { setSaving(false); } }}>
        <div className="form-grid"><label className="field"><span>Nombre *</span><input required maxLength={100} value={draft.firstName} onChange={event => setDraft(current => ({ ...current, firstName: event.target.value }))} /></label><label className="field"><span>Apellido *</span><input required maxLength={100} value={draft.lastName} onChange={event => setDraft(current => ({ ...current, lastName: event.target.value }))} /></label><label className="field"><span>Teléfono principal</span><input type="tel" maxLength={40} value={draft.phone} onChange={event => setDraft(current => ({ ...current, phone: event.target.value }))} /></label><label className="field"><span>Teléfono adicional</span><input type="tel" maxLength={40} value={draft.phoneAdditional} onChange={event => setDraft(current => ({ ...current, phoneAdditional: event.target.value }))} /></label><label className="field"><span>Notas</span><input maxLength={2000} value={draft.notes} onChange={event => setDraft(current => ({ ...current, notes: event.target.value }))} /></label></div>
        {saveError && <p role="alert" className="form-error">{saveError}</p>}<div className="row-actions"><button className="sc-button primary small" type="submit" disabled={saving || editingCustomerId !== selected.id}>{saving ? 'Guardando…' : 'Guardar perfil'}</button></div>
      </form>}
      {selected.notes && <p className="help">{selected.notes}</p>}
      <Tabs className="customer-history-tabs" selectedKey={historyTab} onSelectionChange={key => {
        const nextTab = String(key);
        if (nextTab === historyTab) return;
        historyRequest.current?.abort();
        historyRequest.current = null;
        historyRequestId.current++;
        setHistoryLoading(false);
        setHistoryError('');
        setHistoryCursor(null);
        setHistoryTab(nextTab);
      }}>
        <Tabs.ListContainer>
          <Tabs.List aria-label="Historial del cliente">
            <Tabs.Tab id="repairs"><Wrench size={15} />Reparaciones <span>{orderTotal}</span><Tabs.Indicator /></Tabs.Tab>
            <Tabs.Tab id="sales"><ShoppingBag size={15} />Compras <span>{salesTotal}</span><Tabs.Indicator /></Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="repairs">
          {!canReadOrders ? <p className="help customer-history-empty">Tu cuenta no tiene permiso para consultar reparaciones.</p> : historyLoading && !historyOrders.length ? <p className="help customer-history-empty">Cargando historial…</p> : historyError && !historyOrders.length ? <p role="alert" className="form-error">{historyError}</p> : historyOrders.length ? <div className="customer-history">{historyOrders.map(order => {
            const works = order.repairTypes.filter(Boolean);
            const workLabel = works.length ? works.join(' · ') : order.repairType || order.problem || 'Trabajo sin descripción';
            return <button type="button" className="customer-history-row" key={order.id} onClick={() => openOrder?.(order.id)} disabled={!openOrder}>
              <span><strong>{folio(order.id)} · {order.brand} {order.model}</strong><small>{workLabel} · {date(order.createdAt)}</small></span><span className="customer-history-money"><strong>{money(order.totalCents, order.currency)}</strong><small>{order.status === 'cancelada' ? 'Cancelada' : order.dueCents > 0 ? `Adeudo ${money(order.dueCents, order.currency)}` : 'Liquidada'}</small></span>
            </button>;
          })}</div> : <p className="help customer-history-empty">Aún no hay órdenes vinculadas a este perfil.</p>}
          {canReadOrders && historyCursor && <div className="row-actions"><button type="button" className="sc-button secondary small" disabled={historyLoading} onClick={() => void loadMoreHistory()}>{historyLoading ? 'Cargando…' : 'Cargar más reparaciones'}</button></div>}{historyError && historyOrders.length > 0 && <p role="alert" className="form-error">{historyError}</p>}
        </Tabs.Panel>
        <Tabs.Panel id="sales">
          {!canReadSales ? <p className="help customer-history-empty">Tu cuenta no tiene permiso para consultar compras.</p> : historyLoading && !historySales.length ? <p className="help customer-history-empty">Cargando historial…</p> : historyError && !historySales.length ? <p role="alert" className="form-error">{historyError}</p> : historySales.length ? <div className="customer-history">{historySales.map(sale => <article className="customer-history-row" key={sale.id}><span><strong>Venta · {date(sale.createdAt, true)}{sale.voidedAt ? ' · Anulada' : ''}</strong><small>{sale.items.map(item => `${item.quantity}× ${item.productName}`).join(', ') || 'Venta sin artículos detallados'}</small></span><strong>{money(sale.totalCents, sale.currency)}</strong></article>)}</div> : <p className="help customer-history-empty">Las ventas anónimas no se atribuyen a ningún perfil. Las ventas vinculadas aparecerán aquí.</p>}
          {canReadSales && historyCursor && <div className="row-actions"><button type="button" className="sc-button secondary small" disabled={historyLoading} onClick={() => void loadMoreHistory()}>{historyLoading ? 'Cargando…' : 'Cargar más compras'}</button></div>}{historyError && historySales.length > 0 && <p role="alert" className="form-error">{historyError}</p>}
        </Tabs.Panel>
      </Tabs>
    </section>}
  </div>;
}
