'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Accordion, ToggleButton, ToggleButtonGroup } from '@heroui/react';
import './orders-mobile.css';
import {
  ArrowDown,
  ArrowUp,
  ClipboardList,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  LoaderCircle,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Printer,
  ShieldCheck,
  Wallet,
  Wrench,
} from 'lucide-react';
import {
  type RecordData,
  type Status,
  type Payment,
  type PartRequest,
  type Settings,
  type OrderResolution,
  type WarrantyClaim,
  type SupplierInboundMessage,
  type OrderRepair,
  type Supplier,
  type PriceRequest,
  type PriceRequestSupplier,
  type SupplierResponse,
  folio,
  money,
  date,
  orderDate,
  paymentDate,
  statusLabels,
  warrantyEndDate,
} from '@/lib/types';
import { type PrintItem, type Mutation, Modal, Field, Badge, Empty } from '@/lib/ui';
import { PartDetail } from './parts';
import { methods, paymentLabel } from '@/lib/format';
import { buildWhatsAppUrl } from '@/lib/whatsapp';
import { buildInspectionWhatsApp } from '@/lib/whatsapp-inspection.mjs';
import { SupplierQuoteWorkflow } from '@/modules/suppliers';
import { PhotoEvidence } from '@/modules/reception';
import { paymentPageSchema } from '@/lib/contracts/payments';
import type { OrderListItem } from '@/lib/contracts/orders';

type DetailState = { id: number; quote: boolean };
type EditorState = { quote: boolean; record?: RecordData };
export type OrderSort = 'date' | 'client' | 'due' | 'status';

export function OrdersView({
  visibleOrders,
  filter,
  setFilter,
  count,
  search,
  query,
  open,
  create,
  canCreate = false,
  orderSort,
  setOrderSort,
  orderSortDirection,
  setOrderSortDirection,
  totalCount = 0,
  pageHasMore = false,
  pageLoading = false,
  pageError = '',
  onLoadMore = () => {},
}: {
  visibleOrders: OrderListItem[];
  filter: Status | 'todas';
  setFilter: (value: Status | 'todas') => void;
  count: (status: Status) => number;
  search: (label: string, placeholder: string) => ReactNode;
  query: string;
  open: (record: OrderListItem) => void;
  create: () => void;
  canCreate?: boolean;
  orderSort: OrderSort;
  setOrderSort: (value: OrderSort) => void;
  orderSortDirection: 'asc' | 'desc';
  setOrderSortDirection: (value: 'asc' | 'desc') => void;
  totalCount?: number;
  pageHasMore?: boolean;
  pageLoading?: boolean;
  pageError?: string;
  onLoadMore?: () => void;
}) {
  const sort = (value: OrderSort) => {
    if (orderSort === value) {
      setOrderSortDirection(orderSortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setOrderSort(value);
      setOrderSortDirection(value === 'date' ? 'desc' : 'asc');
    }
  };

  const heading = (value: OrderSort, label: string) => (
    <button className="data-sort" onClick={() => sort(value)} aria-label={`Ordenar por ${label}`}>
      {label}
      {orderSort === value ? (
        orderSortDirection === 'asc' ? (
          <ArrowUp size={12} />
        ) : (
          <ArrowDown size={12} />
        )
      ) : null}
    </button>
  );

  return (
    <>
      <div className="orders-intake-callout">
        <div>
          <strong>¿Vas a cotizar refacciones para una reparación?</strong>
          <small>
            Al crear la orden podrás agregar una refacción a cada proceso y revisar precios
            anteriores.
          </small>
        </div>
      </div>

      <div className="stat-grid">
        {(
          [
            {
              s: 'nueva',
              label: 'Nuevas',
              note: 'Por recibir y revisar',
              icon: ClipboardList,
              color: 'orange',
            },
            {
              s: 'proceso',
              label: 'En proceso',
              note: 'En la mesa de reparación',
              icon: Wrench,
              color: 'blue',
            },
            {
              s: 'terminada',
              label: 'Terminadas',
              note: 'Reparación concluida',
              icon: CheckCircle2,
              color: 'green',
            },
          ] as const
        ).map(({ s, label, note, icon: Icon, color }) => (
          <button className="stat-card" key={s} onClick={() => setFilter(s)}>
            <span className={'stat-icon ' + color}>
              <Icon size={21} />
            </span>
            <div>
              <span>{label}</span>
              <strong>{count(s)}</strong>
            </div>
            <span className="stat-note">{note}</span>
          </button>
        ))}
      </div>

      <section className="panel">
        <div className="panel-tools">
          <ToggleButtonGroup
            className="orders-filter"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[filter]}
            onSelectionChange={(keys) => {
              const selected = [...keys][0];
              if (selected) setFilter(selected as Status | 'todas');
            }}
            aria-label="Estado de órdenes"
          >
            {(['nueva', 'proceso', 'terminada', 'todas'] as const).map((s) => (
              <ToggleButton key={s} id={s} size="sm">
                {s === 'todas'
                  ? 'Todas'
                  : s === 'nueva'
                    ? 'Nuevas'
                    : s === 'terminada'
                      ? 'Terminadas'
                      : 'En proceso'}
                <span className="orders-filter-count">
                  {s === 'todas' ? totalCount : count(s)}
                </span>
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {search('Buscar órdenes', 'Folio, cliente, teléfono o equipo')}
        </div>

        {pageError && (
          <p role="alert" className="form-error">
            {pageError}
          </p>
        )}

        {visibleOrders.length ? (
          <>
            <div className="table-wrap orders-desktop-table">
              <table>
                <thead>
                  <tr>
                    <th>{heading('date', 'Orden / fecha')}</th>
                    <th>{heading('client', 'Cliente')}</th>
                    <th>Equipo / reparación</th>
                    <th>{heading('status', 'Estado')}</th>
                    <th className="numeric">{heading('due', 'Adeudo')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visibleOrders.map((r) => {
                    const waUrl = buildWhatsAppUrl({
                      id: r.id,
                      firstName: r.firstName,
                      lastName: r.lastName,
                      phone: r.phone,
                      brand: r.brand,
                      model: r.model,
                      repairType: r.repairType,
                      problem: r.problem,
                      status: r.status || 'nueva',
                      dueCents: r.dueCents,
                      totalCents: r.totalCents,
                      currency: r.currency,
                    });
                    return (
                      <tr key={r.id}>
                        <td>
                          <button className="folio" onClick={() => open(r)}>
                            {folio(r.id)}
                          </button>
                          <small>
                            {orderDate(r)}
                            {r.legacyOrderNumber && ` · Anterior ${r.legacyOrderNumber}`}
                          </small>
                        </td>
                        <td>
                          <strong>
                            {r.firstName} {r.lastName}
                          </strong>
                          <small>{r.phone}</small>
                        </td>
                        <td>
                          <strong>
                            {r.brand} {r.model}
                          </strong>
                          <small>{r.repairType || r.problem || 'Sin diagnóstico registrado'}</small>
                        </td>
                        <td>
                          <Badge status={r.status!} />
                        </td>
                        <td className="numeric">
                          <strong className={r.dueCents ? 'due' : 'paid'}>
                            {money(r.dueCents, r.currency)}
                          </strong>
                          <small>Total {money(r.totalCents, r.currency)}</small>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', justifyContent: 'flex-end' }}>
                            {waUrl && (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="row-button"
                                aria-label={`WhatsApp a ${r.firstName} (${folio(r.id)})`}
                                title="Enviar mensaje de estado por WhatsApp"
                              >
                                <MessageCircle size={17} />
                              </a>
                            )}
                            <button
                              className="row-button"
                              aria-label={`Abrir ${folio(r.id)}${r.legacyOrderNumber ? ` anterior ${r.legacyOrderNumber}` : ''}`}
                              onClick={() => open(r)}
                            >
                              <ChevronRight size={19} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="orders-mobile-list">
              <div className="orders-mobile-sort">
                <label htmlFor="orders-mobile-sort">Ordenar por</label>
                <select
                  id="orders-mobile-sort"
                  value={orderSort}
                  onChange={(event) => sort(event.target.value as OrderSort)}
                >
                  <option value="date">Fecha</option>
                  <option value="client">Cliente</option>
                  <option value="due">Adeudo</option>
                  <option value="status">Estado</option>
                </select>
                <button
                  type="button"
                  className="sc-button secondary small"
                  aria-label={`Cambiar orden ${orderSortDirection === 'asc' ? 'ascendente' : 'descendente'}`}
                  onClick={() =>
                    setOrderSortDirection(orderSortDirection === 'asc' ? 'desc' : 'asc')
                  }
                >
                  {orderSortDirection === 'asc' ? 'Ascendente ↑' : 'Descendente ↓'}
                </button>
              </div>
              <Accordion
                className="orders-mobile-accordion"
                aria-label="Órdenes"
                allowsMultipleExpanded
              >
                {visibleOrders.map((r) => {
                  const waUrl = buildWhatsAppUrl({
                    id: r.id,
                    firstName: r.firstName,
                    lastName: r.lastName,
                    phone: r.phone,
                    brand: r.brand,
                    model: r.model,
                    repairType: r.repairType,
                    problem: r.problem,
                    status: r.status || 'nueva',
                    dueCents: r.dueCents,
                    totalCents: r.totalCents,
                    currency: r.currency,
                  });
                  return (
                    <Accordion.Item key={r.id} id={`order-${r.id}`}>
                      <Accordion.Heading>
                        <Accordion.Trigger>
                          <span className="orders-mobile-summary">
                            <span>
                              <strong>{folio(r.id)}</strong>
                              <small>
                                {r.firstName} {r.lastName} · {r.brand} {r.model}
                              </small>
                            </span>
                            <span className="orders-mobile-summary-meta">
                              <Badge status={r.status!} />
                              <strong className={r.dueCents ? 'due' : 'paid'}>
                                {money(r.dueCents, r.currency)}
                              </strong>
                            </span>
                          </span>
                          <Accordion.Indicator>
                            <ChevronDown size={17} />
                          </Accordion.Indicator>
                        </Accordion.Trigger>
                      </Accordion.Heading>
                      <Accordion.Panel>
                        <Accordion.Body>
                          <dl className="orders-mobile-details">
                            <div>
                              <dt>Fecha</dt>
                              <dd>{orderDate(r)}</dd>
                            </div>
                            <div>
                              <dt>Teléfono</dt>
                              <dd>{r.phone || 'No registrado'}</dd>
                            </div>
                            <div>
                              <dt>Trabajo</dt>
                              <dd>{r.repairType || r.problem || 'Sin diagnóstico registrado'}</dd>
                            </div>
                            <div>
                              <dt>Total</dt>
                              <dd>{money(r.totalCents, r.currency)}</dd>
                            </div>
                          </dl>
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            {waUrl && (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="sc-button secondary small"
                              >
                                <MessageCircle size={16} />
                                WhatsApp
                              </a>
                            )}
                            <button
                              type="button"
                              className="sc-button secondary small orders-mobile-open"
                              onClick={() => open(r)}
                            >
                              Abrir detalle de la orden
                              <ChevronRight size={16} />
                            </button>
                          </div>
                        </Accordion.Body>
                      </Accordion.Panel>
                    </Accordion.Item>
                  );
                })}
              </Accordion>
            </div>
          </>
        ) : (
          !pageLoading && (
            <Empty
              title={
                query
                  ? 'Sin coincidencias'
                  : filter === 'nueva'
                    ? 'Tu primera orden empieza aquí'
                    : 'No hay órdenes en esta vista'
              }
              description={
                query
                  ? 'Prueba con el nombre, teléfono, modelo o número de orden.'
                  : 'Las órdenes que registres aparecerán en su estado correspondiente.'
              }
              action={
                !query && filter === 'nueva' && canCreate ? (
                  <button className="sc-button primary" onClick={create}>
                    <Plus size={17} />
                    Crear primera orden
                  </button>
                ) : undefined
              }
            />
          )
        )}

        <div className="panel-foot">
          {visibleOrders.length} de {totalCount} órdenes
          <span className="orders-sort-hint">Encabezados: toca para ordenar</span>
        </div>
        {pageHasMore && (
          <button
            type="button"
            className="sc-button secondary small"
            disabled={pageLoading}
            onClick={onLoadMore}
          >
            {pageLoading ? <LoaderCircle size={16} className="spin" /> : 'Cargar más órdenes'}
          </button>
        )}
      </section>
    </>
  );
}

export function OrderDetail({
  selected,
  contactPhone,
  detail,
  editor,
  partRequests,
  orderRepairs,
  payments,
  orderResolutions = [],
  warrantyClaims = [],
  suppliers = [],
  priceRequests = [],
  priceRequestSuppliers = [],
  supplierResponses = [],
  supplierInboxMessages = [],
  busy,
  settings,
  setPartOrder,
  setDetail,
  setPartEdit,
  changeStatus,
  print,
  setEditor,
  navigate,
  setFilter,
  quick,
  revealUnlock,
  setPayOrder,
  openResolution,
  openWarranty,
}: {
  selected: RecordData | null;
  contactPhone?: string;
  detail: DetailState | null;
  editor: EditorState | null;
  partRequests: PartRequest[];
  orderRepairs: OrderRepair[];
  payments: Payment[];
  orderResolutions?: OrderResolution[];
  warrantyClaims?: WarrantyClaim[];
  suppliers?: Supplier[];
  priceRequests?: PriceRequest[];
  priceRequestSuppliers?: PriceRequestSupplier[];
  supplierResponses?: SupplierResponse[];
  supplierInboxMessages?: SupplierInboundMessage[];
  busy: boolean;
  settings: Settings;
  setPartOrder: (id: number | null) => void;
  setDetail: (value: DetailState | null) => void;
  setPartEdit: (id: number | null) => void;
  changeStatus: (status: string, confirmed?: boolean) => void;
  print: (item: PrintItem) => void;
  setEditor: (value: EditorState) => void;
  navigate: () => void;
  setFilter: (value: Status | 'todas') => void;
  quick: (
    payload: Mutation,
    message: string
  ) => Promise<{ id: number; data?: { orders: RecordData[] } | null } | null>;
  revealUnlock: (id: number, pin: string) => Promise<string>;
  setPayOrder: (id: number | null) => void;
  openResolution: (id: number) => void;
  openWarranty: (id: number, claimId?: number) => void;
}) {
  const [paymentHistory, setPaymentHistory] = useState<{
    orderId: number;
    items: Payment[];
    loading: boolean;
    error: string;
  } | null>(null);
  const selectedOrderId = selected?.id;

  useEffect(() => {
    if (!selectedOrderId || detail?.quote) return;
    const orderId = selectedOrderId;
    const controller = new AbortController();
    void (async () => {
      setPaymentHistory({ orderId, items: [], loading: true, error: '' });
      const items: Payment[] = [];
      let cursor: string | undefined;
      try {
        do {
          const params = new URLSearchParams({ orderId: String(orderId), limit: '100' });
          if (cursor) params.set('cursor', cursor);
          const response = await fetch(`/api/payments?${params}`, {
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
                : 'No se pudo consultar el historial de la orden.';
            throw new Error(message);
          }
          const parsed = paymentPageSchema.safeParse(payload);
          if (!parsed.success) {
            throw new Error('El servidor devolvió movimientos con formato inesperado.');
          }
          items.push(...parsed.data.items);
          cursor = parsed.data.nextCursor || undefined;
        } while (cursor && !controller.signal.aborted);
        if (!controller.signal.aborted) {
          setPaymentHistory({ orderId, items, loading: false, error: '' });
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setPaymentHistory({
          orderId,
          items,
          loading: false,
          error:
            cause instanceof Error
              ? cause.message
              : 'No se pudo consultar el historial de la orden.',
        });
      }
    })();
    return () => controller.abort();
  }, [selectedOrderId, detail?.quote, payments]);

  const orderPayments =
    selected && paymentHistory?.orderId === selected.id ? paymentHistory.items : [];
  const [unlock, setUnlock] = useState<string | null>(null);
  const [unlockDialog, setUnlockDialog] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [paymentToVoid, setPaymentToVoid] = useState<Payment | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const warrantyUntil =
    selected && !detail?.quote
      ? warrantyEndDate(selected.deliveredAt, selected.warrantyDays, settings.timezone)
      : null;
  const relatedRepairs = selected
    ? orderRepairs.filter((line) => line.orderId === selected.id)
    : [];
  const relatedParts = selected
    ? partRequests.filter((part) => part.orderId === selected.id)
    : [];

  const handleStatusSelect = (next: string) => {
    if (!selected) return;
    const requiresConfirmation =
      (next === 'entregada' && selected.dueCents > 0) ||
      selected.status === 'entregada' ||
      selected.status === 'cancelada';
    if (next === 'cancelada' || !requiresConfirmation) {
      void changeStatus(next);
    } else {
      setPendingStatus(next);
    }
  };

  const inspectionUrl = selected && detail && !detail.quote && (selected.status === 'nueva' || selected.status === 'proceso')
    ? buildInspectionWhatsApp({ phone: contactPhone?.trim() || selected.phone, name: selected.firstName, device: [selected.brand, selected.model].filter(Boolean).join(' '), folio: folio(selected.id), shop: settings.workshopName?.trim() || 'SalvaCell' })
    : null;

  const whatsappUrl =
    selected && detail
      ? buildWhatsAppUrl({
          id: selected.id,
          firstName: selected.firstName,
          lastName: selected.lastName,
          phone: selected.phone,
          brand: selected.brand,
          model: selected.model,
          repairType: selected.repairType,
          problem: selected.problem,
          status: selected.status || 'nueva',
          dueCents: selected.dueCents,
          totalCents: selected.totalCents,
          currency: selected.currency,
          quote: detail.quote,
          workshopName: settings.workshopName,
        })
      : null;

  return (
    <>
      {selected && detail && !editor && (
        <Modal
          sheet
          title={`${selected.brand} ${selected.model}`}
          eyebrow={`${detail.quote ? 'PRESUPUESTO' : 'ORDEN'} ${folio(selected.id, detail.quote)}`}
          close={() => setDetail(null)}
        >
          <div className="detail-body">
            <div className="detail-meta">
              <span>
                <Clock size={15} />
                {orderDate(selected, true)}
              </span>
              {!detail.quote && <Badge status={selected.status!} />}
            </div>

            {!detail.quote && (
              <section className="order-detail-at-a-glance" aria-label="Estado y saldo de la orden">
                <div>
                  <span>Estado actual</span>
                  <strong>{statusLabels[selected.status!]}</strong>
                </div>
                <div>
                  <span>Saldo pendiente</span>
                  <strong className={selected.dueCents > 0 ? 'due' : 'paid'}>
                    {money(selected.dueCents, selected.currency)}
                  </strong>
                </div>
              </section>
            )}

            {!detail.quote && (
              <div
                className="quick-status-bar"
                role="group"
                aria-label="Cambio rápido de estado"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                  padding: '8px 10px',
                  borderRadius: '10px',
                  background: 'var(--surface-muted, rgba(128,128,128,0.08))',
                  alignItems: 'center',
                }}
              >
                <small style={{ fontWeight: 600, marginRight: '4px', opacity: 0.75 }}>
                  Estado:
                </small>
                {(['nueva', 'proceso', 'esperando_refaccion', 'terminada', 'entregada'] as const).map(
                  (st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={busy}
                      className={
                        'sc-button ' + (selected.status === st ? 'primary small' : 'secondary small')
                      }
                      onClick={() => handleStatusSelect(st)}
                    >
                      {statusLabels[st]}
                    </button>
                  )
                )}
              </div>
            )}

            {warrantyUntil && (
              <div className="notice">
                <ShieldCheck size={17} />
                Garantía hasta {warrantyUntil}
              </div>
            )}

            <div
              className="client-block"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div className="client-avatar">
                  {selected.firstName.slice(0, 1)}
                  {selected.lastName.slice(0, 1)}
                </div>
                <div>
                  <h3>
                    {selected.firstName} {selected.lastName}
                  </h3>
                  <a href={'tel:' + selected.phone.replace(/[^+\d]/g, '')}>{selected.phone}</a>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                {inspectionUrl && (
                  <a href={inspectionUrl} target="_blank" rel="noopener noreferrer" className="sc-button secondary small" title="Abre el mensaje de inicio de revisión sin enviarlo">
                    <MessageCircle size={16} />
                    Avisar por WhatsApp
                  </a>
                )}
                {whatsappUrl && !inspectionUrl && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sc-button secondary small"
                    title="Abrir conversación en WhatsApp con mensaje prellenado"
                  >
                    <MessageCircle size={16} />
                    WhatsApp
                  </a>
                )}
                {selected.phone.replace(/\D/g, '').length >= 10 && (
                  <a
                    href={'tel:' + selected.phone.replace(/[^+\d]/g, '')}
                    className="sc-button secondary small"
                    title="Llamar al cliente"
                  >
                    <Phone size={16} />
                    Llamar
                  </a>
                )}
              </div>
            </div>

            <div className="detail-sensitive">
              <button
                className="link-button"
                onClick={() => {
                  if (unlock !== null) {
                    setUnlock(null);
                    return;
                  }
                  setUnlockPin('');
                  setUnlockError('');
                  setUnlockDialog(true);
                }}
              >
                {unlock === null
                  ? 'Mostrar código de desbloqueo'
                  : 'Ocultar código de desbloqueo'}
              </button>
              {unlock !== null && <code>{unlock || 'Sin código registrado'}</code>}
            </div>

            <div className="cost-box">
              <h3>Importes · {selected.currency}</h3>
              {selected.customerTotalCents !== null &&
              selected.customerTotalCents !== undefined ? (
                <div>
                  <span>Total acordado con el cliente</span>
                  <strong>{money(selected.totalCents, selected.currency)}</strong>
                </div>
              ) : (
                <>
                  {[
                    [
                      selected.legacyOrderNumber
                        ? 'Importe anterior sin desglose'
                        : 'Servicio / mano de obra',
                      selected.serviceCents,
                    ],
                    ['Refacciones', selected.partsCents],
                    [
                      `Revisión${selected.applyReview ? ' · ' + money(selected.reviewUsdCents, 'USD') : ''}`,
                      selected.reviewCents,
                    ],
                  ].map(([l, n]) => (
                    <div key={l}>
                      <span>{l}</span>
                      <strong>{money(Number(n), selected.currency)}</strong>
                    </div>
                  ))}
                  <div className="cost-total">
                    <span>Total</span>
                    <strong>{money(selected.totalCents, selected.currency)}</strong>
                  </div>
                </>
              )}
              {!detail.quote && (
                <>
                  <div>
                    <span>Anticipo incluido en cobrado</span>
                    <strong>{money(selected.depositCents, selected.currency)}</strong>
                  </div>
                  <div>
                    <span>Cobrado</span>
                    <strong>{money(selected.paidCents, selected.currency)}</strong>
                  </div>
                  <div className="cost-due">
                    <span>Adeudo</span>
                    <strong>{money(selected.dueCents, selected.currency)}</strong>
                  </div>
                </>
              )}
            </div>

            <Accordion
              key={`${selected.id}-${detail.quote ? 'quote' : 'order'}`}
              className="order-detail-accordion"
              aria-label="Secciones del detalle"
              allowsMultipleExpanded
              defaultExpandedKeys={
                detail.quote || relatedParts.length > 0 ? ['work', 'parts'] : ['work']
              }
            >
              <Accordion.Item id="work">
                <Accordion.Heading>
                  <Accordion.Trigger>
                    <span className="order-accordion-title">
                      Datos y reparaciones
                      <small>Problema, notas, diagnóstico y trabajos</small>
                    </span>
                    <Accordion.Indicator>
                      <ChevronDown size={17} />
                    </Accordion.Indicator>
                  </Accordion.Trigger>
                </Accordion.Heading>
                <Accordion.Panel>
                  <Accordion.Body>
                    <dl className="detail-info">
                      {[
                        ...(selected.legacyOrderNumber
                          ? [
                              ['Folio anterior', selected.legacyOrderNumber],
                              ['Estado anterior', selected.legacyStatus || 'Pendiente'],
                            ]
                          : []),
                        ['Problema reportado', selected.problem || 'Sin problema registrado'],
                        ['Proceso a realizar', selected.repairType || 'Por definir'],
                        ['Notas del taller', selected.notes || 'Sin notas'],
                        ...(selected.quoteId
                          ? [['Presupuesto de origen', folio(selected.quoteId, true)]]
                          : []),
                      ].map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                    {!detail.quote && relatedRepairs.length > 0 && (
                      <section className="order-repair-lines">
                        <h3>Trabajos registrados</h3>
                        {relatedRepairs.map((line, index) => (
                          <article key={line.id}>
                            <strong>
                              {line.position + 1}. {line.repairType || `Trabajo ${index + 1}`}
                            </strong>
                            {line.problem && (
                              <p>
                                <b>Problema:</b> {line.problem}
                              </p>
                            )}
                            {line.diagnosis && (
                              <p>
                                <b>Diagnóstico:</b> {line.diagnosis}
                              </p>
                            )}
                            {line.solution && (
                              <p>
                                <b>Solución:</b> {line.solution}
                              </p>
                            )}
                            {line.customerTotalCents !== null &&
                            line.customerTotalCents !== undefined ? (
                              <small>
                                Total acordado:{' '}
                                {money(line.customerTotalCents, selected.currency)}
                              </small>
                            ) : (
                              <small>
                                Mano de obra {money(line.serviceCents, selected.currency)} ·
                                Refacción cobrada {money(line.partsCents, selected.currency)}
                              </small>
                            )}
                            {line.partName && (
                              <small>
                                Requiere: {line.partName}
                                {line.partCostCents === null
                                  ? ' · costo pendiente'
                                  : ` · costo interno ${money(line.partCostCents, selected.currency)}`}
                                {line.supplierName ? ` · ${line.supplierName}` : ''}
                              </small>
                            )}
                          </article>
                        ))}
                      </section>
                    )}
                  </Accordion.Body>
                </Accordion.Panel>
              </Accordion.Item>

              <Accordion.Item id="parts">
                <Accordion.Heading>
                  <Accordion.Trigger>
                    <span className="order-accordion-title">
                      Refacciones y cotizaciones
                      <small>Solicitudes, respuestas de proveedores y evidencia</small>
                    </span>
                    <Accordion.Indicator>
                      <ChevronDown size={17} />
                    </Accordion.Indicator>
                  </Accordion.Trigger>
                </Accordion.Heading>
                <Accordion.Panel>
                  <Accordion.Body>
                    <SupplierQuoteWorkflow
                      record={selected}
                      isBudget={detail.quote}
                      repairs={relatedRepairs}
                      partRequests={relatedParts}
                      suppliers={suppliers}
                      requests={priceRequests}
                      requestSuppliers={priceRequestSuppliers}
                      responses={supplierResponses}
                      inboxMessages={supplierInboxMessages}
                      quick={quick}
                      waitMinutes={settings.quoteResponseWaitMinutes ?? 20}
                    />
                    {!detail.quote && (
                      <>
                        <PhotoEvidence orderId={selected.id} />
                        <PartDetail
                          order={selected}
                          parts={relatedParts}
                          add={() => {
                            setPartOrder(selected.id);
                            setDetail(null);
                          }}
                          edit={(part) => {
                            setPartEdit(part.id);
                            setDetail(null);
                          }}
                        />
                      </>
                    )}
                  </Accordion.Body>
                </Accordion.Panel>
              </Accordion.Item>

              {!detail.quote && (
                <Accordion.Item id="followup">
                  <Accordion.Heading>
                    <Accordion.Trigger>
                      <span className="order-accordion-title">
                        Estado y garantía
                        <small>Seguimiento operativo de esta orden</small>
                      </span>
                      <Accordion.Indicator>
                        <ChevronDown size={17} />
                      </Accordion.Indicator>
                    </Accordion.Trigger>
                  </Accordion.Heading>
                  <Accordion.Panel>
                    <Accordion.Body>
                      <div className="status-control">
                        <label htmlFor="order-status">Estado de la orden</label>
                        <select
                          id="order-status"
                          disabled={busy}
                          value={selected.status}
                          onChange={(event) => handleStatusSelect(event.target.value)}
                        >
                          {Object.entries(statusLabels).map(([s, l]) => (
                            <option value={s} key={s}>
                              {l}
                            </option>
                          ))}
                        </select>
                      </div>
                      {warrantyClaims.some((claim) => claim.orderId === selected.id) && (
                        <section className="order-warranty-history">
                          <h3>Seguimientos de garantía</h3>
                          {warrantyClaims
                            .filter((claim) => claim.orderId === selected.id)
                            .map((claim) => (
                              <article key={claim.id}>
                                <div>
                                  <strong>{claim.status.replaceAll('_', ' ')}</strong>
                                  <small>
                                    {date(claim.createdAt, true)} · {claim.reason}
                                  </small>
                                  {claim.outcome && <p>{claim.outcome}</p>}
                                </div>
                                <button
                                  className="link-button"
                                  disabled={busy}
                                  onClick={() => openWarranty(selected.id, claim.id)}
                                >
                                  Actualizar
                                </button>
                              </article>
                            ))}
                        </section>
                      )}
                    </Accordion.Body>
                  </Accordion.Panel>
                </Accordion.Item>
              )}

              {!detail.quote && (
                <Accordion.Item id="movements">
                  <Accordion.Heading>
                    <Accordion.Trigger>
                      <span className="order-accordion-title">
                        Movimientos de cobro
                        <small>Pagos, cancelaciones y devoluciones</small>
                      </span>
                      <Accordion.Indicator>
                        <ChevronDown size={17} />
                      </Accordion.Indicator>
                    </Accordion.Trigger>
                  </Accordion.Heading>
                  <Accordion.Panel>
                    <Accordion.Body>
                      <div className="detail-payments">
                        <h3>Movimientos</h3>
                        {paymentHistory?.orderId === selected.id && paymentHistory.loading && (
                          <p role="status" className="muted">
                            Cargando movimientos...
                          </p>
                        )}
                        {paymentHistory?.orderId === selected.id && paymentHistory.error && (
                          <p role="alert" className="form-error">
                            {paymentHistory.error}
                          </p>
                        )}
                        {orderPayments.map((p) => (
                          <div key={`payment-${p.id}`}>
                            <span>
                              {paymentLabel(p.kind)} · {methods[p.method] || p.method}
                              <small>
                                {paymentDate(p, true)}
                                {p.notes && ' · ' + p.notes}
                              </small>
                            </span>
                            <span className="payment-actions">
                              <strong className={p.voidedAt ? 'muted' : ''}>
                                {money(p.amountCents, selected.currency)}
                              </strong>
                              {p.voidedAt ? (
                                <small className="due">Anulado</small>
                              ) : (
                                <button
                                  className="link-button"
                                  disabled={busy}
                                  onClick={() => {
                                    setVoidReason('');
                                    setPaymentToVoid(p);
                                  }}
                                >
                                  Anular
                                </button>
                              )}
                            </span>
                          </div>
                        ))}
                        {orderResolutions
                          .filter((item) => item.orderId === selected.id)
                          .map((item) => (
                            <div key={`resolution-${item.id}`}>
                              <span>
                                {item.kind === 'cancel' ? 'Cancelación' : 'Devolución'}
                                {item.method ? ` · ${methods[item.method] || item.method}` : ''}
                                <small>
                                  {item.createdAt.slice(0, 16).replace('T', ' ')} · {item.reason}
                                </small>
                              </span>
                              <strong>
                                {item.kind === 'refund' ? '−' : ''}
                                {money(item.amountCents, selected.currency)}
                              </strong>
                            </div>
                          ))}
                        {paymentHistory?.orderId === selected.id &&
                          !paymentHistory.loading &&
                          !paymentHistory.error &&
                          !orderPayments.length &&
                          !orderResolutions.some((item) => item.orderId === selected.id) && (
                            <p className="muted">Aún no se han registrado movimientos.</p>
                          )}
                      </div>
                    </Accordion.Body>
                  </Accordion.Panel>
                </Accordion.Item>
              )}
            </Accordion>

            {detail.quote && selected.convertedOrderId && (
              <div className="notice">
                <CheckCircle2 size={18} />
                Convertido en {folio(selected.convertedOrderId)}
              </div>
            )}
          </div>

          <div className="dialog-actions">
            {detail.quote && (
              <div className="quote-dialog-actions">
                <button
                  className="sc-button secondary"
                  onClick={() => print({ type: 'quote', quote: selected })}
                >
                  <Printer size={17} />
                  Imprimir presupuesto
                </button>
              </div>
            )}
            {!detail.quote && (
              <button
                className="sc-button secondary"
                onClick={() => print({ type: 'order', order: selected })}
              >
                <Printer size={17} />
                Imprimir ticket del local
              </button>
            )}
            {!detail.quote && (
              <button type="button" className="sc-button secondary" onClick={() => print({ type: 'order', order: selected, audience: 'customer' })}>
                <Printer size={17} />
                Imprimir ticket del cliente
              </button>
            )}
            {!detail.quote && (
              <button type="button" className="sc-button secondary" onClick={() => print({ type: 'responsiva', order: selected })}>
                <Printer size={17} />
                Imprimir responsiva
              </button>
            )}
            {!detail.quote && selected.status === 'entregada' && (
              <button
                className="sc-button secondary"
                onClick={() => print({ type: 'delivery', order: selected })}
              >
                <Printer size={17} />
                Ticket de entrega
              </button>
            )}
            {!detail.quote && selected.status !== 'cancelada' && (
              <button
                className="sc-button secondary"
                disabled={busy}
                onClick={() => openWarranty(selected.id)}
              >
                <ShieldCheck size={17} />
                Registrar seguimiento de garantía
              </button>
            )}
            {!detail.quote && selected.status !== 'cancelada' && (
              <button
                className="sc-button secondary"
                disabled={busy}
                onClick={() => openResolution(selected.id)}
              >
                <ShieldCheck size={17} />
                Cancelar / devolver
              </button>
            )}
            {(!detail.quote || !selected.convertedOrderId) && (
              <button
                className="sc-button secondary"
                disabled={busy}
                onClick={() => setEditor({ quote: detail.quote, record: selected })}
              >
                <Pencil size={16} />
                Editar
              </button>
            )}
            {detail.quote ? (
              selected.convertedOrderId ? (
                <button
                  className="sc-button primary"
                  onClick={() => {
                    navigate();
                    setDetail({ id: selected.convertedOrderId!, quote: false });
                  }}
                >
                  Abrir orden
                </button>
              ) : (
                <button
                  className="sc-button primary"
                  disabled={busy}
                  onClick={async () => {
                    const r = await quick(
                      {
                        action: 'convertQuote',
                        id: selected.id,
                        revision: selected.revision,
                        requestKey: crypto.randomUUID(),
                      },
                      'Presupuesto convertido en orden'
                    );
                    if (r) {
                      navigate();
                      setFilter('nueva');
                      setDetail({ id: r.id, quote: false });
                    }
                  }}
                >
                  {busy ? (
                    <LoaderCircle size={17} className="spin" />
                  ) : (
                    <ClipboardList size={17} />
                  )}
                  Convertir en orden
                </button>
              )
            ) : (
              <button
                className="sc-button primary"
                disabled={selected.dueCents <= 0 || busy}
                onClick={() => setPayOrder(selected.id)}
              >
                <Wallet size={17} />
                {selected.dueCents > 0 ? 'Registrar pago' : 'Liquidada'}
              </button>
            )}
          </div>
        </Modal>
      )}

      {pendingStatus && selected && (
        <Modal
          title={
            pendingStatus === 'entregada' ? 'Confirmar entrega' : 'Reabrir orden cerrada'
          }
          eyebrow={`ORDEN ${folio(selected.id)}`}
          close={() => {
            if (!busy) setPendingStatus(null);
          }}
        >
          <div className="form-body">
            {pendingStatus === 'entregada' && selected.dueCents > 0 && (
              <p>
                Esta orden tiene un adeudo de{' '}
                <strong>{money(selected.dueCents, selected.currency)}</strong>. Si continúas,
                quedará como entregada y el saldo seguirá pendiente de cobro.
              </p>
            )}
            {(selected.status === 'entregada' || selected.status === 'cancelada') && (
              <p>
                Esta orden está cerrada. Si continúas, se reabrirá para permitir cambios de
                estado.
              </p>
            )}
          </div>
          <div className="dialog-actions">
            <button
              type="button"
              className="sc-button secondary"
              disabled={busy}
              onClick={() => setPendingStatus(null)}
            >
              Conservar estado
            </button>
            <button
              type="button"
              className="sc-button primary"
              disabled={busy}
              onClick={() => {
                const next = pendingStatus;
                setPendingStatus(null);
                void changeStatus(next, true);
              }}
            >
              {busy
                ? 'Guardando…'
                : pendingStatus === 'entregada'
                  ? 'Confirmar entrega'
                  : 'Confirmar reapertura'}
            </button>
          </div>
        </Modal>
      )}

      {unlockDialog && selected && (
        <Modal
          title="Ver código de desbloqueo"
          eyebrow={`ORDEN ${folio(selected.id)}`}
          close={() => {
            if (!unlockBusy) {
              setUnlockDialog(false);
              setUnlockPin('');
              setUnlockError('');
            }
          }}
        >
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (unlockBusy) return;
              setUnlockBusy(true);
              setUnlockError('');
              try {
                setUnlock(await revealUnlock(selected.id, unlockPin));
                setUnlockDialog(false);
                setUnlockPin('');
              } catch (error) {
                setUnlockError(
                  error instanceof Error ? error.message : 'No se pudo mostrar el código.'
                );
              } finally {
                setUnlockBusy(false);
              }
            }}
          >
            <div className="form-body">
              <p>
                Ingresa el PIN del taller para mostrar el dato privado. Si el PIN no está
                activo, deja el campo vacío.
              </p>
              <Field label="PIN del taller">
                <input
                  autoFocus
                  inputMode="numeric"
                  type="password"
                  value={unlockPin}
                  onChange={(event) => setUnlockPin(event.target.value)}
                  autoComplete="off"
                />
              </Field>
              {unlockError && (
                <p className="form-error" role="alert">
                  {unlockError}
                </p>
              )}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="sc-button secondary"
                disabled={unlockBusy}
                onClick={() => {
                  setUnlockDialog(false);
                  setUnlockPin('');
                  setUnlockError('');
                }}
              >
                Cancelar
              </button>
              <button type="submit" className="sc-button primary" disabled={unlockBusy}>
                {unlockBusy ? 'Verificando…' : 'Mostrar código'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {paymentToVoid && (
        <Modal
          title="Anular pago"
          eyebrow={`${paymentLabel(paymentToVoid.kind)} · ${money(paymentToVoid.amountCents, selected?.currency || settings.defaultCurrency)}`}
          close={() => {
            if (!busy) {
              setPaymentToVoid(null);
              setVoidReason('');
            }
          }}
        >
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (!paymentToVoid || !voidReason.trim() || busy) return;
              const result = await quick(
                {
                  action: 'voidPayment',
                  id: paymentToVoid.id,
                  confirmation: 'ANULAR',
                  reason: voidReason.trim(),
                },
                'Pago anulado'
              );
              if (result) {
                setPaymentToVoid(null);
                setVoidReason('');
              }
            }}
          >
            <div className="form-body">
              <p>
                El movimiento quedará marcado como anulado y conservará el motivo en la
                bitácora.
              </p>
              <Field label="Motivo de anulación">
                <textarea
                  autoFocus
                  required
                  maxLength={500}
                  rows={3}
                  value={voidReason}
                  onChange={(event) => setVoidReason(event.target.value)}
                  placeholder="Describe por qué se corrige este pago"
                />
              </Field>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="sc-button secondary"
                disabled={busy}
                onClick={() => {
                  setPaymentToVoid(null);
                  setVoidReason('');
                }}
              >
                Conservar pago
              </button>
              <button
                type="submit"
                className="sc-button danger"
                disabled={busy || !voidReason.trim()}
              >
                {busy ? 'Anulando…' : 'Confirmar anulación'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
