'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Coins,
  MessageCircle,
  PackageSearch,
  Phone,
  Search,
  ShoppingBag,
  Wallet,
} from 'lucide-react';
import { type BootData, folio, money, orderDate } from '@/frontend/types';
import { buildWhatsAppUrl } from '@/lib/whatsapp';
import { homeSummarySchema, type HomeSummary } from '@/shared/contracts/home';

export function HomeView({
  data,
  openView,
  openOrder,
  searchOrder,
}: {
  data: BootData;
  openView: (view: 'orders' | 'payments' | 'parts' | 'pos') => void;
  openOrder: (id: number) => void;
  searchOrder: (query: string) => void;
}) {
  const [summary, setSummary] = useState<HomeSummary | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [orderQuery, setOrderQuery] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setError('');
      try {
        const response = await fetch('/api/home-summary', {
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
              : 'No se pudo cargar el resumen de Inicio.';
          throw new Error(message);
        }
        const parsed = homeSummarySchema.safeParse(payload);
        if (!parsed.success) {
          throw new Error(
            'El servidor devolvió un resumen con formato inesperado. Actualiza la vista e inténtalo de nuevo.'
          );
        }
        setSummary(parsed.data);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setError(
          cause instanceof Error ? cause.message : 'No se pudo cargar el resumen de Inicio.'
        );
      }
    })();
    return () => controller.abort();
  }, [retry]);

  const orders = summary?.orders;
  const todayPayments = summary?.todayPayments;
  const todaySales = summary?.todaySales;

  return (
    <div className="home-page">
      {error && (
        <div role="alert" className="sc-toast">
          <span>{error}</span>
          <button className="toast-action" onClick={() => setRetry((value) => value + 1)}>
            Reintentar
          </button>
        </div>
      )}

      <section className="home-workbench" aria-label="Accesos directos">
        <div className="home-workbench-title">
          <p className="eyebrow">ACCESOS DIRECTOS</p>
          <h2>Operación de mostrador</h2>
        </div>
        <div className="home-actions">
          <button className="home-action home-action-primary" onClick={() => openView('pos')}>
            <span className="home-action-icon">
              <ShoppingBag size={20} />
            </span>
            <span>
              <strong>Punto de venta</strong>
              <small>Registrar una venta de accesorios</small>
            </span>
            <ArrowUpRight className="home-action-arrow" size={18} />
          </button>
          <button className="home-action" onClick={() => openView('orders')}>
            <span className="home-action-icon">
              <ClipboardList size={20} />
            </span>
            <span>
              <strong>Órdenes</strong>
              <small>Buscar y actualizar reparaciones</small>
            </span>
            <ArrowUpRight className="home-action-arrow" size={18} />
          </button>
        </div>
      </section>

      <form
        className="home-order-search"
        onSubmit={(event) => {
          event.preventDefault();
          const query = orderQuery.trim();
          if (query) searchOrder(query);
        }}
      >
        <label htmlFor="home-order-search">Buscar una orden</label>
        <div className="home-order-search-control">
          <Search size={18} aria-hidden="true" />
          <input
            id="home-order-search"
            value={orderQuery}
            onChange={(event) => setOrderQuery(event.target.value)}
            placeholder="Escribe el folio, por ejemplo ORD-000123"
            autoComplete="off"
          />
          <button className="sc-button primary small" type="submit" disabled={!orderQuery.trim()}>
            Buscar
          </button>
        </div>
        <small>Abre la orden para revisar su estado y saldo.</small>
      </form>

      <div className="home-cards">
        <button className="home-card home-card-ready" onClick={() => openView('orders')}>
          <CheckCircle2 />
          <span>Listos para entregar</span>
          <strong>{orders?.readyCount ?? '—'}</strong>
          <small>
            {orders
              ? `${money(orders.readyDueMxn, 'MXN')} · ${money(orders.readyDueUsd, 'USD')}`
              : '—'}
          </small>
        </button>
        <button className="home-card home-card-overdue" onClick={() => openView('orders')}>
          <CalendarClock />
          <span>Entregas vencidas</span>
          <strong>{orders?.overdueCount ?? '—'}</strong>
          <small>Revisa las fechas prometidas</small>
        </button>
        <button className="home-card home-card-parts" onClick={() => openView('parts')}>
          <PackageSearch />
          <span>Refacciones pendientes</span>
          <strong>{summary?.pendingParts ?? '—'}</strong>
          <small>Por verificar o no disponibles</small>
        </button>
        <button className="home-card home-card-debt" onClick={() => openView('payments')}>
          <AlertTriangle />
          <span>Adeudos con antigüedad</span>
          <strong>{orders?.agedDebtCount ?? '—'}</strong>
          <small>
            Más de {summary?.settings.overdueDays ?? data.settings.overdueDays} días
          </small>
        </button>
        <button className="home-card home-card-stock" onClick={() => openView('pos')}>
          <Boxes />
          <span>Stock bajo</span>
          <strong>{summary?.lowStock ?? '—'}</strong>
          <small>
            Umbral: {summary?.settings.lowStockThreshold ?? data.settings.lowStockThreshold}{' '}
            unidades
          </small>
        </button>
      </div>

      <section className="panel home-today">
        <div className="section-heading">
          <div>
            <h2>Hoy</h2>
            <p>
              Movimientos registrados en la fecha local · {orders?.todayCount ?? '—'} órdenes
              nuevas.
            </p>
          </div>
          <Wallet size={20} />
        </div>
        <div className="home-totals">
          <div>
            <span>
              <Coins size={15} />
              Cobros de órdenes
            </span>
            <strong>
              {todayPayments ? money(todayPayments.MXN.amountCents, 'MXN') : '—'}
            </strong>
            <small>
              {todayPayments
                ? `${todayPayments.MXN.count} movimientos · ${money(todayPayments.USD.amountCents, 'USD')}`
                : '—'}
            </small>
          </div>
          <div>
            <span>
              <Coins size={15} />
              Ventas de accesorios
            </span>
            <strong>{todaySales ? money(todaySales.MXN.amountCents, 'MXN') : '—'}</strong>
            <small>
              {todaySales
                ? `${todaySales.MXN.count} ventas · ${money(todaySales.USD.amountCents, 'USD')}`
                : '—'}
            </small>
          </div>
        </div>
      </section>

      <section className="panel home-urgent">
        <div className="section-heading">
          <div>
            <h2>Para hoy</h2>
            <p>Vencidas primero, luego por fecha prometida y antigüedad.</p>
          </div>
          <AlertTriangle size={20} />
        </div>
        {error ? (
          <div className="home-empty">
            <p>El resumen no está disponible.</p>
          </div>
        ) : orders ? (
          orders.urgent.length ? (
            <div className="home-order-list">
              {orders.urgent.map((order) => {
                const waUrl = buildWhatsAppUrl({
                  id: order.id,
                  firstName: order.firstName,
                  lastName: order.lastName,
                  phone: order.phone,
                  brand: order.brand,
                  model: order.model,
                  status: order.status,
                  dueCents: order.dueCents,
                  totalCents: order.dueCents,
                  currency: order.currency,
                  workshopName: data.settings.workshopName,
                });
                return (
                  <article key={order.id}>
                    <button className="folio" onClick={() => openOrder(order.id)}>
                      {folio(order.id)}
                    </button>
                    <div>
                      <strong>
                        {order.firstName} {order.lastName}
                      </strong>
                      <small>
                        {order.brand} {order.model} ·{' '}
                        {orderDate({ createdAt: order.createdAt, legacyOrderNumber: null })}
                      </small>
                    </div>
                    <b>{money(order.dueCents, order.currency)}</b>
                    <div className="home-contact">
                      {waUrl && (
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Enviar WhatsApp a ${order.firstName}`}
                          title="Enviar mensaje por WhatsApp"
                        >
                          <MessageCircle size={16} />
                        </a>
                      )}
                      {order.phone.replace(/\D/g, '').length >= 10 && (
                        <a
                          href={'tel:' + order.phone.replace(/[^+\d]/g, '')}
                          aria-label={`Llamar a ${order.firstName}`}
                          title="Llamar por teléfono"
                        >
                          <Phone size={16} />
                        </a>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="home-empty">
              <CheckCircle2 size={25} />
              <p>No hay pendientes urgentes.</p>
            </div>
          )
        ) : (
          <div className="home-empty" role="status">
            <p>Cargando resumen…</p>
          </div>
        )}
      </section>
    </div>
  );
}
