'use client';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { AlertTriangle, Check, ChevronDown, Edit3, MessageCircle, Minus, Package, Plus, Printer, Search, ShoppingCart, Trash2, X } from 'lucide-react';
import { Accordion, Button, Label, SearchField, ToggleButton, ToggleButtonGroup } from '@heroui/react';
import { type BootData, type Currency, type Product, type Sale, type Settings, money, date, saleFolio, folio } from '@/lib/types';
import { methods, normalize } from '@/lib/format';
import { normalizeWhatsAppPhone } from '@/lib/whatsapp';
import { Field, Modal } from '@/lib/ui';
import { orderDetailSchema, orderPageSchema, type OrderListItem } from '@/shared/contracts/orders';
import { saleDetailSchema } from '@/shared/contracts/sales';

type Mutation = Record<string, unknown>;
type Result = { id: number; data: BootData; refreshPending?: boolean };

function InventoryMobileList({ products, suppliers, onAdjust, onEdit }: { products: Product[]; suppliers: BootData['suppliers']; onAdjust: (product: Product) => void; onEdit: (product: Product) => void }) {
  return <Accordion className="catalog-mobile-list" aria-label="Inventario de accesorios">{products.map(product => {
    const margin = product.costCents === null || product.priceCents === null || !product.priceCents ? null : Math.round((product.priceCents - product.costCents) / product.priceCents * 100);
    return <Accordion.Item key={product.id} id={`catalog-product-${product.id}`}>
      <Accordion.Heading><Accordion.Trigger><span className="catalog-mobile-summary"><span><strong>{product.name}</strong><small>{product.category || 'Sin categoría'} · {product.sku || 'Sin código'}</small></span><span className="catalog-mobile-meta"><strong>{product.priceCents === null ? 'Sin precio' : money(product.priceCents, product.currency)}</strong><small className={product.stock !== null && product.minimumStock !== null && product.stock <= product.minimumStock ? 'due' : ''}>{product.stock === null ? 'Pendiente de conteo' : `${product.stock} en existencia`}</small></span></span><Accordion.Indicator><ChevronDown size={16} /></Accordion.Indicator></Accordion.Trigger></Accordion.Heading>
      <Accordion.Panel><Accordion.Body><dl className="catalog-mobile-details">{product.glassCompatibility && <div><dt>Compatibilidad</dt><dd>{product.glassCompatibility}</dd></div>}<div><dt>Proveedor(es)</dt><dd>{product.supplierIds.map(id => suppliers.find(s => s.id === id)?.name).filter(Boolean).join(', ') || 'Sin proveedor asignado'}</dd></div><div><dt>Costo de compra</dt><dd>{product.costCents === null ? 'No registrado' : money(product.costCents, product.currency)}</dd></div><div><dt>Stock mínimo</dt><dd>{product.minimumStock === null ? 'No definido' : product.minimumStock}</dd></div><div><dt>Margen</dt><dd>{margin === null ? '—' : `${margin}%`}</dd></div><div><dt>Disponibilidad</dt><dd><span className={`sc-badge ${product.active ? 'terminada' : 'inactivo'}`}>{product.active ? 'Activo' : 'Inactivo'}</span></dd></div></dl><div className="catalog-mobile-actions"><button type="button" className="sc-button secondary small" onClick={() => onAdjust(product)}>Ajustar existencia</button><button type="button" className="row-button" aria-label={`Editar ${product.name}`} onClick={() => onEdit(product)}><Edit3 size={16} /></button></div></Accordion.Body></Accordion.Panel>
    </Accordion.Item>;
  })}</Accordion>;
}

export function PosView({ data, mutate, notify, printSale, actorId = null, canManageInventory = true, canSearchOrders = true, catalogOnly = false, onOpenInventory, assistantDraft, clearAssistantDraft = () => { } }: { data: BootData; mutate: (p: Mutation) => Promise<Result>; notify: (s: string) => void; printSale: (s: Sale) => void; actorId?: number | null; canManageInventory?: boolean; canSearchOrders?: boolean; catalogOnly?: boolean; onOpenInventory?: () => void; assistantDraft?: Record<string, string> | null; clearAssistantDraft?: () => void }) {
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('todas');
  const [orderQuery, setOrderQuery] = useState('');
  const [orderResults, setOrderResults] = useState<OrderListItem[]>([]);
  const [orderResultsKey, setOrderResultsKey] = useState('');
  const [orderSearchError, setOrderSearchError] = useState('');
  const [orderSearchErrorKey, setOrderSearchErrorKey] = useState('');
  const [orderSearchLoadingKey, setOrderSearchLoadingKey] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<OrderListItem | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [customerFilter, setCustomerFilter] = useState('');
  const [orderPayment, setOrderPayment] = useState('');
  const [cart, setCart] = useState<Record<number, number>>({});
  const [method, setMethod] = useState('efectivo');
  const [discount, setDiscount] = useState('');
  const [showDiscount, setShowDiscount] = useState(false);
  const [received, setReceived] = useState('');
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [salesSearch, setSalesSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Product | null | undefined>(undefined);
  const [saleToVoid, setSaleToVoid] = useState<Sale | null>(null);
  const [voidConfirmation, setVoidConfirmation] = useState('');
  const [voidReason, setVoidReason] = useState('');
  const [cartDraftReady, setCartDraftReady] = useState(false);
  const [restoringOrderId, setRestoringOrderId] = useState<number | null>(null);
  const [restoringOrderPayment, setRestoringOrderPayment] = useState('');
  const [pendingTicketSaleId, setPendingTicketSaleId] = useState<number | null>(null);
  const [ticketRecoveryBusy, setTicketRecoveryBusy] = useState(false);
  const [ticketRecoveryError, setTicketRecoveryError] = useState('');
  const requestKey = useRef(crypto.randomUUID());
  const cartDraftStorageKey = actorId && actorId > 0 ? `salvacel.pos.cart.v1:${actorId}` : null;
  const orderSearchQuery = orderQuery.trim();

  useEffect(() => {
    const controller = new AbortController();
    // Reset account-scoped state before hydrating the next account's session draft.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCart({});
    setSelectedOrder(null);
    setSelectedCustomerId(null);
    setRestoringOrderId(null);
    setRestoringOrderPayment('');
    setOrderPayment('');
    setDiscount('');
    setReceived('');
    setNotes('');
    setPendingTicketSaleId(null);
    setTicketRecoveryError('');
    setCartDraftReady(false);
    if (catalogOnly || !cartDraftStorageKey) {
      setCartDraftReady(true);
      return () => controller.abort();
    }
    try {
      const raw = sessionStorage.getItem(cartDraftStorageKey);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && 'version' in parsed && parsed.version === 1) {
          const draft = parsed as Record<string, unknown>;
          const savedCart = draft.cart && typeof draft.cart === 'object' && !Array.isArray(draft.cart) ? draft.cart as Record<string, unknown> : {};
          const safeCart = Object.fromEntries(Object.entries(savedCart).flatMap(([id, quantity]) => {
            const productId = Number(id);
            const count = Number(quantity);
            return Number.isSafeInteger(productId) && productId > 0 && Number.isSafeInteger(count) && count > 0 && count <= 100 ? [[productId, count]] : [];
          }));
          setCart(safeCart);
          setDiscount(typeof draft.discount === 'string' ? draft.discount.slice(0, 24) : '');
          setMethod(typeof draft.method === 'string' ? draft.method.slice(0, 40) : 'efectivo');
          setSelectedCustomerId(Number.isSafeInteger(draft.selectedCustomerId) && Number(draft.selectedCustomerId) > 0 ? Number(draft.selectedCustomerId) : null);
          setReceived(typeof draft.received === 'string' ? draft.received.slice(0, 24) : '');
          setNotes(typeof draft.notes === 'string' ? draft.notes.slice(0, 1000) : '');
          setShowDiscount(draft.showDiscount === true);
          setShowNotes(draft.showNotes === true);
          setSalesSearch('');
          if (typeof draft.requestKey === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(draft.requestKey)) requestKey.current = draft.requestKey;
          const pendingId = Number(draft.pendingTicketSaleId);
          setPendingTicketSaleId(Number.isSafeInteger(pendingId) && pendingId > 0 ? pendingId : null);
          const selectedOrderId = Number(draft.selectedOrderId);
          const savedPayment = typeof draft.orderPayment === 'string' ? draft.orderPayment.slice(0, 24) : '';
          if (canSearchOrders && Number.isSafeInteger(selectedOrderId) && selectedOrderId > 0) {
            setRestoringOrderId(selectedOrderId);
            setRestoringOrderPayment(savedPayment);
            void (async () => {
              try {
                const response = await fetch(`/api/orders/${selectedOrderId}`, { cache: 'no-store', signal: controller.signal });
                if (!response.ok) return;
                const parsedOrder = orderDetailSchema.safeParse(await response.json());
                if (controller.signal.aborted || !parsedOrder.success || parsedOrder.data.dueCents <= 0) return;
                setSelectedOrder(parsedOrder.data);
                setOrderPayment(savedPayment);
              } catch { /* The cart stays recoverable; an order payment needs a fresh selection. */ }
              finally {
                if (!controller.signal.aborted) setRestoringOrderId(null);
              }
            })();
          }
        }
      }
    } catch { /* Storage may be disabled or contain an unreadable draft. */ }
    setCartDraftReady(true);
    return () => controller.abort();
  }, [canSearchOrders, cartDraftStorageKey, catalogOnly]);

  useEffect(() => {
    if (!cartDraftReady || !cartDraftStorageKey || catalogOnly) return;
    const hasDraft = Object.keys(cart).length || selectedOrder || selectedCustomerId || pendingTicketSaleId;
    try {
      if (!hasDraft) {
        sessionStorage.removeItem(cartDraftStorageKey);
        return;
      }
      sessionStorage.setItem(cartDraftStorageKey, JSON.stringify({
      version: 1, cart, discount, method, selectedOrderId: selectedOrder?.id ?? restoringOrderId,
        selectedCustomerId, orderPayment: selectedOrder?.id || restoringOrderId ? orderPayment || restoringOrderPayment : orderPayment, received, notes, showDiscount, showNotes,
        pendingTicketSaleId, requestKey: requestKey.current,
      }));
    } catch { /* POS remains usable if the browser blocks session storage. */ }
  }, [cartDraftReady, cartDraftStorageKey, catalogOnly, cart, discount, method, selectedOrder, restoringOrderId, restoringOrderPayment, selectedCustomerId, orderPayment, received, notes, showDiscount, showNotes, pendingTicketSaleId]);

  async function recoverTicket(saleId: number) {
    setTicketRecoveryBusy(true);
    setTicketRecoveryError('');
    try {
      const response = await fetch(`/api/sales/${saleId}`, { cache: 'no-store' });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudo recuperar el ticket.';
        throw new Error(message);
      }
      const parsed = saleDetailSchema.safeParse(payload);
      if (!parsed.success) throw new Error('El servidor devolvió un ticket con formato inesperado.');
      const sale = parsed.data as Sale;
      setPendingTicketSaleId(null);
      requestKey.current = crypto.randomUUID();
      printSale(sale);
      notify(`${saleFolio(sale.id)} recuperada para imprimir`);
    } catch (cause) {
      setTicketRecoveryError(cause instanceof Error ? cause.message : 'No se pudo recuperar el ticket.');
    } finally {
      setTicketRecoveryBusy(false);
    }
  }

  useEffect(() => {
    if (catalogOnly || !orderSearchQuery || !canSearchOrders) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setOrderSearchLoadingKey(orderSearchQuery);
      void (async () => {
        try {
          const params = new URLSearchParams({ query: orderSearchQuery, dueOnly: 'true', limit: '12', sort: 'date', direction: 'desc' });
          const response = await fetch(`/api/orders?${params}`, { cache: 'no-store', signal: controller.signal });
          const payload: unknown = await response.json();
          if (!response.ok) {
            const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'No se pudieron buscar órdenes con adeudo.';
            throw new Error(message);
          }
          const parsed = orderPageSchema.safeParse(payload);
          if (!parsed.success) throw new Error('El servidor devolvió una lista de órdenes con un formato inesperado.');
          setOrderResults(parsed.data.items);
          setOrderResultsKey(orderSearchQuery);
          setOrderSearchError('');
          setOrderSearchErrorKey('');
        } catch (cause) {
          if (cause instanceof DOMException && cause.name === 'AbortError') return;
          setOrderSearchError(cause instanceof Error ? cause.message : 'No se pudieron buscar órdenes con adeudo.');
          setOrderSearchErrorKey(orderSearchQuery);
          setOrderResults([]);
          setOrderResultsKey(orderSearchQuery);
        } finally {
          if (!controller.signal.aborted) setOrderSearchLoadingKey('');
        }
      })();
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [catalogOnly, canSearchOrders, orderSearchQuery]);

  const sellableProducts = data.products.filter(
    (p): p is Product & { priceCents: number; stock: number } =>
      !!p.active && p.priceCents !== null && p.priceCents > 0 && p.stock !== null
  );
  const categories = Array.from(
    new Set(sellableProducts.map(p => (p.category || '').trim()).filter(Boolean))
  );
  const activeCategory =
    selectedCategory === 'todas' || categories.includes(selectedCategory)
      ? selectedCategory
      : 'todas';
  const active = sellableProducts.filter(
    p =>
      (activeCategory === 'todas' || (p.category || '').trim() === activeCategory) &&
      normalize([p.name, p.sku, p.category].join(' ')).includes(normalize(query))
  );
  const lines = Object.entries(cart)
    .map(([id, quantity]) => ({ product: data.products.find(p => p.id === Number(id)), quantity }))
    .filter(
      (x): x is { product: Product & { priceCents: number; stock: number }; quantity: number } =>
        !!x.product && x.product.priceCents !== null && x.product.stock !== null && x.quantity > 0
    );

  const orderResultsForQuery = orderResultsKey === orderSearchQuery ? orderResults : [];
  const visibleOrderSearchError =
    orderSearchErrorKey === orderSearchQuery
      ? orderSearchError
      : !canSearchOrders && orderSearchQuery
        ? 'Tu cuenta no tiene permiso para consultar adeudos de órdenes.'
        : '';
  const visibleOrderSearchLoading = !!orderSearchQuery && orderSearchLoadingKey === orderSearchQuery;
  const orderPaymentCents = Math.round(Number(orderPayment || 0) * 100);
  const cartCurrency = lines[0]?.product.currency || selectedOrder?.currency || data.settings.defaultCurrency;
  const accessoriesTotal = lines.reduce((n, l) => n + l.product.priceCents * l.quantity, 0);
  const discountCents = Math.round(Number(discount || 0) * 100);
  const total = Math.max(0, accessoriesTotal - discountCents + orderPaymentCents);
  const receivedCents = Math.round(Number(received || 0) * 100);
  const change = Math.max(0, receivedCents - total);
  const checkoutHint = !lines.length && !orderPaymentCents
    ? 'Agrega accesorios o selecciona una orden con adeudo para habilitar el cobro.'
    : orderPaymentCents > (selectedOrder?.dueCents || 0)
      ? selectedOrder
        ? 'El abono supera el saldo pendiente de la orden.'
        : 'Selecciona una orden con saldo pendiente antes de capturar un abono.'
      : method === 'efectivo' && receivedCents < total
        ? `Captura el efectivo recibido para cubrir el total de ${money(total, cartCurrency)}.`
        : '';
  const matchingOrders = orderResultsForQuery;
  const activeMethods = data.paymentMethods.filter(item => item.active);
  const filteredCustomers = data.customers.filter(customer => {
    if (customer.id === selectedCustomerId) return true;
    if (!customerFilter.trim()) return true;
    return normalize(
      `${customer.firstName} ${customer.lastName} ${customer.phone} ${customer.phoneAdditional}`
    ).includes(normalize(customerFilter));
  });
  const totalCartItems = lines.reduce((n, l) => n + l.quantity, 0);
  const filteredSales = data.sales.filter(s => {
    if (!salesSearch.trim()) return true;
    const text = [
      saleFolio(s.id),
      methods[s.method] || s.method,
      s.notes,
      ...s.items.map(i => i.productName),
      ...(s.orderId ? [folio(s.orderId)] : []),
    ].join(' ');
    return normalize(text).includes(normalize(salesSearch));
  });

  function add(p: Product) {
    setError('');
    if (p.priceCents === null || p.stock === null || p.priceCents <= 0) {
      setError('Registra precio y existencia contada antes de vender este producto.');
      return;
    }
    if ((lines.length || selectedOrder) && p.currency !== cartCurrency) {
      setError('La orden y los accesorios deben tener la misma moneda.');
      return;
    }
    setCart(c => ({ ...c, [p.id]: Math.min(p.stock as number, (c[p.id] || 0) + 1) }));
  }

  function chooseOrder(id: number) {
    const order = matchingOrders.find(item => item.id === id);
    if (!order) return;
    if (lines.length && order.currency !== cartCurrency) {
      setError('La orden y los accesorios deben tener la misma moneda.');
      return;
    }
    setSelectedOrder(order);
    setSelectedCustomerId(order.customerId ?? null);
    setOrderPayment(order.dueCents > 0 ? String(order.dueCents / 100) : '');
    setOrderQuery('');
    setError('');
  }

  function qty(id: number, next: number) {
    const product = data.products.find(p => p.id === id);
    setCart(c => {
      const copy = { ...c };
      if (!product || next <= 0) delete copy[id];
      else if (product.stock !== null) copy[id] = Math.min(product.stock, next);
      return copy;
    });
  }

  function clearCart() {
    setCart({});
    setSelectedOrder(null);
    setSelectedCustomerId(null);
    setCustomerFilter('');
    setOrderPayment('');
    setDiscount('');
    setReceived('');
    setNotes('');
    setShowDiscount(false);
    setShowNotes(false);
    setError('');
  }

  async function checkout() {
    if (!lines.length && !orderPaymentCents) return;
    setBusy(true);
    setError('');
    try {
      const amount = method === 'efectivo' ? received : String(total / 100);
      const result = await mutate({
        action: 'createSale',
        requestKey: requestKey.current,
        items: lines.map(l => ({ productId: l.product.id, quantity: l.quantity })),
        orderId: selectedOrder?.id,
        customerId: selectedOrder?.customerId ?? selectedCustomerId,
        orderPayment,
        discount,
        method,
        amountReceived: amount,
        notes,
      });
      const sale = result.data.sales.find(s => s.id === result.id);
      clearCart();
      if (!sale || result.refreshPending) {
        setPendingTicketSaleId(result.id);
        requestKey.current = crypto.randomUUID();
        notify(`${saleFolio(result.id)} guardada. Recupera el ticket antes de cobrar otra vez.`);
        void recoverTicket(result.id);
        return;
      }
      requestKey.current = crypto.randomUUID();
      notify(`${saleFolio(sale.id)} registrada`);
      printSale(sale);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo registrar la venta.');
    } finally {
      setBusy(false);
    }
  }

  function voidSale(sale: Sale) {
    if (sale.voidedAt) return;
    setError('');
    setVoidConfirmation('');
    setVoidReason('');
    setSaleToVoid(sale);
  }

  async function confirmVoidSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saleToVoid || saleToVoid.voidedAt || voidConfirmation !== 'ANULAR' || !voidReason.trim()) return;
    setBusy(true);
    setError('');
    try {
      await mutate({ action: 'voidSale', id: saleToVoid.id, confirmation: 'ANULAR', reason: voidReason.trim() });
      notify(`${saleFolio(saleToVoid.id)} anulada`);
      setSaleToVoid(null);
      setVoidConfirmation('');
      setVoidReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo anular la venta.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pos-page">
      {catalogOnly ? (
        canManageInventory ? (
          <Catalog
            products={data.products}
            suppliers={data.suppliers}
            settingsCurrency={data.settings.defaultCurrency}
            mutate={mutate}
            notify={notify}
            editing={editing}
            setEditing={setEditing}
            assistantDraft={assistantDraft}
            clearAssistantDraft={clearAssistantDraft}
          />
        ) : (
          <p className="form-error" role="alert">Tu cuenta no tiene permiso para administrar el catálogo.</p>
        )
      ) : (
        <>
          <div className="pos-layout">
            <aside className="panel cart-panel">
              <div className="section-heading">
                <h2>
                  <ShoppingCart size={19} />
                  Venta actual
                </h2>
                <div className="cart-head-meta">
                  <span>{totalCartItems} artículos</span>
                  {(lines.length > 0 || !!selectedOrder || !!selectedCustomerId || !!discount || !!received || !!notes) && (
                    <button type="button" className="link-button cart-clear-btn" disabled={busy} onClick={clearCart}>
                      Vaciar
                    </button>
                  )}
                </div>
              </div>

              <div className="cart-panel-grid">
                <div className="cart-work-area">
                  <div className="cart-links-row">
                    <div className="pos-customer-link">
                      {!selectedOrder?.customerId && data.customers.length > 5 && (
                        <div className="search pos-customer-search">
                          <Search size={14} />
                          <input
                            aria-label="Filtrar clientes"
                            placeholder="Filtrar cliente por nombre o teléfono"
                            value={customerFilter}
                            onChange={e => setCustomerFilter(e.target.value)}
                          />
                          {customerFilter && (
                            <button type="button" aria-label="Limpiar filtro de cliente" onClick={() => setCustomerFilter('')}>
                              <X size={13} />
                            </button>
                          )}
                        </div>
                      )}
                      <label className="field">
                        <span>Cliente (opcional)</span>
                        <select
                          disabled={!!selectedOrder?.customerId}
                          value={selectedOrder?.customerId ?? selectedCustomerId ?? ''}
                          onChange={event => setSelectedCustomerId(event.target.value ? Number(event.target.value) : null)}
                        >
                          <option value="">Venta sin perfil de cliente</option>
                          {filteredCustomers.map(customer => (
                            <option key={customer.id} value={customer.id}>
                              {customer.lastName}, {customer.firstName}
                              {customer.phone ? ` · ${customer.phone}` : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <OrderPicker
                      orders={matchingOrders}
                      selected={selectedOrder || undefined}
                      query={orderQuery}
                      setQuery={setOrderQuery}
                      choose={chooseOrder}
                      payment={orderPayment}
                      setPayment={setOrderPayment}
                      remove={() => {
                        setSelectedOrder(null);
                        setSelectedCustomerId(null);
                        setOrderPayment('');
                      }}
                      currency={cartCurrency}
                      searchError={visibleOrderSearchError}
                      searchLoading={visibleOrderSearchLoading}
                      canSearch={canSearchOrders}
                    />
                  </div>

                  <div className="cart-lines">
                    {lines.length ? (
                      lines.map(({ product, quantity }) => (
                        <div className="cart-line" key={product.id}>
                          <div>
                            <strong>{product.name}</strong>
                            <small>{money(product.priceCents, product.currency)} c/u</small>
                          </div>
                          <div className="qty-control">
                            <button type="button" aria-label="Quitar uno" onClick={() => qty(product.id, quantity - 1)}>
                              <Minus size={14} />
                            </button>
                            <b>{quantity}</b>
                            <button
                              type="button"
                              aria-label="Agregar uno"
                              disabled={quantity >= product.stock}
                              onClick={() => qty(product.id, quantity + 1)}
                            >
                              <Plus size={14} />
                            </button>
                          </div>
                          <strong>{money(product.priceCents * quantity, product.currency)}</strong>
                          <button
                            type="button"
                            className="remove-line"
                            aria-label="Eliminar artículo"
                            onClick={() => qty(product.id, 0)}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      ))
                    ) : (
                      <div className="cart-empty">
                        <ShoppingCart size={30} />
                        <p>Agrega accesorios de abajo o vincula una orden para cobrar.</p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="cart-checkout">
                  {orderPaymentCents > 0 && selectedOrder && (
                    <div className="order-cart-line">
                      <span>Pago de {folio(selectedOrder.id)}</span>
                      <strong>{money(orderPaymentCents, cartCurrency)}</strong>
                    </div>
                  )}
                  {discountCents > 0 && (
                    <div className="order-cart-line">
                      <span>Descuento</span>
                      <strong>-{money(discountCents, cartCurrency)}</strong>
                    </div>
                  )}
                  <div className="cart-total">
                    <span>Total</span>
                    <strong>{money(total, cartCurrency)}</strong>
                  </div>

                  <div className="pos-extra-toggles">
                    <button
                      type="button"
                      className={showDiscount || discountCents > 0 ? 'pos-toggle-chip active' : 'pos-toggle-chip'}
                      aria-expanded={showDiscount || !!discount}
                      onClick={() => {
                        if (showDiscount || !!discount) {
                          setDiscount('');
                          setShowDiscount(false);
                        } else {
                          setShowDiscount(true);
                        }
                      }}
                    >
                      {showDiscount || !!discount ? 'Quitar descuento' : '+ Descuento'}
                    </button>
                    <button
                      type="button"
                      className={showNotes || !!notes.trim() ? 'pos-toggle-chip active' : 'pos-toggle-chip'}
                      aria-expanded={showNotes || !!notes}
                      onClick={() => {
                        if (showNotes || !!notes) {
                          setNotes('');
                          setShowNotes(false);
                        } else {
                          setShowNotes(true);
                        }
                      }}
                    >
                      {showNotes || !!notes ? 'Quitar nota' : '+ Nota'}
                    </button>
                  </div>

                  {(showDiscount || !!discount) && (
                    <label className="field">
                      <span>Descuento opcional</span>
                      <input
                        type="number"
                        min="0"
                        max={accessoriesTotal / 100}
                        step="0.01"
                        value={discount}
                        onChange={e => setDiscount(e.target.value)}
                        placeholder="0.00"
                      />
                    </label>
                  )}

                  <div className="field pos-method-field">
                    <span id="pos-method-label">Método de pago</span>
                    <div className="pos-method-pills" role="group" aria-labelledby="pos-method-label">
                      {activeMethods.map(item => (
                        <button
                          type="button"
                          key={item.key}
                          className={method === item.key ? 'pos-pill active' : 'pos-pill'}
                          aria-pressed={method === item.key}
                          onClick={() => setMethod(item.key)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <select
                      aria-label="Método de pago"
                      className="pos-method-select-sr"
                      value={method}
                      onChange={e => setMethod(e.target.value)}
                    >
                      {activeMethods.map(item => (
                        <option key={item.key} value={item.key}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {method === 'efectivo' && (
                    <>
                      <label className="field">
                        <span>Recibido · {cartCurrency}</span>
                        <input
                          type="number"
                          min={total / 100}
                          step="0.01"
                          inputMode="decimal"
                          placeholder="0.00"
                          value={received}
                          onChange={e => setReceived(e.target.value)}
                        />
                      </label>
                      <div className="pos-quick-cash" role="group" aria-label="Atajos de efectivo recibido">
                        <button
                          type="button"
                          className="pos-cash-btn exact"
                          disabled={total <= 0}
                          onClick={() => setReceived(total > 0 ? String(total / 100) : '')}
                        >
                          Pago exacto
                        </button>
                        {[100, 200, 500, 1000].map(amt => (
                          <button
                            type="button"
                            key={amt}
                            className="pos-cash-btn"
                            onClick={() => setReceived(String(amt))}
                          >
                            ${amt.toLocaleString('es-MX')}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {method === 'efectivo' && receivedCents >= total && total > 0 && (
                    <div className="change-row">
                      <span>Cambio</span>
                      <strong>{money(change, cartCurrency)}</strong>
                    </div>
                  )}

                  {(showNotes || !!notes) && (
                    <label className="field">
                      <span>Nota opcional</span>
                      <input
                        maxLength={1000}
                        value={notes}
                        onChange={e => setNotes(e.target.value)}
                        placeholder="Detalle de la venta"
                      />
                    </label>
                  )}

                  {error && <p className="form-error">{error}</p>}
                  {pendingTicketSaleId && (
                    <div className="notice pos-ticket-recovery" role="status">
                      <span><strong>Venta guardada.</strong> No vuelvas a cobrarla. Puedes recuperar su ticket.</span>
                      <button type="button" className="sc-button secondary small" disabled={ticketRecoveryBusy} onClick={() => void recoverTicket(pendingTicketSaleId)}>
                        {ticketRecoveryBusy ? 'Recuperando…' : 'Abrir / Reimprimir ticket'}
                      </button>
                    </div>
                  )}
                  {ticketRecoveryError && <p className="form-error" role="alert">{ticketRecoveryError}</p>}
                  {checkoutHint && (
                    <p className="field-hint checkout-hint" role="status">
                      {checkoutHint}
                    </p>
                  )}

                  <button
                    type="button"
                    className="sc-button primary checkout-button"
                    disabled={
                      busy ||
                      (!lines.length && !orderPaymentCents) ||
                      orderPaymentCents > (selectedOrder?.dueCents || 0) ||
                      (method === 'efectivo' && receivedCents < total)
                    }
                    onClick={() => void checkout()}
                  >
                    <Printer size={18} />
                    {busy ? 'Registrando…' : 'Cobrar e imprimir'}
                  </button>
                </div>
              </div>
            </aside>

            <section className="panel pos-catalog">
              <div className="section-heading pos-catalog-head">
                <div>
                  <h2>Accesorios</h2>
                  <span className="muted">
                    Toca un artículo para agregarlo · {active.length === 1 ? '1 artículo' : `${active.length} artículos`}
                  </span>
                </div>
                <div className="pos-catalog-tools">
                  {canManageInventory && onOpenInventory && (
                    <button
                      type="button"
                      className="sc-button secondary small"
                      onClick={onOpenInventory}
                    >
                      Administrar inventario
                    </button>
                  )}
                  <div className="search pos-search">
                    <Search size={17} />
                    <input
                      aria-label="Buscar accesorios"
                      placeholder="Buscar accesorio, categoría o código"
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          const exact = data.products.find(
                            p =>
                              p.active &&
                              p.priceCents !== null &&
                              p.stock !== null &&
                              p.stock > 0 &&
                              p.sku.trim().toLocaleLowerCase() === query.trim().toLocaleLowerCase()
                          );
                          if (exact) {
                            event.preventDefault();
                            add(exact);
                            setQuery('');
                          }
                        }
                      }}
                    />
                    {query && (
                      <button type="button" aria-label="Limpiar" onClick={() => setQuery('')}>
                        <X size={15} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {categories.length > 0 && (
                <div className="pos-category-pills" role="group" aria-label="Filtrar accesorios por categoría">
                  <button
                    type="button"
                    className={activeCategory === 'todas' ? 'pos-pill active' : 'pos-pill'}
                    aria-pressed={activeCategory === 'todas'}
                    onClick={() => setSelectedCategory('todas')}
                  >
                    Todas <span>{sellableProducts.length}</span>
                  </button>
                  {categories.map(category => {
                    const count = sellableProducts.filter(p => (p.category || '').trim() === category).length;
                    return (
                      <button
                        type="button"
                        key={category}
                        className={activeCategory === category ? 'pos-pill active' : 'pos-pill'}
                        aria-pressed={activeCategory === category}
                        onClick={() => setSelectedCategory(category)}
                      >
                        {category} <span>{count}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {active.length ? (
                <div className="product-grid">
                  {active.map(p => {
                    const inCartQty = cart[p.id] || 0;
                    return (
                      <button
                        type="button"
                        className={inCartQty > 0 ? 'product-card in-cart' : 'product-card'}
                        key={p.id}
                        disabled={p.stock <= 0 || ((lines.length > 0 || !!selectedOrder) && p.currency !== cartCurrency)}
                        onClick={() => add(p)}
                      >
                        <span className="product-card-top">
                          <span className="product-category">{p.category || 'Accesorio'}</span>
                          {inCartQty > 0 && <span className="product-cart-badge">{inCartQty} en carrito</span>}
                        </span>
                        <strong>{p.name}</strong>
                        <small>{p.sku || 'Sin código'}</small>
                        <div>
                          <b>{money(p.priceCents, p.currency)}</b>
                          <span className={p.stock <= data.settings.lowStockThreshold ? 'stock-low' : ''}>
                            {p.stock} pzas.
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="pos-empty">
                  <Package size={34} />
                  <h3>{query || activeCategory !== 'todas' ? 'Sin coincidencias' : 'Catálogo sin productos listos para vender'}</h3>
                  <p>
                    {query || activeCategory !== 'todas'
                      ? 'Prueba otra búsqueda o categoría.'
                      : 'Completa precio y existencia contada desde Administrar catálogo para habilitar un producto.'}
                  </p>
                </div>
              )}
            </section>
          </div>

          <section className="panel sales-history">
            <Accordion>
              <Accordion.Item id="recent-sales">
                <Accordion.Heading>
                  <Accordion.Trigger>
                    <span className="sales-history-title">
                      <strong>Ventas recientes</strong>
                      <small>{data.sales.length ? `${data.sales.length} de hasta 100 registros` : 'Historial de tickets'}</small>
                    </span>
                    <Accordion.Indicator>
                      <ChevronDown size={17} />
                    </Accordion.Indicator>
                  </Accordion.Trigger>
                </Accordion.Heading>
                <Accordion.Panel>
                  <Accordion.Body>
                    {data.sales.length ? (
                      <>
                        <div className="pos-sales-toolbar">
                          <div className="search pos-sales-filter">
                            <Search size={16} />
                            <input
                              aria-label="Filtrar ventas recientes"
                              placeholder="Filtrar por folio, artículo o método"
                              value={salesSearch}
                              onChange={e => setSalesSearch(e.target.value)}
                            />
                            {salesSearch && (
                              <button
                                type="button"
                                aria-label="Limpiar filtro de ventas"
                                onClick={() => setSalesSearch('')}
                              >
                                <X size={15} />
                              </button>
                            )}
                          </div>
                          <span className="pos-sales-count">
                            {filteredSales.length === data.sales.length
                              ? `${data.sales.length} registros`
                              : `${filteredSales.length} de ${data.sales.length}`}
                          </span>
                        </div>
                        {filteredSales.length ? (
                          <div className="table-wrap">
                            <table>
                              <thead>
                                <tr>
                                  <th>Folio / fecha</th>
                                  <th>Artículos</th>
                                  <th>Método</th>
                                  <th className="numeric">Total</th>
                                  <th />
                                </tr>
                              </thead>
                              <tbody>
                                {filteredSales.map(s => {
                                  const customer = s.customerId
                                    ? data.customers.find(c => c.id === s.customerId)
                                    : undefined;
                                  const linkedOrder = s.orderId
                                    ? data.orders.find(o => o.id === s.orderId)
                                    : undefined;
                                  const rawPhone = customer?.phone || linkedOrder?.phone || '';
                                  const firstName = customer?.firstName || linkedOrder?.firstName || 'cliente';
                                  const waPhone = normalizeWhatsAppPhone(rawPhone);
                                  const summaryItems = [
                                    ...s.items.map(i => `${i.quantity}× ${i.productName}`),
                                    ...(s.orderId ? [`Pago ${folio(s.orderId)}`] : []),
                                  ].join(', ');
                                  const workshop = data.settings.workshopName?.trim() || 'Salvacel';
                                  const waUrl = waPhone
                                    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(
                                        `Hola ${firstName}, te escribimos de *${workshop}*. Compartimos el resumen de tu ticket *${saleFolio(s.id)}*${summaryItems ? ` (${summaryItems})` : ''} por un total de *${money(s.totalCents, s.currency)}*. ¡Gracias por tu preferencia!`
                                      )}`
                                    : null;
                                  return (
                                    <tr key={s.id}>
                                      <td>
                                        <strong>{saleFolio(s.id)}</strong>
                                        <small>{date(s.createdAt, true)}</small>
                                      </td>
                                      <td>{summaryItems}</td>
                                      <td>{methods[s.method] || s.method}</td>
                                      <td className="numeric">
                                        <strong>{money(s.totalCents, s.currency)}</strong>
                                      </td>
                                      <td>
                                        <div className="row-actions">
                                          {s.voidedAt ? (
                                            <small className="due">Anulada</small>
                                          ) : (
                                            <button
                                              type="button"
                                              className="link-button"
                                              disabled={busy}
                                              onClick={() => void voidSale(s)}
                                            >
                                              Anular
                                            </button>
                                          )}
                                          {waUrl && (
                                            <a
                                              href={waUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="row-button whatsapp-action"
                                              aria-label={`Enviar ticket ${saleFolio(s.id)} por WhatsApp`}
                                              title="Enviar resumen por WhatsApp"
                                            >
                                              <MessageCircle size={17} />
                                            </a>
                                          )}
                                          <button
                                            type="button"
                                            className="row-button"
                                            aria-label={`Imprimir ${saleFolio(s.id)}`}
                                            onClick={() => printSale(s)}
                                          >
                                            <Printer size={17} />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <div className="pos-empty">
                            <Search size={30} />
                            <h3>Sin coincidencias</h3>
                            <p>No hay ventas recientes que coincidan con «{salesSearch}».</p>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="pos-empty">
                        <ReceiptIcon />
                        <h3>Aún no hay ventas</h3>
                        <p>Los tickets de accesorios aparecerán aquí.</p>
                      </div>
                    )}
                  </Accordion.Body>
                </Accordion.Panel>
              </Accordion.Item>
            </Accordion>
          </section>
        </>
      )}

      {saleToVoid && (
        <Modal
          title={`Anular ${saleFolio(saleToVoid.id)}`}
          eyebrow="Venta registrada"
          close={() => {
            if (!busy) {
              setSaleToVoid(null);
              setVoidConfirmation('');
              setVoidReason('');
            }
          }}
        >
          <form onSubmit={event => void confirmVoidSale(event)}>
            <div className="form-body">
              <p>La venta quedará marcada como anulada en el historial. Para confirmar, escribe la palabra indicada y registra el motivo.</p>
              <Field label="Escribe ANULAR para confirmar">
                <input
                  autoFocus
                  required
                  maxLength={20}
                  value={voidConfirmation}
                  onChange={event => setVoidConfirmation(event.target.value)}
                />
              </Field>
              <Field label="Motivo de anulación">
                <textarea
                  required
                  maxLength={500}
                  rows={3}
                  value={voidReason}
                  onChange={event => setVoidReason(event.target.value)}
                />
              </Field>
              {error && <p className="form-error" role="alert">{error}</p>}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="sc-button secondary"
                disabled={busy}
                onClick={() => {
                  setSaleToVoid(null);
                  setVoidConfirmation('');
                  setVoidReason('');
                }}
              >
                Volver a ventas
              </button>
              <button
                type="submit"
                className="sc-button danger"
                disabled={busy || voidConfirmation !== 'ANULAR' || !voidReason.trim()}
              >
                <X size={16} />
                {busy ? 'Anulando…' : 'Confirmar anulación'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function ReceiptIcon() {
  return <ShoppingCart size={34} />;
}

function OrderPicker({
  orders,
  selected,
  query,
  setQuery,
  choose,
  payment,
  setPayment,
  remove,
  currency,
  searchError = '',
  searchLoading = false,
  canSearch = true,
}: {
  orders: OrderListItem[];
  selected?: OrderListItem;
  query: string;
  setQuery: (v: string) => void;
  choose: (id: number) => void;
  payment: string;
  setPayment: (v: string) => void;
  remove: () => void;
  currency: Currency;
  searchError?: string;
  searchLoading?: boolean;
  canSearch?: boolean;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const safeIndex = Math.min(activeIndex, Math.max(0, orders.length - 1));
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!orders.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(i => (i + 1) % orders.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(i => (i - 1 + orders.length) % orders.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (orders[safeIndex]) choose(orders[safeIndex].id);
    }
  }
  return (
    <div className="order-picker">
      <h3>Pago de reparación</h3>
      {selected ? (
        <div className="linked-order">
          <div>
            <strong>
              {folio(selected.id)} · {selected.firstName} {selected.lastName}
            </strong>
            <small>
              {selected.brand} {selected.model} · Adeudo {money(selected.dueCents, currency)}
            </small>
          </div>
          <button type="button" className="icon-button" aria-label="Quitar orden" onClick={remove}>
            <X size={17} />
          </button>
          <label className="field">
            <span>Abono o liquidación · {currency}</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              max={selected.dueCents / 100}
              step="0.01"
              value={payment}
              onChange={e => setPayment(e.target.value)}
              placeholder="0.00"
            />
          </label>
          <button type="button" className="link-button" onClick={() => setPayment(String(selected.dueCents / 100))}>
            Liquidar adeudo
          </button>
        </div>
      ) : (
        <>
          <div className="search">
            <Search size={16} />
            <input
              aria-label="Buscar orden para la venta"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              aria-activedescendant={orders.length ? `order-option-${orders[activeIndex]?.id}` : undefined}
              placeholder="Folio, cliente, teléfono o equipo"
            />
          </div>
          {query.trim() && (
            <div className="order-options" role="listbox" aria-label="Órdenes con adeudo">
              {searchError ? (
                <p role="alert">{searchError}</p>
              ) : searchLoading ? (
                <p role="status">Buscando órdenes…</p>
              ) : !canSearch ? (
                <p>Tu cuenta no tiene permiso para consultar adeudos de órdenes.</p>
              ) : orders.length ? (
                orders.map((o, index) => (
                  <button
                    type="button"
                    id={`order-option-${o.id}`}
                    key={o.id}
                    role="option"
                    aria-selected={index === activeIndex}
                    className={index === activeIndex ? 'active' : ''}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(o.id)}
                  >
                    <strong>
                      {folio(o.id)} · {o.firstName} {o.lastName}
                    </strong>
                    <small>
                      {o.brand} {o.model} · Adeudo {money(o.dueCents, currency)}
                    </small>
                  </button>
                ))
              ) : (
                <p>No hay órdenes con adeudo que coincidan.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Catalog({ products, suppliers, settingsCurrency, mutate, notify, editing, setEditing, assistantDraft, clearAssistantDraft }: { products: Product[]; suppliers: BootData['suppliers']; settingsCurrency: Currency; mutate: (p: Mutation) => Promise<Result>; notify: (s: string) => void; editing: Product | null | undefined; setEditing: (p: Product | null | undefined) => void; assistantDraft?: Record<string, string> | null; clearAssistantDraft: () => void }) {
  const adjustmentKeys = useRef(new Map<string, string>());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [adjusting, setAdjusting] = useState<Product | null>(null), [adjustmentDelta, setAdjustmentDelta] = useState(''), [adjustmentNote, setAdjustmentNote] = useState('Conteo físico'), [adjustmentBusy, setAdjustmentBusy] = useState(false), [adjustmentError, setAdjustmentError] = useState('');
  const [editingDirty, setEditingDirty] = useState(false), [discardIntent, setDiscardIntent] = useState<{ kind: 'close' } | { kind: 'new' } | { kind: 'product'; product: Product } | null>(null);
  const editorOpen = editing !== undefined || !!assistantDraft;
  function applyEditorIntent(intent: NonNullable<typeof discardIntent>) { setEditingDirty(false); setDiscardIntent(null); clearAssistantDraft(); if (intent.kind === 'close') setEditing(undefined); else if (intent.kind === 'new') setEditing(null); else setEditing(intent.product); }
  function requestEditorIntent(intent: NonNullable<typeof discardIntent>) { if (editorOpen && editingDirty) { setDiscardIntent(intent); return; } applyEditorIntent(intent); }
  function editProduct(product: Product) { if (editing?.id === product.id) return; requestEditorIntent({ kind: 'product', product }); }
  const visibleProducts = products.filter(product => {
    const matchesSearch = normalize([product.name, product.sku, product.category, product.glassCompatibility, ...product.supplierIds.map(id => suppliers.find(s => s.id === id)?.name || '')].join(' ')).includes(normalize(search));
    const matchesStatus = status === 'all' || (status === 'active' ? !!product.active : !product.active);
    return matchesSearch && matchesStatus;
  });
  const lowStockProducts = products.filter(product => product.active && product.stock !== null && product.minimumStock !== null && product.stock <= product.minimumStock);
  function adjust(product: Product) { setAdjusting(product); setAdjustmentDelta(''); setAdjustmentNote('Conteo físico'); setAdjustmentError(''); }
  async function saveAdjustment(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!adjusting) return; const delta = Number(adjustmentDelta); if (!Number.isInteger(delta) || delta === 0) { setAdjustmentError('Captura una cantidad entera distinta de cero.'); return; } if (adjusting.stock !== null && adjusting.stock + delta < 0) { setAdjustmentError('La existencia no puede quedar negativa.'); return; } if (adjusting.stock === null && delta < 0) { setAdjustmentError('Primero captura un conteo inicial positivo; aún no hay una existencia conocida para restar.'); return; } if (!adjustmentNote.trim()) { setAdjustmentError('Escribe el motivo del movimiento.'); return; } const input = { action: 'adjustStock', productId: adjusting.id, delta, reason: delta > 0 ? 'entrada' : 'merma', note: adjustmentNote.trim() }, signature = JSON.stringify(input), requestKey = adjustmentKeys.current.get(signature) || crypto.randomUUID(); adjustmentKeys.current.set(signature, requestKey); setAdjustmentBusy(true); setAdjustmentError(''); try { await mutate({ ...input, requestKey }); adjustmentKeys.current.delete(signature); notify(`${adjusting.stock === null ? 'Conteo inicial' : 'Existencia ajustada'}: ${adjusting.name}`); setAdjusting(null); } catch (e) { setAdjustmentError(e instanceof Error ? e.message : 'No se pudo ajustar la existencia.'); } finally { setAdjustmentBusy(false); } }
  function closeAdjustment() { if (adjustmentBusy) return; setAdjusting(null); setAdjustmentError(''); }
  return <div className={editing ? "catalog-admin" : "catalog-admin catalog-admin-list-only"}><section className="panel"><div className="section-heading"><div><h2>Catálogo e inventario</h2><span className="muted">Precio de venta, costo de compra y existencias</span></div><Button className="pos-heroui-action" onPress={() => requestEditorIntent({ kind: 'new' })}><Plus size={16} />Nuevo accesorio</Button></div>{lowStockProducts.length > 0 && <div className="catalog-stock-alert" role="status"><AlertTriangle size={18} /><span><strong>{lowStockProducts.length === 1 ? '1 accesorio necesita reabasto' : `${lowStockProducts.length} accesorios necesitan reabasto`}</strong><small>{lowStockProducts.slice(0, 5).map(product => `${product.name} (${product.stock}/${product.minimumStock})`).join(' · ')}{lowStockProducts.length > 5 ? ' · y más' : ''}</small></span></div>}{products.length ? <><div className="catalog-controls"><SearchField className="catalog-search" value={search} onChange={setSearch} aria-label="Buscar en el catálogo"><Label>Buscar accesorio</Label><SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="Nombre, categoría, código, compatibilidad o proveedor" /><SearchField.ClearButton /></SearchField.Group></SearchField><ToggleButtonGroup aria-label="Filtrar catálogo por estado" className="catalog-status-filter" selectionMode="single" selectedKeys={new Set([status])} disallowEmptySelection onSelectionChange={keys => { const key = String(Array.from(keys)[0] ?? 'all'); if (key === 'all' || key === 'active' || key === 'inactive') setStatus(key); }}><ToggleButton id="all" className="catalog-filter-option">Todos<span>{products.length}</span></ToggleButton><ToggleButton id="active" className="catalog-filter-option">Activos<span>{products.filter(product => product.active).length}</span></ToggleButton><ToggleButton id="inactive" className="catalog-filter-option">Inactivos<span>{products.filter(product => !product.active).length}</span></ToggleButton></ToggleButtonGroup></div>{visibleProducts.length ? <><div className="table-wrap catalog-desktop-list"><table><thead><tr><th>Accesorio</th><th>Categoría / código</th><th>Compatibilidad</th><th>Proveedor(es)</th><th className="numeric">Precio de venta</th><th className="numeric">Costo de compra</th><th className="numeric">Margen</th><th className="numeric">Existencia</th><th className="numeric">Stock mínimo</th><th>Estado</th><th /></tr></thead><tbody>{visibleProducts.map(p => <tr key={p.id}><td><strong>{p.name}</strong></td><td>{p.category || 'Sin categoría'}<small>{p.sku || 'Sin código'}</small></td><td>{p.glassCompatibility || '—'}</td><td>{p.supplierIds.map(id => suppliers.find(s => s.id === id)?.name).filter(Boolean).join(', ') || '—'}</td><td className="numeric">{money(p.priceCents, p.currency)}</td><td className="numeric">{p.costCents === null ? '—' : money(p.costCents, p.currency)}</td><td className="numeric">{p.costCents === null || !p.priceCents ? '—' : `${Math.round((p.priceCents - p.costCents) / p.priceCents * 100)}%`}</td><td className="numeric"><strong className={p.stock !== null && p.minimumStock !== null && p.stock <= p.minimumStock ? 'due' : ''}>{p.stock === null ? 'Pendiente de conteo' : p.stock}</strong></td><td className="numeric">{p.minimumStock ?? '—'}</td><td><span className={`sc-badge ${p.active ? 'terminada' : 'inactivo'}`}>{p.active ? 'Activo' : 'Inactivo'}</span></td><td><div className="row-actions"><button className="link-button" onClick={() => adjust(p)}>Ajustar</button><button className="row-button" aria-label={`Editar ${p.name}`} onClick={() => editProduct(p)}><Edit3 size={16} /></button></div></td></tr>)}</tbody></table></div><InventoryMobileList products={visibleProducts} suppliers={suppliers} onAdjust={adjust} onEdit={editProduct} /></> : <div className="pos-empty catalog-no-results"><Package size={28} /><h3>Sin coincidencias</h3><p>Prueba otra búsqueda o selecciona otro estado.</p></div>}</> : <div className="pos-empty"><Package size={34} /><h3>Agrega el primer accesorio</h3><p>Registra solo el nombre para iniciar; completa los demás datos cuando los tengas.</p></div>}</section>{editorOpen && <ProductForm key={editing?.id ?? (assistantDraft ? JSON.stringify(assistantDraft) : 'new')} product={editing ?? null} suppliers={suppliers} assistantDraft={assistantDraft || undefined} defaultCurrency={settingsCurrency} mutate={mutate} close={() => requestEditorIntent({ kind: 'close' })} onAdjust={product => { setEditingDirty(false); setEditing(undefined); clearAssistantDraft(); adjust(product); }} onDirtyChange={setEditingDirty} saved={() => { notify(editing ? 'Accesorio actualizado' : 'Accesorio agregado'); setEditingDirty(false); setEditing(undefined); clearAssistantDraft(); }} />}{discardIntent && <Modal title="Cambios sin guardar" eyebrow="ACCESORIO" close={() => setDiscardIntent(null)}><div className="form-body"><p>Si continúas, se perderán los cambios capturados que todavía no se han guardado.</p></div><div className="dialog-actions"><button type="button" className="sc-button secondary" onClick={() => setDiscardIntent(null)}>Seguir editando</button><button type="button" className="sc-button danger" onClick={() => applyEditorIntent(discardIntent)}>Descartar y continuar</button></div></Modal>}{adjusting && <Modal title="Ajustar existencia" eyebrow={adjusting.name} close={closeAdjustment}><form onSubmit={saveAdjustment}><div className="form-body"><p>{adjusting.stock === null ? 'Captura el conteo físico inicial.' : 'Registra una entrada o merma.'} La existencia final no puede ser negativa.</p><Field label={`Cantidad · ${adjusting.stock === null ? 'pendiente de conteo' : `existencia actual ${adjusting.stock}`}`}><input autoFocus required type="number" step="1" inputMode="numeric" value={adjustmentDelta} onChange={event => setAdjustmentDelta(event.target.value)} placeholder={adjusting.stock === null ? 'Conteo físico inicial, por ejemplo 3' : 'Ej. 5 para entrada o -2 para merma'} /></Field><Field label="Motivo del movimiento"><textarea required maxLength={500} rows={3} value={adjustmentNote} onChange={event => setAdjustmentNote(event.target.value)} placeholder="Conteo físico, daño, devolución…" /></Field>{adjustmentError && <p className="form-error" role="alert">{adjustmentError}</p>}</div><div className="dialog-actions"><button type="button" className="sc-button secondary" disabled={adjustmentBusy} onClick={closeAdjustment}>Cancelar</button><button type="submit" className="sc-button primary" disabled={adjustmentBusy || !adjustmentDelta || !adjustmentNote.trim()}>{adjustmentBusy ? 'Guardando…' : 'Guardar movimiento'}</button></div></form></Modal>}</div>;
}

function ProductForm({ product, suppliers, assistantDraft, defaultCurrency, mutate, close, onAdjust, saved, onDirtyChange }: { product: Product | null; suppliers: BootData['suppliers']; assistantDraft?: Record<string, string>; defaultCurrency: Currency; mutate: (p: Mutation) => Promise<Result>; close: () => void; onAdjust: (product: Product) => void; saved: () => void; onDirtyChange: (dirty: boolean) => void }) {
  const initial = { name: product?.name || assistantDraft?.name || '', sku: product?.sku || assistantDraft?.sku || '', category: product?.category || assistantDraft?.category || '', glassCompatibility: product?.glassCompatibility || '', price: product?.priceCents === null || product?.priceCents === undefined ? '' : String(product.priceCents / 100), cost: product?.costCents === null || product?.costCents === undefined ? '' : String(product.costCents / 100), currency: product?.currency || (assistantDraft?.currency === 'USD' ? 'USD' : assistantDraft?.currency === 'MXN' ? 'MXN' : defaultCurrency), stock: product?.stock === null || product?.stock === undefined ? '' : String(product.stock), minimumStock: product?.minimumStock === null || product?.minimumStock === undefined ? '' : String(product.minimumStock), active: product ? !!product.active : true };
  const [name, setName] = useState(initial.name), [sku, setSku] = useState(initial.sku), [category, setCategory] = useState(initial.category), [glassCompatibility, setGlassCompatibility] = useState(initial.glassCompatibility), [price, setPrice] = useState(initial.price), [cost, setCost] = useState(initial.cost), [currency, setCurrency] = useState<Currency>(initial.currency), [stock, setStock] = useState(initial.stock), [minimumStock, setMinimumStock] = useState(initial.minimumStock), [supplierIds, setSupplierIds] = useState<number[]>(product?.supplierIds || []), [active, setActive] = useState(initial.active), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const hasUnsavedChanges = !!assistantDraft || name !== initial.name || sku !== initial.sku || category !== initial.category || glassCompatibility !== initial.glassCompatibility || price !== initial.price || cost !== initial.cost || currency !== initial.currency || stock !== initial.stock || minimumStock !== initial.minimumStock || supplierIds.slice().sort().join(',') !== (product?.supplierIds || []).slice().sort().join(',') || active !== initial.active;
  useEffect(() => onDirtyChange(hasUnsavedChanges), [hasUnsavedChanges, onDirtyChange]);
  function openStockAdjustment() { if (!product) return; if (hasUnsavedChanges) { setError('Guarda o cancela los cambios del accesorio antes de ajustar su existencia.'); return; } setError(''); onAdjust(product); }
  async function submit(e: FormEvent) { e.preventDefault(); setBusy(true); setError(''); try { await mutate({ action: product ? 'updateProduct' : 'createProduct', id: product?.id, revision: product?.revision, name, sku, category, glassCompatibility, price: price.trim() ? price : null, cost, currency, stock: stock.trim() ? Number(stock) : null, minimumStock: minimumStock.trim() ? Number(minimumStock) : null, supplierIds, active }); saved(); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); } finally { setBusy(false); } }
  return <form className="panel product-form" aria-busy={busy} onSubmit={submit}>
    <fieldset disabled={busy}>
      <div className="section-heading"><h2>{product ? 'Editar accesorio' : 'Nuevo accesorio'}</h2><button type="button" className="icon-button" aria-label="Cerrar" onClick={close}><X size={19} /></button></div>
      <p className="catalog-required-note">* Campo obligatorio.</p>
      <div className="settings-content">
        <div className="form-grid">
          <label className="field wide"><span>Nombre *</span><input autoFocus required maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="Ej. Cable USB-C 1 m" /></label>
          <label className="field"><span>Precio de venta · {currency} (opcional)</span><input type="number" min="0.01" step="0.01" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="Pendiente de definir" /></label>
          <label className="field"><span>Moneda</span><select aria-describedby="product-currency-hint" value={currency} onChange={e => setCurrency(e.target.value as Currency)}><option value="MXN">MXN</option><option value="USD">USD</option></select><small id="product-currency-hint" className="field-hint">Cambiar la moneda no convierte los importes; ajusta precio y costo manualmente si hace falta.</small></label>
          {product ? <div className="field"><span>Existencia actual</span><input aria-label="Existencia actual" type="number" value={stock} readOnly placeholder="Pendiente de conteo" /><small className="field-hint">Los ajustes registran un movimiento y requieren motivo. Si aún no se ha contado, inicia con una entrada positiva.</small><button type="button" className="link-button" onClick={openStockAdjustment}>Ajustar existencia</button></div> : <label className="field"><span>Existencia inicial (opcional)</span><input type="number" min="0" step="1" inputMode="numeric" value={stock} onChange={e => setStock(e.target.value)} placeholder="Pendiente de conteo" /><small className="field-hint">Déjala vacía hasta contar físicamente; el producto no se podrá vender.</small></label>}
          <label className="review-toggle"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /><span><strong>Disponible para venta</strong><small>Los inactivos siguen en el historial.</small></span></label>
          <div className="product-extra-fields"><Accordion><Accordion.Item id="extra-product-data" defaultExpanded={!!product && (!!product.category || !!product.sku || !!product.glassCompatibility || product.costCents !== null || product.minimumStock !== null || (product.supplierIds?.length || 0) > 0)}><Accordion.Heading><Accordion.Trigger><span><strong>Datos complementarios</strong><small>Categoría, código, costo, stock mínimo, compatibilidad y proveedores</small></span><Accordion.Indicator><ChevronDown size={16} /></Accordion.Indicator></Accordion.Trigger></Accordion.Heading><Accordion.Panel><Accordion.Body><div className="form-grid">
            <label className="field"><span>Categoría (opcional)</span><input maxLength={80} value={category} onChange={e => setCategory(e.target.value)} placeholder="Cables, fundas, cargadores…" /></label>
            <label className="field"><span>Código / SKU (opcional)</span><input maxLength={80} value={sku} onChange={e => setSku(e.target.value)} placeholder="Opcional" /></label>
            <label className="field"><span>Costo de compra · {currency} (opcional)</span><input type="number" min="0" step="0.01" inputMode="decimal" value={cost} onChange={e => setCost(e.target.value)} placeholder="Opcional" /></label>
            <label className="field"><span>Stock mínimo (opcional)</span><input type="number" min="0" step="1" inputMode="numeric" value={minimumStock} onChange={e => setMinimumStock(e.target.value)} placeholder="Opcional" /><small className="field-hint">Cuando la existencia llegue a este número o baje de él, aparecerá una alerta de reabasto.</small></label>
            <label className="field wide"><span>Compatibilidad (opcional)</span><textarea maxLength={1000} rows={3} value={glassCompatibility} onChange={e => setGlassCompatibility(e.target.value)} placeholder="Ej. Este vidrio templado también es compatible con iPhone 14." /><small className="field-hint">Anota con qué equipo o pieza es compatible este accesorio. Es una referencia informativa; confirma el ajuste antes de vender.</small></label>
            <fieldset className="field wide product-suppliers"><legend>Proveedores de este accesorio (opcional)</legend>{suppliers.filter(supplier => (supplier.active && supplier.suppliesAccessories) || supplierIds.includes(supplier.id)).length ? <div className="product-supplier-options">{suppliers.filter(supplier => (supplier.active && supplier.suppliesAccessories) || supplierIds.includes(supplier.id)).map(supplier => <label key={supplier.id}><input type="checkbox" checked={supplierIds.includes(supplier.id)} onChange={event => { if (event.target.checked && (!supplier.active || !supplier.suppliesAccessories)) return; setSupplierIds(current => event.target.checked ? [...new Set([...current, supplier.id])] : current.filter(id => id !== supplier.id)); }} /><span>{supplier.name}{!supplier.active || !supplier.suppliesAccessories ? ' (ya no disponible para nuevas asignaciones; puedes quitarlo)' : ''}</span></label>)}</div> : <small className="field-hint">No hay proveedores activos clasificados para accesorios. Puedes clasificarlos en Proveedores.</small>}<small className="field-hint">Puedes asignar varios. Al registrar una compra, el pedido conserva el proveedor exacto de esa compra.</small></fieldset>
          </div></Accordion.Body></Accordion.Panel></Accordion.Item></Accordion></div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </fieldset>
    <div className="dialog-actions"><button type="button" className="sc-button secondary" disabled={busy} onClick={close}>Cancelar</button><button className="sc-button primary" disabled={busy}><Check size={17} />{busy ? 'Guardando…' : 'Guardar accesorio'}</button></div>
  </form>;
}

export function SaleTicket({ sale, settings, logo, workshop }: { sale: Sale; settings: Settings; logo: string; workshop: string }) {
  const stamp = new Intl.DateTimeFormat('es-MX', { timeZone: settings.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(sale.createdAt));
  return <article id="print-ticket" className="thermal-ticket"><header className="thermal-brand"><img src={logo} alt="Logotipo del negocio" /><strong>{workshop}</strong><span>{settings.phone}</span></header><hr /><h1>TICKET DE VENTA</h1><div className="thermal-line"><span>Folio</span><b>{saleFolio(sale.id)}</b></div><div className="thermal-line"><span>Fecha</span><b>{stamp}</b></div><hr />{sale.items.length > 0 && <><h2 className="thermal-section">Accesorios</h2>{sale.items.map(i => <div className="thermal-sale-item" key={i.id}><div><b>{i.quantity} × {i.productName}</b><span>{money(i.unitPriceCents, sale.currency)} c/u</span></div><strong>{money(i.subtotalCents, sale.currency)}</strong></div>)}</>}{sale.orderId && <><h2 className="thermal-section">Pago de orden</h2><div className="thermal-line"><span>{folio(sale.orderId)}</span><b>{money(sale.orderPaymentCents, sale.currency)}</b></div></>}<hr />{sale.discountCents > 0 && <div className="thermal-line"><span>Descuento</span><b>-{money(sale.discountCents, sale.currency)}</b></div>}<div className="thermal-line thermal-total"><span>Total</span><b>{money(sale.totalCents, sale.currency)}</b></div><div className="thermal-line"><span>Método</span><b>{methods[sale.method] || sale.method}</b></div>{sale.method === 'efectivo' && <><div className="thermal-line"><span>Recibido</span><b>{money(sale.amountReceivedCents, sale.currency)}</b></div><div className="thermal-line thermal-balance"><span>Cambio</span><b>{money(sale.changeCents, sale.currency)}</b></div></>}{sale.notes && <div className="thermal-field"><b>Nota</b><span>{sale.notes}</span></div>}<p className="thermal-thanks">{settings.ticketSaleNote}</p><footer className="thermal-footer">{workshop} · {settings.city}</footer></article>;
}
