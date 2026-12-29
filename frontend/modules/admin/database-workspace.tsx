'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  History,
  Link2,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { z } from 'zod';
import {
  databaseSheets,
  canReadSheet,
  type SheetColumn,
  type SheetId,
  type SheetRecord,
} from '@/shared/database-sheets';
import { DatabaseCreate, type DatabaseMutate } from '@/modules/admin/database-create';
import { Field, Modal } from '@/lib/ui';
import {
  type BootData,
  type Sale,
  folio,
  saleFolio,
  money,
  date,
  statusLabels,
  type Currency,
  type Status,
} from '@/lib/types';
import { csvCell } from '@/lib/csv';
import { AuditPanel } from '@/modules/admin/data-view';
import { methodLabel, partStatusLabel, paymentLabel } from '@/lib/format';

const pageSchema = z.object({
  items: z.array(z.object({ id: z.number().int().positive() }).catchall(z.unknown())),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});

type Edit = { row: SheetRecord; column: SheetColumn; text: string; ids: number[]; expected: unknown };
type Action = { kind: 'stock' | 'void' | 'retire'; row: SheetRecord };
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

export function DatabaseWorkspace({
  data,
  mutate,
  refresh,
  notify,
  openOrder,
  printSale,
  newOrder,
  onAssistantMount,
  permissions,
  assistantDraft,
  clearAssistantDraft,
}: Props) {
  const sheets = useMemo(
    () => databaseSheets.filter((sheet) => canReadSheet(sheet, permissions)),
    [permissions]
  );
  const [sheetId, setSheetId] = useState<SheetId>('products');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [supplierType, setSupplierType] = useState('all');
  const [orderFilter, setOrderFilter] = useState<number | null>(null);
  const [version, setVersion] = useState(0);

  const sheet = sheets.find((s) => s.id === sheetId) || sheets[0];
  const [page, setPage] = useState<{
    key: string;
    items: SheetRecord[];
    total: number;
    limit: number;
    error: string;
  }>({ key: '', items: [], total: 0, limit: 50, error: '' });

  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const [create, setCreate] = useState(!!assistantDraft);
  const [action, setAction] = useState<Action | null>(null);
  const [selectedProducts, setSelectedProducts] = useState<Set<number>>(() => new Set());
  const [deleteProductsOpen, setDeleteProductsOpen] = useState(false);
  const [deleteProductsError, setDeleteProductsError] = useState('');
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [hidden, setHidden] = useState<Partial<Record<SheetId, string[]>>>({});
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const [supplierName, setSupplierName] = useState('');
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);

  const root = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const allowLeave = useRef(false);

  const sheetKey = sheet?.id || 'products';
  const requestKey = JSON.stringify([sheetKey, query, offset, supplierType, orderFilter, version]);

  useEffect(() => {
    if (!sheet) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({
          sheet: sheet.id,
          q: query,
          offset: String(offset),
          supplierType,
        });
        if (orderFilter) params.set('orderId', String(orderFilter));
        void fetch('/api/admin/database?' + params, {
          cache: 'no-store',
          signal: controller.signal,
        })
          .then(async (response) => {
            const body: unknown = await response.json();
            if (!response.ok) {
              throw new Error(
                body && typeof body === 'object' && 'error' in body
                  ? String(body.error)
                  : 'No se pudo cargar la hoja.'
              );
            }
            return pageSchema.parse(body);
          })
          .then((result) => {
            if (!controller.signal.aborted) setPage({ ...result, key: requestKey, error: '' });
          })
          .catch((cause) => {
            if (!controller.signal.aborted) {
              setPage({
                key: requestKey,
                items: [],
                total: 0,
                limit: 50,
                error: cause instanceof Error ? cause.message : 'No se pudo cargar la hoja.',
              });
            }
          });
      },
      query ? 180 : 0
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [sheet, query, offset, supplierType, orderFilter, requestKey, data]);

  useEffect(() => {
    if (!edit && !create) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    const leave = (event: MouseEvent) => {
      if (allowLeave.current || !(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLElement>('.nav-item,.mobile-more-menu button');
      if (!target || root.current?.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      setDiscard(() => () => {
        allowLeave.current = true;
        target.click();
        allowLeave.current = false;
      });
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', leave, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', leave, true);
    };
  }, [edit, create]);

  if (!sheet) return <p>No hay hojas disponibles para tu cuenta.</p>;

  const loading = page.key !== requestKey;
  const rows = loading ? [] : page.items;
  const visibleColumns = sheet.columns.filter((c) => !(hidden[sheet.id] || []).includes(c.key));
  const currentProductIds = sheet.id === 'products' ? rows.map((row) => row.id) : [];
  const selectedOnPage = currentProductIds.filter((id) => selectedProducts.has(id)).length;
  const pageFullySelected =
    currentProductIds.length > 0 && selectedOnPage === currentProductIds.length;
  const reload = () => setVersion((v) => v + 1);

  function guard(next: () => void) {
    if (edit || create) {
      setDiscard(() => next);
      return;
    }
    next();
  }

  function changeSheet(id: SheetId, orderId: number | null = null) {
    guard(() => {
      setEdit(null);
      setCreate(false);
      setSheetId(id);
      setQuery('');
      setOffset(0);
      setSelectedProducts(new Set());
      setDeleteProductsOpen(false);
      setOrderFilter(orderId);
      setError('');
      setSavedMessage('');
      setColumnsOpen(false);
      if (scroll.current) scroll.current.scrollTo(0, 0);
    });
  }

  function valueLabel(row: SheetRecord, column: SheetColumn) {
    const value = row[column.key];
    if (column.kind === 'suppliers') return String(row.supplierNames || 'Sin proveedor');
    if (column.kind === 'brand') {
      return String(row.brandName || data.brands.find((b) => b.id === value)?.name || 'Sin marca');
    }
    if (value === null || value === undefined || value === '') {
      return column.key === 'stock' ? 'Pendiente de conteo' : '—';
    }
    if (column.kind === 'money') return money(Number(value), (row.currency || 'MXN') as Currency);
    if (column.kind === 'date') return date(String(value), true);
    if (column.kind === 'boolean') {
      return column.key === 'active' ? (value ? 'Activo' : 'Inactivo') : value ? 'Sí' : 'No';
    }
    if (column.kind === 'order') return folio(Number(value));
    if (column.kind === 'method') return methodLabel(String(value));
    if (column.key === 'id') {
      return sheet.id === 'quotes'
        ? folio(Number(value), true)
        : sheet.id === 'sales'
          ? saleFolio(Number(value))
          : String(value);
    }
    if (column.key === 'status') {
      return sheet.id === 'orders'
        ? statusLabels[value as Status] || String(value)
        : sheet.id === 'parts'
          ? partStatusLabel(String(value))
          : String(value);
    }
    if (column.key === 'kind') return paymentLabel(String(value));
    return column.options?.find((o) => o.value === value)?.label || String(value);
  }

  function beginEdit(row: SheetRecord, column: SheetColumn) {
    guard(() => {
      const value = row[column.key];
      setEdit({
        row,
        column,
        expected: value,
        text:
          value == null
            ? ''
            : column.kind === 'money'
              ? String(Number(value) / 100)
              : String(value),
        ids: Array.isArray(value) ? value.map(Number) : [],
      });
      setError('');
      setSavedMessage('');
      setAddingSupplier(false);
    });
  }

  async function saveCell(event: FormEvent) {
    event.preventDefault();
    if (!edit || busy) return;
    setBusy(true);
    setError('');
    setSavedMessage('');
    try {
      const column = edit.column;
      let value: unknown = edit.text;
      if (column.kind === 'money') {
        if (edit.text !== '' && !/^\d+(\.\d{1,2})?$/.test(edit.text)) {
          throw new Error('Usa un importe positivo con hasta dos decimales.');
        }
        value = edit.text === '' ? null : Math.round(Number(edit.text) * 100);
      }
      if (column.kind === 'number' || column.kind === 'brand') {
        value = edit.text === '' ? null : Number(edit.text);
      }
      if (column.kind === 'boolean') value = Number(edit.text);
      if (column.kind === 'suppliers') value = [...edit.ids].sort((a, b) => a - b);

      const response = await fetch('/api/admin/database', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sheet: sheet.id,
          id: edit.row.id,
          field: column.key,
          value,
          expected: edit.expected,
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        if (response.status === 409) reload();
        throw new Error(
          body && typeof body === 'object' && 'error' in body
            ? String(body.error)
            : 'No se pudo guardar.'
        );
      }
      setEdit(null);
      setSavedMessage('Cambio guardado.');
      reload();
      try {
        await refresh();
      } catch {
        setSavedMessage(
          'Cambio guardado. Actualiza la pantalla para consultar los demás datos; no lo repitas.'
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }

  async function addSupplier() {
    if (!edit) return;
    setBusy(true);
    setError('');
    try {
      const result = await mutate({
        action: 'createSupplier',
        name: supplierName,
        phone: '',
        notes: '',
        suppliesAccessories: true,
        suppliesParts: false,
        active: true,
      });
      setEdit((current) => (current ? { ...current, ids: [...current.ids, result.id] } : null));
      setAddingSupplier(false);
      setSupplierName('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo crear el proveedor.');
    } finally {
      setBusy(false);
    }
  }

  function toggleProductPage() {
    setSelectedProducts((current) => {
      const next = new Set(current);
      if (pageFullySelected) currentProductIds.forEach((id) => next.delete(id));
      else currentProductIds.forEach((id) => next.add(id));
      return next;
    });
  }

  function toggleProduct(id: number) {
    setSelectedProducts((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function deleteSelectedProducts() {
    if (!selectedProducts.size || busy) return;
    setBusy(true);
    setDeleteProductsError('');
    try {
      const response = await fetch('/api/admin/database', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sheet: 'products', ids: [...selectedProducts] }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        throw new Error(
          body && typeof body === 'object' && 'error' in body
            ? String(body.error)
            : 'No se pudieron eliminar los productos.'
        );
      }
      const result = body as { deleted: number; archived: number };
      setSelectedProducts(new Set());
      setOffset(0);
      setDeleteProductsOpen(false);
      setSavedMessage(
        `${result.deleted} productos eliminados${result.archived ? `; ${result.archived} retirados del catálogo para conservar su historial` : ''}.`
      );
      reload();
      notify('Cambios guardados en productos');
      try {
        await refresh();
      } catch {
        setSavedMessage(
          'Cambios guardados. Actualiza la pantalla para ver el inventario actualizado; no repitas la acción.'
        );
      }
    } catch (cause) {
      setDeleteProductsError(
        cause instanceof Error ? cause.message : 'No se pudieron eliminar los productos.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function exportSheet() {
    setBusy(true);
    setError('');
    try {
      const exported: SheetRecord[] = [];
      let start = 0;
      do {
        const params = new URLSearchParams({ sheet: sheet.id, offset: String(start) });
        const response = await fetch('/api/admin/database?' + params, { cache: 'no-store' });
        if (!response.ok) throw new Error('No se pudo completar la exportación.');
        const result = pageSchema.parse(await response.json());
        exported.push(...result.items);
        start += result.limit;
        if (start >= result.total) break;
      } while (true);
      const csv =
        '\ufeff' +
        [
          sheet.columns.map((c) => c.label),
          ...exported.map((row) => sheet.columns.map((c) => valueLabel(row, c))),
        ]
          .map((row) => row.map(csvCell).join(','))
          .join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `salvacel-${sheet.id}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      setSavedMessage(`Exportados ${exported.length} registros.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo exportar.');
    } finally {
      setBusy(false);
    }
  }

  function changed() {
    setCreate(false);
    setAction(null);
    clearAssistantDraft();
    reload();
    notify('Registro guardado');
  }

  return (
    <section ref={root} className="database-workspace" aria-label="Base de datos">
      <header className="database-title">
        <div>
          <h2>
            <Database size={20} /> Base de datos · {sheet.label}
          </h2>
          <p>Selecciona cualquier celda con lápiz (✎) para editar directamente.</p>
        </div>
        <div className="database-shortcuts">
          <span id="database-assistant-launcher" ref={onAssistantMount} />
          <button
            type="button"
            className="sc-button secondary"
            onClick={() => setAuditOpen(true)}
          >
            <History size={16} />
            Bitácora
          </button>
          {newOrder && (
            <button className="sc-button secondary" onClick={() => guard(newOrder)}>
              <Plus size={16} />
              Nueva orden
            </button>
          )}
        </div>
      </header>

      <div className="database-book">
        <div
          className="database-tabs"
          role="tablist"
          aria-label="Hojas de Base de datos"
        >
          {sheets.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={item.id === sheet.id}
              onClick={() => changeSheet(item.id)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                const index = sheets.indexOf(item);
                const next =
                  sheets[(index + (event.key === 'ArrowRight' ? 1 : sheets.length - 1)) % sheets.length];
                changeSheet(next.id);
                (
                  event.currentTarget.parentElement?.children[sheets.indexOf(next)] as
                    | HTMLElement
                    | undefined
                )?.focus();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="database-toolbar">
          <div className="database-sheet-card-head">
            <h3>{sheet.label}</h3>
            <span className="catalog-count" aria-label={`Registros en ${sheet.label}`}>
              {loading ? '…' : page.total}
            </span>
          </div>
          <div className="search">
            <Search size={17} />
            <input
              aria-label={`Buscar en ${sheet.label}`}
              placeholder={`Buscar en ${sheet.label.toLowerCase()}…`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOffset(0);
                setSelectedProducts(new Set());
              }}
            />
          </div>
          <div className="database-tools">
            <button
              className="sc-button secondary"
              disabled={busy}
              title="Descargar todos los registros y columnas de esta hoja"
              onClick={() => void exportSheet()}
            >
              <Download size={16} /> Exportar
            </button>
            <button
              className="sc-button secondary"
              aria-expanded={columnsOpen}
              onClick={() => setColumnsOpen((v) => !v)}
            >
              <SlidersHorizontal size={16} /> Columnas
            </button>
            <button
              className="sc-button primary"
              disabled={busy}
              onClick={() => guard(() => setCreate(true))}
            >
              <Plus size={16} />{' '}
              {sheet.id === 'payments' ? 'Registrar pago' : `Agregar ${sheet.singular}`}
            </button>
          </div>
        </div>

        {sheet.id === 'suppliers' && (
          <div className="database-filters" role="group" aria-label="Tipo de proveedor">
            {[
              ['all', 'Todos'],
              ['accessories', 'Accesorios'],
              ['parts', 'Refacciones'],
            ].map(([value, label]) => (
              <button
                key={value}
                aria-pressed={supplierType === value}
                onClick={() =>
                  guard(() => {
                    setSupplierType(value);
                    setOffset(0);
                  })
                }
              >
                {label}
              </button>
            ))}
            <small>Un proveedor de ambos tipos aparece en las dos vistas.</small>
          </div>
        )}

        {orderFilter && (
          <div className="database-filters">
            Pagos de {folio(orderFilter)}
            <button
              onClick={() => {
                setOrderFilter(null);
                setOffset(0);
              }}
            >
              Ver todos los pagos
            </button>
          </div>
        )}

        {columnsOpen && (
          <fieldset className="database-column-picker">
            <legend>Columnas visibles</legend>
            {sheet.columns.map((column) => (
              <label key={column.key}>
                <input
                  type="checkbox"
                  checked={visibleColumns.includes(column)}
                  disabled={column === sheet.columns[0]}
                  onChange={(e) =>
                    setHidden((current) => ({
                      ...current,
                      [sheet.id]: e.target.checked
                        ? (current[sheet.id] || []).filter((key) => key !== column.key)
                        : [...(current[sheet.id] || []), column.key],
                    }))
                  }
                />
                {column.label}
              </label>
            ))}
          </fieldset>
        )}

        {edit && (
          <form className="database-edit-bar" onSubmit={saveCell}>
            <div>
              <strong>
                {String(edit.row.name || edit.row.label || `Registro ${edit.row.id}`)}
              </strong>
              <label htmlFor="database-cell-input">{edit.column.label}</label>
            </div>
            {edit.column.kind === 'suppliers' ? (
              <div className="database-supplier-options">
                {data.suppliers
                  .filter((s) => (s.active && s.suppliesAccessories) || edit.ids.includes(s.id))
                  .map((s) => (
                    <label key={s.id}>
                      <input
                        disabled={busy}
                        type="checkbox"
                        checked={edit.ids.includes(s.id)}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            ids: e.target.checked
                              ? [...edit.ids, s.id]
                              : edit.ids.filter((id) => id !== s.id),
                          })
                        }
                      />
                      {s.name}
                    </label>
                  ))}
                <button
                  type="button"
                  disabled={busy}
                  className="link-button"
                  onClick={() => setAddingSupplier((v) => !v)}
                >
                  + Nuevo proveedor
                </button>
                {addingSupplier && (
                  <span className="database-quick-supplier">
                    <input
                      aria-label="Nombre del nuevo proveedor"
                      value={supplierName}
                      onChange={(e) => setSupplierName(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={busy || !supplierName.trim()}
                      className="sc-button secondary"
                      onClick={() => void addSupplier()}
                    >
                      Crear y vincular
                    </button>
                  </span>
                )}
              </div>
            ) : edit.column.kind === 'boolean' ? (
              <select
                id="database-cell-input"
                autoFocus
                disabled={busy}
                value={edit.text}
                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
              >
                <option value="1">{edit.column.key === 'active' ? 'Activo' : 'Sí'}</option>
                <option value="0">{edit.column.key === 'active' ? 'Inactivo' : 'No'}</option>
              </select>
            ) : edit.column.kind === 'brand' ? (
              <select
                id="database-cell-input"
                autoFocus
                disabled={busy}
                value={edit.text}
                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
              >
                {data.brands
                  .filter((b) => b.active || b.id === Number(edit.text))
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            ) : edit.column.options ? (
              <select
                id="database-cell-input"
                autoFocus
                disabled={busy}
                value={edit.text}
                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
              >
                {edit.column.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="database-cell-input"
                autoFocus
                disabled={busy}
                required={edit.column.required}
                maxLength={edit.column.max}
                inputMode={
                  edit.column.kind === 'money'
                    ? 'decimal'
                    : edit.column.kind === 'number'
                      ? 'numeric'
                      : undefined
                }
                value={edit.text}
                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
              />
            )}
            <div className="database-edit-actions">
              <button
                type="button"
                disabled={busy}
                className="sc-button secondary"
                onClick={() => {
                  setEdit(null);
                  setError('');
                }}
              >
                Cancelar
              </button>
              <button disabled={busy} className="sc-button primary">
                {busy ? 'Guardando…' : 'Guardar cambio'}
              </button>
            </div>
          </form>
        )}

        {sheet.id === 'products' && (
          <div className="database-selection-bar">
            <span>
              {selectedProducts.size > 0
                ? `${selectedProducts.size} productos seleccionados`
                : 'Selección rápida de productos'}
            </span>
            <div>
              <button
                className="sc-button secondary"
                disabled={busy || loading || !rows.length}
                onClick={toggleProductPage}
              >
                {pageFullySelected ? 'Quitar selección de esta página' : 'Seleccionar esta página'}
              </button>
              {selectedProducts.size > 0 && (
                <>
                  <span className="database-selection-count">
                    {selectedProducts.size} seleccionados
                  </span>
                  <button
                    className="sc-button danger"
                    disabled={busy}
                    onClick={() => {
                      setDeleteProductsError('');
                      setDeleteProductsOpen(true);
                    }}
                  >
                    <Trash2 size={15} /> Eliminar seleccionados
                  </button>
                  <button
                    className="database-link"
                    disabled={busy}
                    onClick={() => setSelectedProducts(new Set())}
                  >
                    Limpiar selección
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {(error || page.error) && (
          <p className="form-error database-message" role="alert">
            {error || page.error} {!error && <button onClick={reload}>Reintentar</button>}
          </p>
        )}
        {savedMessage && (
          <p className="database-message" role="status">
            {savedMessage}
          </p>
        )}

        <div
          ref={scroll}
          className="database-grid"
          tabIndex={0}
          role="region"
          aria-label={`Tabla de ${sheet.label}: desplazamiento dentro del recuadro`}
          aria-busy={loading}
        >
          <table>
            <thead>
              <tr>
                {visibleColumns.map((column, index) => (
                  <th
                    scope="col"
                    key={column.key}
                    className={
                      column.kind === 'money' || column.kind === 'number' ? 'numeric' : undefined
                    }
                  >
                    {sheet.id === 'products' && index === 0 && (
                      <label className="database-product-select-all">
                        <input
                          type="checkbox"
                          aria-label="Seleccionar todos los productos de esta página"
                          checked={pageFullySelected}
                          ref={(element) => {
                            if (element) {
                              element.indeterminate = selectedOnPage > 0 && !pageFullySelected;
                            }
                          }}
                          disabled={busy || loading || !rows.length}
                          onChange={toggleProductPage}
                        />
                        {column.label}
                      </label>
                    )}
                    {!(sheet.id === 'products' && index === 0) && column.label}
                  </th>
                ))}
                <th scope="col" className="database-actions">
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {visibleColumns.map((column, index) => (
                    <td
                      key={column.key}
                      className={
                        column.kind === 'money' || column.kind === 'number' ? 'numeric' : undefined
                      }
                    >
                      {sheet.id === 'products' && index === 0 ? (
                        <div className="database-product-name-cell">
                          <input
                            type="checkbox"
                            aria-label={`Seleccionar ${String(row.name || row.id)}`}
                            checked={selectedProducts.has(row.id)}
                            disabled={busy}
                            onChange={() => toggleProduct(row.id)}
                          />
                          {column.editable ? (
                            <button
                              className={
                                'database-cell' +
                                (edit?.row.id === row.id && edit.column.key === column.key
                                  ? ' selected'
                                  : '')
                              }
                              title={`Editar ${column.label}`}
                              aria-label={`Editar ${column.label} de ${String(row.name || row.label || row.id)}`}
                              disabled={busy}
                              onClick={() => beginEdit(row, column)}
                            >
                              <span>{valueLabel(row, column)}</span>
                              <small aria-hidden="true">✎</small>
                            </button>
                          ) : (
                            <span className="database-value">{valueLabel(row, column)}</span>
                          )}
                        </div>
                      ) : column.editable ? (
                        <button
                          className={
                            'database-cell' +
                            (edit?.row.id === row.id && edit.column.key === column.key
                              ? ' selected'
                              : '')
                          }
                          title={`Editar ${column.label}`}
                          aria-label={`Editar ${column.label} de ${String(row.name || row.label || row.id)}`}
                          disabled={busy}
                          onClick={() => beginEdit(row, column)}
                        >
                          {column.kind === 'suppliers' && <Link2 size={13} />}
                          <span>{valueLabel(row, column)}</span>
                          <small aria-hidden="true">✎</small>
                        </button>
                      ) : column.kind === 'order' && row[column.key] ? (
                        <button
                          className="database-link"
                          onClick={() => guard(() => openOrder(Number(row[column.key])))}
                        >
                          {valueLabel(row, column)}
                        </button>
                      ) : (
                        <span className="database-value">{valueLabel(row, column)}</span>
                      )}
                    </td>
                  ))}
                  <td className="database-actions">
                    <div>
                      {sheet.id === 'products' && (
                        <>
                          <span className="database-stock-count">
                            {row.stock === null ? 'Sin contar' : `${row.stock} piezas`}
                          </span>
                          <button
                            className="database-stock-button"
                            onClick={() => guard(() => setAction({ kind: 'stock', row }))}
                          >
                            {row.stock === null ? 'Registrar conteo' : '+ Existencias'}
                          </button>
                        </>
                      )}
                      {sheet.id === 'orders' && (
                        <>
                          <button
                            className="database-link"
                            onClick={() => changeSheet('payments', row.id)}
                          >
                            Ver pagos
                          </button>
                          <button
                            className="database-link"
                            onClick={() => guard(() => openOrder(row.id))}
                          >
                            Abrir orden
                          </button>
                        </>
                      )}
                      {(sheet.id === 'payments' || sheet.id === 'sales') && !row.voidedAt && (
                        <button
                          className="database-link"
                          onClick={() => guard(() => setAction({ kind: 'void', row }))}
                        >
                          Anular
                        </button>
                      )}
                      {['services', 'models', 'methods'].includes(sheet.id) && (
                        <button
                          className="database-link"
                          onClick={() => guard(() => setAction({ kind: 'retire', row }))}
                        >
                          Eliminar
                        </button>
                      )}
                      {sheet.id === 'parts' && (
                        <button
                          className="database-link"
                          onClick={() => guard(() => openOrder(Number(row.orderId)))}
                        >
                          Gestionar en orden
                        </button>
                      )}
                      {sheet.id === 'priceRequests' && row.status === 'pendiente' && (
                        <button
                          className="database-link"
                          onClick={() =>
                            guard(() => {
                              void mutate({ action: 'resolvePriceRequest', id: row.id })
                                .then(changed)
                                .catch((cause) => setError(String(cause.message)));
                            })
                          }
                        >
                          Marcar atendida
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loading ? (
            <p className="database-empty" role="status">
              Cargando {sheet.label.toLowerCase()}…
            </p>
          ) : !rows.length && !page.error ? (
            <p className="database-empty">
              {query ? 'No hay coincidencias.' : 'Esta hoja todavía no tiene registros.'}
            </p>
          ) : null}
        </div>

        <DatabaseScrollControl grid={scroll} />

        <div className="database-status">
          <span>
            {loading
              ? 'Cargando…'
              : `${page.total} registros · ${rows.length ? offset + 1 : 0}–${offset + rows.length}`}
            {edit ? ' · Un cambio pendiente' : ''}
          </span>
          <div>
            <button
              aria-label="Página anterior"
              disabled={busy || loading || offset === 0}
              onClick={() => guard(() => setOffset(Math.max(0, offset - page.limit)))}
            >
              <ChevronLeft size={18} />
            </button>
            <span>Página {Math.floor(offset / page.limit) + 1}</span>
            <button
              aria-label="Página siguiente"
              disabled={busy || loading || offset + page.limit >= page.total}
              onClick={() => guard(() => setOffset(offset + page.limit))}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
      </div>

      {auditOpen && (
        <Modal sheet title="Bitácora" close={() => setAuditOpen(false)}>
          <AuditPanel />
        </Modal>
      )}
      {create && (
        <Modal
          sheet
          title={`Agregar ${sheet.singular}`}
          close={() =>
            setDiscard(() => () => {
              setCreate(false);
              clearAssistantDraft();
            })
          }
        >
          <DatabaseCreate
            key={sheet.id}
            sheet={sheet}
            data={data}
            mutate={mutate}
            printSale={printSale}
            saved={changed}
            close={() =>
              setDiscard(() => () => {
                setCreate(false);
                clearAssistantDraft();
              })
            }
            draft={assistantDraft}
          />
        </Modal>
      )}
      {action && (
        <DatabaseAction
          key={`${action.kind}-${action.row.id}`}
          sheetId={sheet.id}
          action={action}
          mutate={mutate}
          saved={changed}
          close={() => setAction(null)}
        />
      )}
      {deleteProductsOpen && (
        <Modal
          title={`Eliminar ${selectedProducts.size} productos`}
          eyebrow="PRODUCTOS E INVENTARIO"
          close={() => {
            if (!busy) setDeleteProductsOpen(false);
          }}
        >
          <div className="form-body">
            <p>
              Se quitarán del catálogo los productos seleccionados. Si alguno ya aparece en
              ventas, compras o movimientos de inventario, se conservará en el historial y
              dejará de ofrecerse para operaciones nuevas.
            </p>
            <p>Esta acción no se puede deshacer desde la pantalla.</p>
            {deleteProductsError && (
              <p className="form-error" role="alert">
                {deleteProductsError}
              </p>
            )}
          </div>
          <div className="dialog-actions">
            <button
              type="button"
              className="sc-button secondary"
              disabled={busy}
              onClick={() => setDeleteProductsOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="sc-button danger"
              disabled={busy}
              onClick={() => void deleteSelectedProducts()}
            >
              {busy ? 'Procesando…' : `Confirmar eliminación (${selectedProducts.size})`}
            </button>
          </div>
        </Modal>
      )}
      {discard && (
        <Modal title="Cambios sin guardar" close={() => setDiscard(null)}>
          <p className="form-body">
            Tienes una captura pendiente. Puedes seguir editando o descartarla para continuar.
          </p>
          <div className="dialog-actions">
            <button className="sc-button secondary" onClick={() => setDiscard(null)}>
              Seguir editando
            </button>
            <button
              className="sc-button danger"
              onClick={() => {
                setEdit(null);
                setCreate(false);
                setDiscard(null);
                discard();
              }}
            >
              Descartar y continuar
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function DatabaseScrollControl({ grid }: { grid: RefObject<HTMLDivElement | null> }) {
  const [position, setPosition] = useState({ left: 0, max: 0 });
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const sync = () => {
      const next = {
        left: Math.round(element.scrollLeft),
        max: Math.max(0, element.scrollWidth - element.clientWidth),
      };
      setPosition((previous) =>
        previous.left === next.left && previous.max === next.max ? previous : next
      );
    };
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    const table = element.querySelector('table');
    if (table) observer.observe(table);
    element.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', sync);
    };
  }, [grid]);
  if (!position.max) return null;
  const move = (left: number) => grid.current?.scrollTo({ left, behavior: 'instant' });
  return (
    <div className="database-scroll-control">
      <span>Columnas</span>
      <button
        aria-label="Ver columnas anteriores"
        disabled={position.left <= 0}
        onClick={() => move(position.left - 240)}
      >
        <ChevronLeft size={15} />
      </button>
      <input
        type="range"
        aria-label="Desplazamiento horizontal de columnas"
        min={0}
        max={position.max}
        value={position.left}
        onChange={(event) => move(Number(event.target.value))}
      />
      <button
        aria-label="Ver columnas siguientes"
        disabled={position.left >= position.max}
        onClick={() => move(position.left + 240)}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  );
}

function DatabaseAction({
  sheetId,
  action,
  mutate,
  saved,
  close,
}: {
  sheetId: SheetId;
  action: Action;
  mutate: DatabaseMutate;
  saved: () => void;
  close: () => void;
}) {
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [direction, setDirection] = useState('add');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keys = useRef(new Map<string, string>());
  const row = action.row;
  const unknown = row.stock === null;
  const stock = Number(row.stock || 0);
  const amount = Number(quantity || 0);
  const after = unknown ? amount : stock + (direction === 'remove' ? -amount : amount);
  const title =
    action.kind === 'stock'
      ? unknown
        ? 'Registrar conteo inicial'
        : 'Agregar o retirar existencias'
      : action.kind === 'void'
        ? 'Anular registro'
        : 'Eliminar del catálogo';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      let payload: Record<string, unknown>;
      if (action.kind === 'stock') {
        if (
          !quantity ||
          !Number.isSafeInteger(amount) ||
          amount < (unknown ? 0 : 1) ||
          after < 0
        ) {
          throw new Error('Captura una cantidad entera válida.');
        }
        payload = {
          action: 'adjustStock',
          productId: row.id,
          delta: unknown ? amount : direction === 'remove' ? -amount : amount,
          initialCount: unknown,
          expectedRevision: row.revision,
          reason: direction === 'remove' ? 'merma' : 'entrada',
          note: reason,
        };
      } else if (action.kind === 'void') {
        payload = {
          action: sheetId === 'sales' ? 'voidSale' : 'voidPayment',
          id: row.id,
          confirmation: 'ANULAR',
          reason,
        };
      } else {
        payload = {
          action:
            sheetId === 'services'
              ? 'deleteService'
              : sheetId === 'models'
                ? 'deleteDeviceModel'
                : 'deleteMethod',
          id: row.id,
          key: row.key,
        };
      }
      const signature = JSON.stringify(payload);
      const key = keys.current.get(signature) || crypto.randomUUID();
      keys.current.set(signature, key);
      await mutate({ ...payload, requestKey: key });
      saved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      close={() => {
        if (!busy) close();
      }}
    >
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          <div className="form-body">
            <h3>{String(row.name || row.label || `Registro ${row.id}`)}</h3>
            {action.kind === 'stock' ? (
              <>
                {!unknown && (
                  <Field label="Movimiento">
                    <select
                      value={direction}
                      onChange={(e) => setDirection(e.target.value)}
                    >
                      <option value="add">Agregar piezas</option>
                      <option value="remove">Retirar piezas</option>
                    </select>
                  </Field>
                )}
                <Field label={unknown ? 'Piezas contadas en el negocio' : 'Cantidad de piezas'}>
                  <input
                    autoFocus
                    required
                    type="number"
                    min={unknown ? 0 : 1}
                    step="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                  />
                </Field>
                <p className="database-stock-preview">
                  {unknown ? 'Antes: pendiente de conteo' : `Antes: ${stock} piezas`} → Quedará:{' '}
                  <strong>{after} piezas</strong>
                </p>
                {unknown && (
                  <p>
                    Escribe el total que tienes físicamente. Después podrás registrar entradas
                    de nuevas piezas.
                  </p>
                )}
              </>
            ) : (
              <p>
                {action.kind === 'void'
                  ? 'Se conservará el registro anulado y se ajustarán sus efectos en el saldo o inventario.'
                  : 'Si ya se utilizó, dejará de ofrecerse en nuevas operaciones y seguirá visible en el historial.'}
              </p>
            )}
            {action.kind !== 'retire' && (
              <Field label="Motivo">
                <textarea
                  required
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={action.kind === 'stock' ? 'Compra, conteo físico, merma…' : ''}
                />
              </Field>
            )}
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
          </div>
          <div className="dialog-actions">
            <button type="button" className="sc-button secondary" onClick={close}>
              Cancelar
            </button>
            <button className={'sc-button ' + (action.kind === 'stock' ? 'primary' : 'danger')}>
              {busy
                ? 'Guardando…'
                : action.kind === 'stock'
                  ? 'Guardar movimiento'
                  : action.kind === 'void'
                    ? 'Confirmar anulación'
                    : 'Confirmar eliminación'}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
