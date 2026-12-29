'use client';
import { useRef, useState, type FormEvent } from 'react';
import { RecordForm } from '@/modules/reception';
import { PosView } from '@/modules/pos';
import { QuoteForm, RequestForm } from '@/modules/suppliers';
import { Field, type Mutation } from '@/lib/ui';
import { folio, type BootData, type Sale } from '@/lib/types';
import { type SheetDefinition, type SheetColumn } from '@/shared/database-sheets';

export type DatabaseMutate = (payload: Mutation) => Promise<{ id: number; data: BootData; refreshPending?: boolean }>;
export function DatabaseCreate({ sheet, data, mutate, close, saved, printSale, draft }: { sheet: SheetDefinition; data: BootData; mutate: DatabaseMutate; close: () => void; saved: () => void; printSale: (sale: Sale) => void; draft?: Record<string, string> | null }) {
  if (sheet.id === 'orders' || sheet.id === 'quotes') return <RecordForm quote={sheet.id === 'quotes'} settings={data.settings} brands={data.brands} deviceModels={data.deviceModels} services={data.services} paymentMethods={data.paymentMethods} suppliers={data.suppliers} customers={data.customers} orders={data.orders} mutate={mutate} close={close} saved={saved} />;
  if (sheet.id === 'sales') return <PosView data={data} mutate={mutate} notify={() => { }} printSale={sale => { saved(); printSale(sale); }} canManageInventory={false} />;
  if (sheet.id === 'partQuotes') return <QuoteForm data={data} mutate={mutate} close={close} saved={saved} />;
  if (sheet.id === 'priceRequests') return <RequestForm data={data} mutate={mutate} close={close} saved={saved} />;
  return <NewRowForm sheet={sheet} data={data} mutate={mutate} close={close} saved={saved} draft={draft} />;
}

function NewRowForm({ sheet, data, mutate, close, saved, draft }: { sheet: SheetDefinition; data: BootData; mutate: DatabaseMutate; close: () => void; saved: () => void; draft?: Record<string, string> | null }) {
  const [form, setForm] = useState<Record<string, string>>({ active: '1', suppliesAccessories: '1', suppliesParts: '0', sort: '0', warrantyDays: '0', currency: data.settings.defaultCurrency, ...draft });
  const [supplierIds, setSupplierIds] = useState<number[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [supplierName, setSupplierName] = useState(''), [quickSupplier, setQuickSupplier] = useState(false);
  const key = useRef(crypto.randomUUID());
  const columns: SheetColumn[] = sheet.id === 'payments' ? [{ key: 'orderId', label: 'Orden', required: true }, { key: 'amount', label: 'Importe', required: true }, { key: 'method', label: 'Método de pago', required: true }, { key: 'notes', label: 'Notas' }] : sheet.id === 'parts' ? [{ key: 'orderId', label: 'Orden', required: true }, { key: 'name', label: 'Refacción', required: true }] : sheet.columns.filter(c => c.editable);
  const set = (name: string, value: string) => setForm(f => ({ ...f, [name]: value }));
  async function addSupplier() { setBusy(true); setError(''); try { const result = await mutate({ action: 'createSupplier', name: supplierName, phone: '', notes: '', suppliesAccessories: true, suppliesParts: false, active: true }); setSupplierIds(ids => [...ids, result.id]); setQuickSupplier(false); setSupplierName(''); } catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo crear el proveedor.'); } finally { setBusy(false); } }
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); try {
      const actions: Record<string, string> = { products: 'createProduct', suppliers: 'createSupplier', brands: 'createBrand', models: 'createDeviceModel', services: 'createService', methods: 'createMethod', payments: 'payment', parts: 'addPart' };
      const payload: Mutation = { ...form, action: actions[sheet.id], requestKey: key.current, active: form.active === '1', sort: Number(form.sort || 0), warrantyDays: Number(form.warrantyDays || 0) };
      if (sheet.id === 'products') Object.assign(payload, { price: form.priceCents || null, cost: form.costCents || null, stock: form.stock?.trim() ? Number(form.stock) : null, minimumStock: form.minimumStock?.trim() ? Number(form.minimumStock) : null, supplierIds });
      if (sheet.id === 'suppliers') Object.assign(payload, { suppliesAccessories: form.suppliesAccessories === '1', suppliesParts: form.suppliesParts === '1' });
      if (sheet.id === 'models') payload.brandId = Number(form.brandId);
      if (sheet.id === 'services') payload.basePrice = form.basePriceCents || '0';
      if (sheet.id === 'payments' || sheet.id === 'parts') { const order = data.orders.find(o => o.id === Number(form.orderId)); if (!order) throw new Error('Selecciona una orden.'); payload.id = order.id; payload.revision = order.revision; }
      await mutate(payload); saved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo guardar.'); } finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="database-create"><fieldset disabled={busy}><div className="form-grid">
    {columns.map(column => <Field key={column.key} label={column.label + (column.required ? ' *' : '')} wide={column.kind === 'suppliers'}>
      {column.kind === 'suppliers' ? <span className="database-supplier-options">{data.suppliers.filter(s => s.active && s.suppliesAccessories).map(s => <label key={s.id}><input type="checkbox" checked={supplierIds.includes(s.id)} onChange={e => setSupplierIds(ids => e.target.checked ? [...ids, s.id] : ids.filter(id => id !== s.id))} />{s.name}</label>)}<button type="button" className="link-button" onClick={() => setQuickSupplier(v => !v)}>+ Nuevo proveedor</button>{quickSupplier && <span className="database-quick-supplier"><input aria-label="Nombre del nuevo proveedor" value={supplierName} onChange={e => setSupplierName(e.target.value)} placeholder="Nombre del proveedor" /><button className="sc-button secondary" type="button" disabled={!supplierName.trim()} onClick={() => void addSupplier()}>Crear y vincular</button></span>}</span> :
        column.kind === 'boolean' ? <select aria-label={column.label} value={form[column.key] || '0'} onChange={e => set(column.key, e.target.value)}><option value="1">{column.key === 'active' ? 'Activo' : 'Sí'}</option><option value="0">{column.key === 'active' ? 'Inactivo' : 'No'}</option></select> :
          column.kind === 'brand' ? <select aria-label={column.label} required value={form.brandId || ''} onChange={e => set('brandId', e.target.value)}><option value="">Selecciona una marca</option>{data.brands.filter(b => b.active).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select> :
            column.key === 'orderId' ? <select required value={form.orderId || ''} onChange={e => set('orderId', e.target.value)}><option value="">Selecciona una orden</option>{data.orders.filter(o => sheet.id !== 'payments' || o.dueCents > 0).map(o => <option key={o.id} value={o.id}>{folio(o.id)} · {o.firstName} {o.lastName}</option>)}</select> :
              column.key === 'method' ? <select required value={form.method || ''} onChange={e => set('method', e.target.value)}><option value="">Selecciona un método</option>{data.paymentMethods.filter(m => m.active).map(m => <option key={m.id} value={m.key}>{m.label}</option>)}</select> :
                <input autoFocus={column === columns[0]} required={column.required} type={column.kind === 'number' || column.kind === 'money' || column.key === 'amount' ? 'number' : 'text'} min="0" step={column.kind === 'money' || column.key === 'amount' ? '0.01' : '1'} maxLength={column.max} value={form[column.key] || ''} onChange={e => set(column.key, e.target.value)} />}
    </Field>)}
    {(sheet.id === 'products' || sheet.id === 'services') && <Field label="Moneda"><select value={form.currency} onChange={e => set('currency', e.target.value)}><option>MXN</option><option>USD</option></select></Field>}
    {sheet.id === 'products' && <Field label="Existencia inicial (opcional)"><input type="number" min="0" step="1" value={form.stock || ''} onChange={e => set('stock', e.target.value)} placeholder="Pendiente de conteo" /></Field>}
  </div>{error && <p role="alert" className="form-error">{error}</p>}<div className="dialog-actions"><button type="button" className="sc-button secondary" onClick={close}>Cancelar</button><button className="sc-button primary">{busy ? 'Guardando…' : 'Guardar registro'}</button></div></fieldset></form>;
}
