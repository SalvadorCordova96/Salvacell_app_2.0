'use client';

import { useState } from 'react';
import { Field, Modal } from '@/lib/ui';
import { FinanceTip } from '@/modules/finance/finance-tip';

type Scope = 'business' | 'personal';
type Category = { id: number; name: string; scope: string; kind: string; active: number; sort: number; revision: number };
type History = { id: number; categoryId: number; action: string; detail: { before?: unknown; after?: unknown; reason?: string; actorId?: number; changedAt?: string }; createdAt: string; actorId: number | null };
type FinancialHistory = { id: number; entity: string; entityId: number | null; operation: string; actor: string; actorId: number | null; date: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; reason: string | null };
type Props = { scope: Scope; canWrite: boolean; categories: Category[]; categoryHistory: History[]; financialHistory: FinancialHistory[]; onAction: (action: Record<string, unknown>) => Promise<unknown> };

const kindLabel: Record<string, string> = { income: 'Ingreso', expense: 'Gasto', debt: 'Deuda', obligation: 'Obligación', other: 'Otro' };
const fieldLabel: Record<string, string> = { name: 'Nombre', kind: 'Tipo', scope: 'Área', currency: 'Moneda', amountCents: 'Importe', thresholdCents: 'Umbral', reserveCents: 'Colchón', principalCents: 'Capital', initialBalanceCents: 'Saldo inicial', frequency: 'Frecuencia', nextDueOn: 'Próximo vencimiento', sort: 'Orden', active: 'Estado', revision: 'Revisión', targetCents: 'Meta', monthlyTargetCents: 'Objetivo mensual', categoryId: 'Categoría', applyTo: 'Alcance del cambio', changedFields: 'Campos modificados', customIntervalDays: 'Intervalo en días', priority: 'Prioridad', startsOn: 'Inicio', method: 'Método', previousNextDueOn: 'Vencimiento anterior', newNextDueOn: 'Vencimiento nuevo', horizonDays: 'Horizonte', remainderPolicy: 'Remanente', remainderFundName: 'Fondo para remanente', destinations: 'Destinos', capCents: 'Tope', paused: 'Pausado', conditionMinimumCents: 'Condición mínima' };
const operationLabel: Record<string, string> = { created: 'Creación', updated: 'Actualización', archived: 'Archivo', reordered: 'Cambio de orden', configured: 'Configuración', settled: 'Liquidación', paid: 'Pago', partially_paid: 'Abono parcial', reversed: 'Corrección', rescheduled: 'Reprogramación', cancelled: 'Cancelación', rules_saved: 'Regla guardada', rules_deactivated: 'Regla desactivada', distribution_applied: 'Distribución aplicada', saved: 'Umbral configurado' };
const entityLabel: Record<string, string> = { account: 'Cuenta', category: 'Categoría', movement: 'Movimiento', debt: 'Deuda', debt_payment: 'Pago de deuda', debt_schedule: 'Calendario de deuda', obligation: 'Obligación', obligation_occurrence: 'Vencimiento', fund: 'Fondo', fund_movement: 'Movimiento de fondo', transfer: 'Transferencia', salary_setting: 'Configuración de sueldo', distribution: 'Regla de distribución', alert_threshold: 'Umbral de alertas' };

function formatSnapshot(snapshot: Record<string, unknown> | null) {
  if (!snapshot) return 'Sin instantánea disponible';
  return Object.entries(snapshot).map(([key, value]) => {
    const label = fieldLabel[key] || key;
    let display = String(value ?? '—');
    if (['amountCents', 'thresholdCents', 'reserveCents', 'principalCents', 'initialBalanceCents', 'targetCents', 'monthlyTargetCents', 'capCents', 'conditionMinimumCents'].includes(key) && typeof value === 'number') {
      const currency = snapshot.currency === 'USD' ? 'USD' : 'MXN';
      display = new Intl.NumberFormat('es-MX', { style: 'currency', currency }).format(value / 100);
    } else if (key === 'active') display = value === true || value === 1 ? 'Activa' : 'Inactiva';
    else if (key === 'scope') display = value === 'personal' ? 'Personal' : value === 'business' ? 'Negocio' : String(value);
    else if (key === 'kind') display = kindLabel[String(value)] || String(value);
    else if (key === 'changedFields' && Array.isArray(value)) display = value.map((field) => fieldLabel[String(field)] || String(field)).join(', ');
    else if (key === 'destinations' && Array.isArray(value)) display = value.map((destination) => {
      if (!destination || typeof destination !== 'object') return '';
      const item = destination as Record<string, unknown>;
      const percentage = typeof item.percentBps === 'number' ? `${(item.percentBps / 100).toLocaleString('es-MX')}%` : 'porcentaje no disponible';
      const priority = typeof item.priority === 'number' ? ` · prioridad ${item.priority}` : '';
      const target = typeof item.targetCents === 'number' ? ` · meta ${new Intl.NumberFormat('es-MX', { style: 'currency', currency: snapshot.currency === 'USD' ? 'USD' : 'MXN' }).format(item.targetCents / 100)}` : '';
      const cap = typeof item.capCents === 'number' ? ` · tope ${new Intl.NumberFormat('es-MX', { style: 'currency', currency: snapshot.currency === 'USD' ? 'USD' : 'MXN' }).format(item.capCents / 100)}` : '';
      const condition = typeof item.conditionMinimumCents === 'number' ? ` · condición desde ${new Intl.NumberFormat('es-MX', { style: 'currency', currency: snapshot.currency === 'USD' ? 'USD' : 'MXN' }).format(item.conditionMinimumCents / 100)}` : '';
      return `${String(item.fundName || 'Fondo no disponible')}: ${percentage}${priority}${target}${cap}${condition}${item.paused ? ' · pausado' : ''}`;
    }).filter(Boolean).join('; ');
    else if (key === 'percentBps' && typeof value === 'number') display = `${(value / 100).toLocaleString('es-MX')}%`;
    else if (key === 'remainderPolicy') display = value === 'fund' ? 'Asignar a fondo' : 'Dejar sin asignar';
    else if (key === 'frequency') display = ({ custom: 'Personalizada', monthly: 'Mensual', weekly: 'Semanal', annual: 'Anual' } as Record<string, string>)[String(value)] || String(value);
    return `${label}: ${display}`;
  }).join(' · ');
}

export function FinanceSettingsWorkspace({ scope, canWrite, categories, categoryHistory, financialHistory, onAction }: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [catDialog, setCatDialog] = useState<{ mode: 'rename' | 'archive'; category: Category } | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftReason, setDraftReason] = useState('');
  const localCategories = categories.filter((category) => category.scope === scope).sort((a, b) => a.sort - b.sort || a.id - b.id);
  async function submit(action: Record<string, unknown>) {
    setBusy(true); setMessage('');
    try { await onAction(action); setMessage('Configuración guardada.'); setCatDialog(null); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo guardar la configuración.'); }
    finally { setBusy(false); }
  }
  function update(category: Category, changes: Record<string, unknown>, reason = '') {
    void submit({ action: 'updateFinancialCategory', scope, id: category.id, expectedRevision: category.revision, requestKey: crypto.randomUUID().replaceAll('-', ''), ...(reason.trim() ? { reason: reason.trim() } : {}), ...changes });
  }
  function reorder(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= localCategories.length) return;
    const ordered = [...localCategories];
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    void submit({ action: 'reorderFinancialCategories', scope, requestKey: crypto.randomUUID().replaceAll('-', ''), categories: ordered.map((item, sort) => ({ id: item.id, expectedRevision: item.revision, sort })) });
  }
  return <section className="finance-settings" aria-labelledby="finance-settings-title">
    <header><h2 id="finance-settings-title" className="finance-title-with-tip">Configuración financiera <FinanceTip align="start" text="Administra el orden, nombre y estado de tus categorías mediante ventanas modales, y consulta la bitácora completa de auditoría." /></h2><p>Ordena y administra categorías. Archivar conserva sus movimientos y evita seleccionarla en registros nuevos.</p></header>
    {message && <p role="status">{message}</p>}
    <div className="finance-settings-categories"><h3 className="finance-title-with-tip">Categorías <FinanceTip align="start" text="Usa las flechas para cambiar el orden en que aparecen al registrar un gasto o ingreso, o abre una ventana modal para renombrarlas o archivarlas." /></h3>
      {localCategories.length === 0 && <p>No hay categorías propias en esta área.</p>}
      {localCategories.map((category, index) => <article key={category.id} className="finance-settings-category">
        <div><strong>{category.name}</strong><span>{kindLabel[category.kind] || category.kind} · {category.active ? 'Activa' : 'Archivada'}</span></div>
        <div className="finance-settings-actions">
          <button type="button" className="sc-button secondary" disabled={!canWrite || busy || index === 0} aria-label={`Subir ${category.name}`} title="Mover esta categoría hacia arriba" onClick={() => reorder(index, -1)}>↑</button>
          <button type="button" className="sc-button secondary" disabled={!canWrite || busy || index === localCategories.length - 1} aria-label={`Bajar ${category.name}`} title="Mover esta categoría hacia abajo" onClick={() => reorder(index, 1)}>↓</button>
          <button type="button" className="sc-button secondary" disabled={!canWrite || busy || !category.active} title="Abrir ventana modal para cambiar el nombre de esta categoría" onClick={() => {
            setDraftName(category.name);
            setDraftReason('');
            setCatDialog({ mode: 'rename', category });
          }}>Renombrar</button>
          <button type="button" className="sc-button secondary" disabled={!canWrite || busy || !category.active} title="Abrir ventana modal para archivar esta categoría sin perder su historial" onClick={() => {
            setDraftReason('');
            setCatDialog({ mode: 'archive', category });
          }}>Archivar</button>
        </div>
      </article>)}
      <h3 className="finance-title-with-tip">Categorías compartidas · solo lectura <FinanceTip align="start" text="Categorías disponibles tanto en Negocio como en Personal." /></h3>
      {categories.filter((category) => category.scope === 'both').map((category) => <article key={category.id} className="finance-settings-category"><div><strong>{category.name}</strong><span>{kindLabel[category.kind] || category.kind} · compartida</span></div><span>Solo lectura</span></article>)}
    </div>
    {catDialog && (
      <Modal
        title={catDialog.mode === 'rename' ? `Renombrar categoría · ${catDialog.category.name}` : `Archivar categoría · ${catDialog.category.name}`}
        eyebrow={scope === 'business' ? 'Negocio' : 'Personal'}
        close={() => { if (!busy) setCatDialog(null); }}
      >
        <div className="finance-modal-guide" aria-hidden="true">
          <strong>Guía rápida:</strong>{' '}
          {catDialog.mode === 'rename'
            ? 'Actualiza el nombre de esta categoría. Todos los movimientos anteriores conservarán su vínculo y el cambio quedará registrado en el historial.'
            : 'Al archivar esta categoría dejará de aparecer en formularios nuevos, pero sus movimientos e informes históricos se conservan intactos.'}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (catDialog.mode === 'rename') {
              if (draftName.trim() && draftName.trim() !== catDialog.category.name) {
                update(catDialog.category, { name: draftName.trim() }, draftReason);
              } else {
                setCatDialog(null);
              }
            } else {
              update(catDialog.category, { active: false }, draftReason);
            }
          }}
        >
          <fieldset className="finance-form" disabled={busy}>
            {catDialog.mode === 'rename' && (
              <Field label="Nuevo nombre de categoría">
                <input required maxLength={160} autoFocus value={draftName} onChange={(e) => setDraftName(e.target.value)} />
              </Field>
            )}
            <Field label="Motivo (opcional)" wide>
              <textarea maxLength={500} rows={3} placeholder="Ej. Mejorar organización de gastos..." value={draftReason} onChange={(e) => setDraftReason(e.target.value)} />
            </Field>
          </fieldset>
          <div className="dialog-actions">
            <button type="button" className="sc-button secondary" disabled={busy} onClick={() => setCatDialog(null)}>Cancelar</button>
            <button className="sc-button primary" disabled={busy}>{busy ? 'Guardando…' : 'Confirmar'}</button>
          </div>
        </form>
      </Modal>
    )}
    <div className="finance-settings-history"><h3>Historial de categorías</h3>
      {categoryHistory.length === 0 ? <p>Aún no hay cambios registrados.</p> : <ol>{categoryHistory.map((event) => {
        const before = event.detail.before as Category | undefined, after = event.detail.after as Category | undefined;
        const changed = before?.name !== after?.name ? `“${before?.name}” → “${after?.name}”` : before?.active !== after?.active ? (after?.active ? 'Reactivada' : 'Archivada') : 'Orden actualizado';
        const actor = financialHistory.find((item) => item.entity === 'category' && item.entityId === event.categoryId && item.date === event.createdAt)?.actor || 'Usuario';
        return <li key={event.id}><strong>{changed}</strong><span>{new Date(event.createdAt).toLocaleString('es-MX', { timeZone: 'America/Tijuana' })} · {actor}</span>
          <p>Antes: {formatSnapshot(before ? { name: before.name, kind: before.kind, active: before.active, sort: before.sort } : null)}</p>
          <p>Después: {formatSnapshot(after ? { name: after.name, kind: after.kind, active: after.active, sort: after.sort } : null)}</p>
          {event.detail.reason && <p>Motivo: {event.detail.reason}</p>}</li>;
      })}</ol>}
    </div>
    <div className="finance-settings-history"><h3>Historial financiero</h3>
      {financialHistory.length === 0 ? <p>Aún no hay operaciones financieras auditadas para esta área.</p> : <ol>{financialHistory.map((event) => <li key={event.id}>
        <strong>{operationLabel[event.operation] || event.operation.replaceAll('_', ' ')} · {entityLabel[event.entity] || event.entity.replaceAll('_', ' ')}{event.entityId ? ` #${event.entityId}` : ''}</strong>
        <span>{new Date(event.date).toLocaleString('es-MX', { timeZone: 'America/Tijuana' })} · {event.actor}</span>
        {(event.before || event.after) && <><p>Antes: {formatSnapshot(event.before)}</p><p>Después: {formatSnapshot(event.after)}</p></>}
        {event.reason && <p>Motivo: {event.reason}</p>}
      </li>)}</ol>}
    </div>
  </section>;
}
