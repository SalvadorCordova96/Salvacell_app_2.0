'use client';

import { useState, type FormEvent } from 'react';
import { Search, X } from 'lucide-react';
import { type BootData, money } from '@/lib/types';
import { normalize } from '@/lib/format';
import { type Mutation } from '@/lib/ui';

type Props = { data: BootData; mutate: (p: Mutation) => Promise<{ id: number }>; notify: (s: string) => void };

function catalogQueryMatches(query: string, ...parts: Array<string | number | null | undefined>) {
  const clean = normalize(query);
  if (!clean) return true;
  return normalize(parts.filter(Boolean).join(' ')).includes(clean);
}

export function CatalogSettings({ data, mutate, notify }: Props) {
  const [catalogSearch, setCatalogSearch] = useState('');
  const [modelBrandFilter, setModelBrandFilter] = useState('');
  const [brand, setBrand] = useState('');
  const [brandEdits, setBrandEdits] = useState<Record<number, string>>({});
  const [modelName, setModelName] = useState('');
  const [modelBrandId, setModelBrandId] = useState(String(data.brands.find(item => item.active)?.id ?? ''));
  const [serviceName, setServiceName] = useState('');
  const [servicePrice, setServicePrice] = useState('');
  const [serviceWarranty, setServiceWarranty] = useState('');
  const [methodName, setMethodName] = useState('');
  const [serviceEdits, setServiceEdits] = useState<Record<number, { name: string; price: string; warranty: string }>>({});
  const [methodEdits, setMethodEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function save(payload: Mutation, message: string) {
    setBusy(true);
    try {
      await mutate(payload);
      notify(message);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : 'No se pudo guardar el catálogo.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  const create = (action: string, name: string, extra: Record<string, unknown> = {}) => async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ok = await save({ action, name: name.trim(), active: true, sort: 1000, ...extra }, 'Elemento agregado al catálogo.');
    if (ok) {
      if (action === 'createBrand') setBrand('');
      else if (action === 'createService') {
        setServiceName('');
        setServicePrice('');
        setServiceWarranty('');
      }
    }
  };

  const visibleBrands = data.brands.filter(item => catalogQueryMatches(catalogSearch, item.name));
  const visibleModels = data.deviceModels.filter(
    item => (!modelBrandFilter || String(item.brandId) === modelBrandFilter) && catalogQueryMatches(catalogSearch, item.brandName, item.name)
  );
  const visibleServices = data.services.filter(item => catalogQueryMatches(catalogSearch, item.name, item.currency));
  const visibleMethods = data.paymentMethods.filter(item => catalogQueryMatches(catalogSearch, item.label, item.key));

  return (
    <section className="panel settings-panel catalog-settings" aria-labelledby="catalog-settings-title">
      <div className="section-heading catalog-settings-head">
        <div>
          <h2 id="catalog-settings-title">Catálogos del taller</h2>
          <p>Administra las listas que usan órdenes, ventas y cobros. Los cambios no alteran operaciones anteriores.</p>
        </div>
        <div className="search catalog-filter-search">
          <Search size={16} aria-hidden="true" />
          <input
            aria-label="Buscar en catálogos del taller"
            placeholder="Buscar marca, modelo, servicio o cobro"
            value={catalogSearch}
            onChange={event => setCatalogSearch(event.target.value)}
          />
          {catalogSearch && (
            <button type="button" aria-label="Limpiar búsqueda de catálogos" onClick={() => setCatalogSearch('')}>
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      <p className="catalog-required-note">* Campo obligatorio.</p>

      <div className="catalog-columns">
        <div className="catalog-group">
          <div className="catalog-group-head">
            <h3>Marcas</h3>
            <span className="catalog-count">{visibleBrands.length}</span>
          </div>
          <form className="catalog-add" aria-label="Agregar marca" onSubmit={create('createBrand', brand)}>
            <label className="catalog-add-field">
              <span>Nombre de la marca *</span>
              <input required maxLength={80} value={brand} onChange={e => setBrand(e.target.value)} />
            </label>
            <button type="submit" className="sc-button secondary small" disabled={busy || !brand.trim()}>
              Agregar marca
            </button>
          </form>
          {visibleBrands.length ? (
            <ul className="catalog-list">
              {visibleBrands.map(item => (
                <li key={item.id}>
                  <div className="catalog-item-edit">
                    <label className="catalog-inline-field">
                      <span>Marca *</span>
                      <input
                        aria-label={`Nombre de marca ${item.name}`}
                        value={brandEdits[item.id] ?? item.name}
                        onChange={event => setBrandEdits({ ...brandEdits, [item.id]: event.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy || !(brandEdits[item.id] ?? item.name).trim()}
                      onClick={() => void save({ action: 'updateBrand', id: item.id, name: brandEdits[item.id] ?? item.name, active: item.active, sort: item.sort }, 'Marca actualizada')}
                    >
                      Guardar
                    </button>
                  </div>
                  <div className="catalog-actions">
                    {!item.active && <span className="sc-badge inactivo">Inactiva</span>}
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy}
                      onClick={() => void save({ action: 'updateBrand', id: item.id, name: brandEdits[item.id] ?? item.name, active: !item.active, sort: item.sort }, item.active ? 'Marca desactivada' : 'Marca activada')}
                    >
                      {item.active ? 'Desactivar' : 'Activar'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="catalog-empty-note">{catalogSearch ? 'No hay marcas que coincidan con la búsqueda.' : 'Aún no hay marcas registradas.'}</p>
          )}
        </div>

        <div className="catalog-group">
          <div className="catalog-group-head">
            <h3>Modelos</h3>
            <span className="catalog-count">{visibleModels.length}</span>
          </div>
          <form
            className="catalog-add"
            aria-label="Agregar modelo"
            onSubmit={async event => {
              event.preventDefault();
              const ok = await save({ action: 'createDeviceModel', brandId: Number(modelBrandId), name: modelName.trim(), active: true, sort: 1000 }, 'Modelo agregado al catálogo.');
              if (ok) setModelName('');
            }}
          >
            <label className="catalog-add-field">
              <span>Marca *</span>
              <select required value={modelBrandId} onChange={event => setModelBrandId(event.target.value)}>
                <option value="">Seleccionar marca</option>
                {data.brands.filter(item => item.active).map(item => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            </label>
            <label className="catalog-add-field">
              <span>Modelo *</span>
              <input required maxLength={100} value={modelName} onChange={event => setModelName(event.target.value)} />
            </label>
            <button type="submit" className="sc-button secondary small" disabled={busy || !modelName.trim() || !modelBrandId}>
              Agregar modelo
            </button>
          </form>
          {data.brands.length > 0 && (
            <label className="catalog-inline-field catalog-subfilter">
              <span>Filtrar por marca</span>
              <select aria-label="Filtrar modelos por marca" value={modelBrandFilter} onChange={event => setModelBrandFilter(event.target.value)}>
                <option value="">Todas las marcas</option>
                {data.brands.map(item => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            </label>
          )}
          {visibleModels.length ? (
            <ul className="catalog-list">
              {visibleModels.map(item => (
                <li key={item.id}>
                  <div className="catalog-model-identity">
                    <strong>{item.brandName} {item.name}</strong>
                    {!item.active && <small>Retirado de opciones nuevas</small>}
                  </div>
                  <div className="catalog-actions">
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy}
                      onClick={() => void save({ action: 'updateDeviceModel', id: item.id, brandId: item.brandId, name: item.name, active: !item.active, sort: item.sort }, item.active ? 'Modelo retirado' : 'Modelo activado')}
                    >
                      {item.active ? 'Desactivar' : 'Activar'}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`¿Eliminar ${item.brandName} ${item.name}? Si aparece en órdenes previas se conservará y solo dejará de sugerirse.`)) {
                          void save({ action: 'deleteDeviceModel', id: item.id }, 'Modelo eliminado o archivado');
                        }
                      }}
                    >
                      Eliminar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="catalog-empty-note">{catalogSearch || modelBrandFilter ? 'No hay modelos que coincidan con el filtro.' : 'Aún no hay modelos registrados.'}</p>
          )}
        </div>

        <div className="catalog-group">
          <div className="catalog-group-head">
            <h3>Servicios</h3>
            <span className="catalog-count">{visibleServices.length}</span>
          </div>
          <form
            className="catalog-add"
            aria-label="Agregar servicio"
            onSubmit={create('createService', serviceName, {
              basePrice: servicePrice || '0',
              currency: data.settings.defaultCurrency,
              warrantyDays: Number(serviceWarranty || 0),
            })}
          >
            <label className="catalog-add-field">
              <span>Nombre del servicio *</span>
              <input required maxLength={120} value={serviceName} onChange={e => setServiceName(e.target.value)} />
            </label>
            <label className="catalog-add-field">
              <span>Precio · {data.settings.defaultCurrency}</span>
              <input type="number" min="0" step="0.01" value={servicePrice} onChange={e => setServicePrice(e.target.value)} />
            </label>
            <label className="catalog-add-field">
              <span>Garantía · días</span>
              <input type="number" min="0" max="3650" step="1" value={serviceWarranty} onChange={e => setServiceWarranty(e.target.value)} />
            </label>
            <button type="submit" className="sc-button secondary small" disabled={busy || !serviceName.trim()}>
              Agregar servicio
            </button>
          </form>
          {visibleServices.length ? (
            <ul className="catalog-list">
              {visibleServices.map(item => {
                const edit = serviceEdits[item.id] ?? {
                  name: item.name,
                  price: String(item.basePriceCents / 100),
                  warranty: String(item.warrantyDays),
                };
                return (
                  <li key={item.id} className="catalog-service-item">
                    <div className="catalog-item-edit service-edit">
                      <label className="catalog-inline-field service-name">
                        <span>Servicio *</span>
                        <input
                          aria-label={`Nombre de servicio ${item.name}`}
                          value={edit.name}
                          onChange={event => setServiceEdits({ ...serviceEdits, [item.id]: { ...edit, name: event.target.value } })}
                        />
                      </label>
                      <label className="catalog-inline-field">
                        <span>Precio · {item.currency}</span>
                        <input
                          aria-label={`Precio de ${item.name}`}
                          type="number"
                          min="0"
                          step="0.01"
                          value={edit.price}
                          onChange={event => setServiceEdits({ ...serviceEdits, [item.id]: { ...edit, price: event.target.value } })}
                        />
                      </label>
                      <label className="catalog-inline-field">
                        <span>Garantía · días</span>
                        <input
                          aria-label={`Garantía de ${item.name}`}
                          type="number"
                          min="0"
                          max="3650"
                          value={edit.warranty}
                          onChange={event => setServiceEdits({ ...serviceEdits, [item.id]: { ...edit, warranty: event.target.value } })}
                        />
                      </label>
                      <small>
                        Actual: {money(item.basePriceCents, item.currency)} · {item.warrantyDays} días{!item.active ? ' · retirado' : ''}
                      </small>
                      <button
                        type="button"
                        className="link-button"
                        disabled={busy || !edit.name.trim()}
                        onClick={() => void save({ action: 'updateService', id: item.id, name: edit.name.trim(), basePrice: edit.price, currency: item.currency, warrantyDays: Number(edit.warranty), active: item.active, sort: item.sort }, 'Servicio actualizado')}
                      >
                        Guardar cambios
                      </button>
                    </div>
                    <div className="catalog-actions">
                      <button
                        type="button"
                        className="link-button"
                        disabled={busy}
                        onClick={() => void save({ action: 'updateService', id: item.id, name: item.name, basePrice: String(item.basePriceCents / 100), currency: item.currency, warrantyDays: item.warrantyDays, active: !item.active, sort: item.sort }, item.active ? 'Servicio retirado de opciones nuevas' : 'Servicio activado')}
                      >
                        {item.active ? 'Desactivar' : 'Activar'}
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`¿Eliminar ${item.name}? Si ya se usó, quedará fuera de las opciones nuevas y se conservará en el historial.`)) {
                            void save({ action: 'deleteService', id: item.id }, 'Servicio eliminado o archivado');
                          }
                        }}
                      >
                        Eliminar
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="catalog-empty-note">{catalogSearch ? 'No hay servicios que coincidan con la búsqueda.' : 'Aún no hay servicios registrados.'}</p>
          )}
        </div>

        <div className="catalog-group">
          <div className="catalog-group-head">
            <h3>Métodos de pago</h3>
            <span className="catalog-count">{visibleMethods.length}</span>
          </div>
          <form
            className="catalog-add"
            aria-label="Agregar método de pago"
            onSubmit={async event => {
              event.preventDefault();
              const ok = await save({ action: 'createMethod', label: methodName.trim(), sort: data.paymentMethods.length + 1 }, 'Método de pago agregado.');
              if (ok) setMethodName('');
            }}
          >
            <label className="catalog-add-field">
              <span>Nombre del método *</span>
              <input required maxLength={80} value={methodName} onChange={e => setMethodName(e.target.value)} />
            </label>
            <button type="submit" className="sc-button secondary small" disabled={busy || !methodName.trim()}>
              Agregar método
            </button>
          </form>
          {visibleMethods.length ? (
            <ul className="catalog-list">
              {visibleMethods.map(item => (
                <li key={item.id}>
                  <div className="catalog-item-edit">
                    <label className="catalog-inline-field">
                      <span>Nombre al cobrar *</span>
                      <input
                        aria-label={`Nombre del método de pago ${item.label}`}
                        value={methodEdits[item.key] ?? item.label}
                        onChange={event => setMethodEdits({ ...methodEdits, [item.key]: event.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy || !(methodEdits[item.key] ?? item.label).trim()}
                      onClick={() => void save({ action: 'updateMethod', key: item.key, label: methodEdits[item.key] ?? item.label, active: item.active, sort: item.sort }, 'Método de pago actualizado')}
                    >
                      Guardar
                    </button>
                  </div>
                  <div className="catalog-actions">
                    {!item.active && <span className="sc-badge inactivo">Inactivo</span>}
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy}
                      onClick={() => void save({ action: 'updateMethod', key: item.key, label: methodEdits[item.key] ?? item.label, active: !item.active, sort: item.sort }, item.active ? 'Método retirado de opciones nuevas' : 'Método activado')}
                    >
                      {item.active ? 'Desactivar' : 'Activar'}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`¿Eliminar ${item.label}? Si ya se usó, quedará fuera de las opciones nuevas y se conservará en el historial.`)) {
                          void save({ action: 'deleteMethod', key: item.key }, 'Método eliminado o archivado');
                        }
                      }}
                    >
                      Eliminar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="catalog-empty-note">{catalogSearch ? 'No hay métodos que coincidan con la búsqueda.' : 'Aún no hay métodos registrados.'}</p>
          )}
        </div>
      </div>
    </section>
  );
}
