'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Tabs } from '@heroui/react';
import { CheckCircle2, Coins, Printer, Receipt } from 'lucide-react';
import { type BootData, type Currency, type PaymentMethod, type RecordData, money, folio, paymentDate } from '@/lib/types';
import { Empty, Modal, type Mutation, type PrintItem } from '@/lib/ui';
import { PaymentForm } from '@/modules/reception';
import { methods, paymentLabel } from '@/lib/format';
import { CashView } from '@/modules/pos/cash';
import { orderDueSummarySchema, orderPageSchema, type OrderDueSummary, type OrderPage } from '@/shared/contracts/orders';
import { paymentPageSchema, type PaymentPage } from '@/shared/contracts/payments';

const PAGE_SIZE = 50;

export function PaymentsView({ data, orders, search, query, openOrder, setPayOrder, print, cashMode, setCashMode, cashDate, setCashDate, mutate, notify, canReadPayments }: {
  data: BootData;
  orders: RecordData[];
  search: (label: string, placeholder: string) => ReactNode;
  query: string;
  openOrder: (id: number) => void;
  setPayOrder: (id: number | null) => void;
  print: (item: PrintItem) => void;
  cashMode: 'payments' | 'cash';
  setCashMode: (value: 'payments' | 'cash') => void;
  cashDate: string;
  setCashDate: (value: string) => void;
  mutate: (payload: Mutation) => Promise<unknown>;
  notify: (message: string) => void;
  canReadPayments: boolean;
}) {
  const [duePage, setDuePage] = useState<OrderPage | null>(null);
  const [duePageQuery, setDuePageQuery] = useState('');
  const [dueSummary, setDueSummary] = useState<OrderDueSummary | null>(null);
  const [dueSummaryError, setDueSummaryError] = useState('');
  const [dueLoading, setDueLoading] = useState(false);
  const [dueError, setDueError] = useState('');
  const [dueRetry, setDueRetry] = useState(0);
  const [paymentPage, setPaymentPage] = useState<PaymentPage | null>(null);
  const [paymentPageQuery, setPaymentPageQuery] = useState('');
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const [paymentRetry, setPaymentRetry] = useState(0);

  const fetchDuePage = useCallback(async (append: boolean, cursor?: string, signal?: AbortSignal) => {
    setDueLoading(true);
    try {
      const params = new URLSearchParams({ dueOnly: 'true', limit: String(PAGE_SIZE), sort: 'date', direction: 'desc', query });
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`/api/orders?${params}`, { cache: 'no-store', signal });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudieron consultar los adeudos.';
        throw new Error(message);
      }
      const parsed = orderPageSchema.safeParse(payload);
      if (!parsed.success) throw new Error('El servidor devolvió adeudos con un formato inesperado. Actualiza la lista e inténtalo de nuevo.');
      const page = parsed.data;
      setDuePage(current => append && current ? { ...page, items: [...current.items, ...page.items] } : page);
      setDuePageQuery(query);
      setDueError('');
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setDueError(cause instanceof Error ? cause.message : 'No se pudieron consultar los adeudos.');
    } finally {
      if (!signal?.aborted) setDueLoading(false);
    }
  }, [query]);

  const fetchPaymentPage = useCallback(async (append: boolean, cursor?: string, signal?: AbortSignal) => {
    setPaymentLoading(true);
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), query });
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`/api/payments?${params}`, { cache: 'no-store', signal });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudo consultar el historial de cobros.';
        throw new Error(message);
      }
      const parsed = paymentPageSchema.safeParse(payload);
      if (!parsed.success) throw new Error('El servidor devolvió cobros con un formato inesperado. Actualiza el historial e inténtalo de nuevo.');
      const page = parsed.data;
      setPaymentPage(current => append && current ? { ...page, items: [...current.items, ...page.items] } : page);
      setPaymentPageQuery(query);
      setPaymentError('');
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setPaymentError(cause instanceof Error ? cause.message : 'No se pudo consultar el historial de cobros.');
    } finally {
      if (!signal?.aborted) setPaymentLoading(false);
    }
  }, [query]);

  useEffect(() => {
    if (!canReadPayments) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/api/orders/due-summary', { cache: 'no-store', signal: controller.signal });
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudo cargar el saldo pendiente.';
          throw new Error(message);
        }
        const parsed = orderDueSummarySchema.safeParse(payload);
        if (!parsed.success) throw new Error('El servidor devolvió saldos con formato inesperado.');
        setDueSummary(parsed.data);
        setDueSummaryError('');
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setDueSummaryError(cause instanceof Error ? cause.message : 'No se pudo cargar el saldo pendiente.');
      }
    })();
    return () => controller.abort();
  }, [canReadPayments, data]);

  useEffect(() => {
    if (!canReadPayments) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- this starts an abortable server read; result state is applied after the request resolves.
    void fetchDuePage(false, undefined, controller.signal);
    return () => controller.abort();
  }, [fetchDuePage, dueRetry, canReadPayments, data]);

  useEffect(() => {
    if (!canReadPayments) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- this starts an abortable server read; result state is applied after the request resolves.
    void fetchPaymentPage(false, undefined, controller.signal);
    return () => controller.abort();
  }, [fetchPaymentPage, paymentRetry, canReadPayments, data]);

  const currentDuePage = duePageQuery === query ? duePage : null;
  const pendingOrders = currentDuePage?.items ?? [];
  const currentPaymentPage = paymentPageQuery === query ? paymentPage : null;
  const visiblePayments = currentPaymentPage?.items ?? [];
  const historyOrderById = new Map(orders.map(order => [order.id, order]));

  return <Tabs className="payment-tabs" selectedKey={canReadPayments ? cashMode : 'cash'} onSelectionChange={key => { if (key === 'cash' || (key === 'payments' && canReadPayments)) setCashMode(key as 'payments' | 'cash'); }}>
    <Tabs.ListContainer className="payment-tabs-container"><Tabs.List aria-label="Cobros y caja" className="payment-tabs-list">
      {canReadPayments && <Tabs.Tab id="payments">Cobros<Tabs.Indicator /></Tabs.Tab>}
      <Tabs.Tab id="cash">Caja<Tabs.Indicator /></Tabs.Tab>
    </Tabs.List></Tabs.ListContainer>
    {canReadPayments && <Tabs.Panel id="payments" className="payment-tab-panel">
      <div className="money-summary">{(['MXN', 'USD'] as Currency[]).map(currency => <div className="money-card" key={currency}><span><Coins size={19} />Pendiente de cobro · {currency}</span><strong>{dueSummary ? money(dueSummary[currency].amountCents, currency) : '—'}</strong><small>{dueSummary ? `${dueSummary[currency].orderCount} órdenes con adeudo` : dueSummaryError || 'Cargando total completo…'}</small></div>)}</div>
      <div className="payment-search">{search('Buscar cobros', 'Cliente, equipo o número de orden')}</div>
      <section className="panel"><div className="section-heading"><h2>Órdenes con adeudo</h2><span>{currentDuePage?.total ?? '—'} pendientes</span></div>
        {dueError ? <div className="sc-alert" role="alert"><span>{dueError}</span><button type="button" onClick={() => setDueRetry(value => value + 1)}>Reintentar</button></div> : pendingOrders.length ? <>
          <div className="table-wrap"><table><thead><tr><th>Orden</th><th>Cliente / equipo</th><th className="numeric">Total</th><th className="numeric">Cobrado</th><th className="numeric">Adeudo</th><th /></tr></thead><tbody>{pendingOrders.map(order => <tr key={order.id}><td><button className="folio" onClick={() => openOrder(order.id)}>{folio(order.id)}</button></td><td><strong>{order.firstName} {order.lastName}</strong><small>{order.brand} {order.model}</small></td><td className="numeric">{money(order.totalCents, order.currency)}</td><td className="numeric">{money(order.paidCents, order.currency)}</td><td className="numeric"><strong className="due">{money(order.dueCents, order.currency)}</strong></td><td><button className="sc-button small secondary" onClick={() => setPayOrder(order.id)}>Registrar pago</button></td></tr>)}</tbody></table></div>
          {currentDuePage?.nextCursor && <div className="section-actions"><button type="button" className="sc-button secondary" disabled={dueLoading} onClick={() => void fetchDuePage(true, currentDuePage.nextCursor!)}>{dueLoading ? 'Cargando…' : 'Cargar más adeudos'}</button></div>}
        </> : dueLoading ? <div className="home-empty" role="status"><p>Cargando adeudos…</p></div> : <Empty icon={CheckCircle2} title={query ? 'Sin coincidencias' : 'No hay adeudos pendientes'} description="Los anticipos y pagos se descuentan automáticamente del total." />}
      </section>
      <section className="panel payment-history"><div className="section-heading"><h2>Historial de cobros</h2><span>{currentPaymentPage?.total ?? '—'} movimientos · Anticipos y pagos</span></div>{paymentError ? <div className="sc-alert" role="alert"><span>{paymentError}</span><button type="button" onClick={() => setPaymentRetry(value => value + 1)}>Reintentar</button></div> : visiblePayments.length ? <>
        <div className="table-wrap"><table><thead><tr><th>Fecha</th><th>Orden / cliente</th><th>Concepto</th><th>Método</th><th className="numeric">Importe</th><th aria-label="Imprimir" /></tr></thead><tbody>{visiblePayments.map(payment => {
          const order = historyOrderById.get(payment.orderId);
          return <tr key={payment.id}><td>{paymentDate(payment, true)}</td><td><button className="folio" onClick={() => openOrder(payment.orderId)}>{folio(payment.orderId)}</button><small>{payment.firstName} {payment.lastName}</small></td><td>{paymentLabel(payment.kind)}<small>{payment.notes}</small></td><td>{methods[payment.method]}</td><td className="numeric"><strong className="paid">{money(payment.amountCents, payment.currency)}</strong></td><td><button className="row-button" aria-label={`Imprimir cobro ${payment.id}`} disabled={!order} onClick={() => { if (order) print({ type: 'payment', payment, order }); }}><Printer size={17} /></button></td></tr>;
        })}</tbody></table></div>
        {currentPaymentPage?.nextCursor && <div className="section-actions"><button type="button" className="sc-button secondary" disabled={paymentLoading} onClick={() => void fetchPaymentPage(true, currentPaymentPage.nextCursor!)}>{paymentLoading ? 'Cargando…' : 'Cargar más cobros'}</button></div>}
      </> : paymentLoading ? <div className="home-empty" role="status"><p>Cargando historial…</p></div> : <Empty icon={Receipt} title={query ? 'Sin coincidencias' : 'Sin cobros registrados'} description="Cada anticipo y pago aparecerá con su fecha y método." />}</section>
    </Tabs.Panel>}
    <Tabs.Panel id="cash" className="payment-tab-panel"><CashView data={data} date={cashDate} onDateChange={setCashDate} mutate={mutate} notify={notify} /></Tabs.Panel>
  </Tabs>;
}

export function PaymentDialog({ paying, paymentMethods, mutate, close, saved }: { paying: RecordData; paymentMethods: PaymentMethod[]; mutate: (payload: Mutation) => Promise<{ id: number }>; close: () => void; saved: () => void }) {
  return <Modal title="Registrar pago" eyebrow={`${folio(paying.id)} · ${paying.firstName} ${paying.lastName}`} close={close}><PaymentForm order={paying} paymentMethods={paymentMethods} mutate={mutate} close={close} saved={saved} /></Modal>;
}
