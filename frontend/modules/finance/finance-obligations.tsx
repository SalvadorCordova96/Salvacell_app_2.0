'use client';

import { CalendarClock, Pencil, Plus, RefreshCw, XCircle } from 'lucide-react';
import { Field } from '@/lib/ui';
import { money } from '@/lib/types';
import type { Obligation, Occurrence } from '@/modules/finance/finance-types';
import { FinanceTip } from '@/modules/finance/finance-tip';

type Account = { id: number; name: string; currency: string };
type FormState = Record<string, string>;
type Category = { id: number; name: string; kind: string; active: number };
type View = 'open' | 'history';
type Page = { total: number; limit: number } | undefined;
type ObligationChange = { id: number; obligation_id: number; occurrence_id: number | null; related_occurrence_id: number | null; change_type: 'updated' | 'rescheduled' | 'cancelled'; apply_to: 'occurrence' | 'future' | null; previous_snapshot: unknown; new_snapshot: unknown; reason: string; actor_name: string; changed_at: string };
type ManagementDialog = 'updateObligation' | 'rescheduleOccurrence' | 'cancelOccurrence';
type ViewProps = {
  occurrences: Occurrence[];
  obligations: Obligation[];
  obligationChanges?: ObligationChange[];
  occurrencePage: Page;
  occurrenceView: View;
  occurrenceRequestOffset: number;
  loading: boolean;
  canWrite: boolean;
  accounts: Account[];
  frequencyLabel: Record<string, string>;
  displayDate: (value: string) => string;
  todayTijuana: () => string;
  onSelectView: (view: View) => void;
  onChangeOffset: (offset: number) => void;
  onOpen: (dialog: 'obligation' | 'payOccurrence' | ManagementDialog, values: FormState) => void;
};

function obligationValues(obligation: Obligation, occurrence: Occurrence, applyTo: 'occurrence' | 'future'): FormState {
  const intervalDays = Number(obligation.custom_interval_days ?? 0);
  const common = {
    id: String(obligation.id),
    occurrenceId: String(occurrence.id),
    expectedRevision: String(obligation.revision ?? 1),
    applyTo,
    amount: (occurrence.amount_cents / 100).toFixed(2),
    currency: occurrence.currency,
    nextDueOn: occurrence.due_on.slice(0, 10),
  };
  if (applyTo === 'occurrence') return common;
  return {
    ...common,
    name: obligation.name,
    frequency: obligation.frequency,
    customIntervalDays: obligation.frequency === 'every_n_weeks' ? String(intervalDays / 7) : String(intervalDays || ''),
    secondMonthlyDay: String(obligation.second_monthly_day ?? ''),
    categoryId: String(obligation.category_id ?? ''),
    notes: String(obligation.notes ?? ''),
    priority: String(obligation.priority ?? 3),
  };
}

export function FinanceObligationsWorkspace({
  occurrences, obligations, obligationChanges = [], occurrencePage, occurrenceView, occurrenceRequestOffset, loading, canWrite, accounts,
  frequencyLabel, displayDate, todayTijuana, onSelectView, onChangeOffset, onOpen,
}: ViewProps) {
  return <div className="finance-panel">
    <div className="finance-panel-head">
      <div><h3 className="finance-title-with-tip">Obligaciones y vencimientos <FinanceTip align="start" text="Agenda tus gastos fijos (renta, luz, internet, nómina, suscripciones). Cada vencimiento te avisa qué toca pagar y abre una ventana modal al pulsar Registrar abono." /></h3><p>Los vencimientos son recordatorios; solo se descuentan al registrar el pago.</p></div>
      <button className="sc-button primary" type="button" disabled={!canWrite} title="Abrir ventana modal para programar un nuevo compromiso o gasto recurrente" onClick={() => onOpen('obligation', {})}><Plus size={16} /> Agregar obligación</button>
    </div>
    <div className="finance-actions" role="group" aria-label="Filtro de vencimientos">
      <button className={`sc-button ${occurrenceView === 'open' ? 'primary' : 'secondary'}`} type="button" aria-pressed={occurrenceView === 'open'} disabled={loading} onClick={() => onSelectView('open')}>Pendientes y próximos</button>
      <button className={`sc-button ${occurrenceView === 'history' ? 'primary' : 'secondary'}`} type="button" aria-pressed={occurrenceView === 'history'} disabled={loading} onClick={() => onSelectView('history')}>Historial pagado, cancelado y reprogramado</button>
    </div>
    {occurrenceView === 'open' && <p className="finance-form-note">Incluye vencimientos atrasados; los próximos aparecen primero.</p>}
    <div className="finance-obligations">
      {occurrences.map((occurrence) => {
        const obligation = obligations.find((item) => item.id === occurrence.obligation_id);
        const editable = canWrite && occurrence.status === 'pending' && Boolean(obligation);
        const values = obligation ? obligationValues(obligation, occurrence, 'occurrence') : {};
        const futureValues = obligation ? obligationValues(obligation, occurrence, 'future') : {};
        const statusLabel = occurrence.status === 'pending' ? 'Pendiente'
          : occurrence.status === 'partially_paid' ? 'Parcialmente pagado'
            : occurrence.status === 'paid' ? 'Pagado'
              : occurrence.status === 'rescheduled' ? 'Reprogramado' : 'Cancelado';
        return <article className="finance-obligation-card" key={occurrence.id}>
          <div>
            <span><CalendarClock size={16} /> {displayDate(occurrence.due_on)}</span>
            <strong>{occurrence.obligation_name}</strong>
            <small>
              {frequencyLabel[obligation?.frequency || 'once']} · {statusLabel}
              {obligation ? ` · Prioridad ${obligation.priority ?? 3}/5` : ''}
              {occurrence.paid_cents > 0 ? ` · Abonado ${money(occurrence.paid_cents, occurrence.currency as 'MXN' | 'USD')}` : ''}
              {occurrence.status === 'partially_paid' ? ` · Restante ${money(occurrence.outstanding_cents, occurrence.currency as 'MXN' | 'USD')}` : ''}
              {occurrence.rescheduled_to ? ` · Nuevo vencimiento ${displayDate(occurrences.find((item) => item.id === occurrence.rescheduled_to)?.due_on || '')}` : ''}
            </small>
          </div>
          <strong>{money(occurrence.amount_cents, occurrence.currency as 'MXN' | 'USD')}</strong>
          {['pending', 'partially_paid'].includes(occurrence.status) && <button type="button" className="sc-button secondary" disabled={!canWrite || !accounts.some((account) => account.currency === occurrence.currency)} onClick={() => onOpen('payOccurrence', { occurrenceId: String(occurrence.id), currency: occurrence.currency, accountId: String(accounts.find((account) => account.currency === occurrence.currency)?.id || ''), paidAt: todayTijuana(), amount: (occurrence.outstanding_cents / 100).toFixed(2) })}>Registrar abono</button>}
          {editable && <div className="finance-actions" aria-label={`Administrar ${occurrence.obligation_name}`}>
            <button type="button" className="sc-button secondary" onClick={() => onOpen('updateObligation', values)}><Pencil size={15} /> Editar fecha</button>
            <button type="button" className="sc-button secondary" onClick={() => onOpen('updateObligation', futureValues)}><Pencil size={15} /> Editar futuras</button>
            <button type="button" className="sc-button secondary" onClick={() => onOpen('rescheduleOccurrence', { occurrenceId: String(occurrence.id), expectedRevision: String(obligation?.revision ?? 1), newDueOn: occurrence.due_on, reason: '' })}><RefreshCw size={15} /> Reprogramar</button>
            <button type="button" className="sc-button secondary" onClick={() => onOpen('cancelOccurrence', { occurrenceId: String(occurrence.id), expectedRevision: String(obligation?.revision ?? 1), reason: '' })}><XCircle size={15} /> Cancelar</button>
          </div>}
        </article>;
      })}
    </div>
    {occurrencePage?.total === 0 && <p className="finance-empty">{occurrenceView === 'history' ? 'Todavía no hay vencimientos pagados, cancelados o reprogramados.' : 'No hay vencimientos pendientes. Agrega una obligación para comenzar.'}</p>}
    <div className="finance-pagination">
      <button type="button" className="sc-button secondary" disabled={occurrenceRequestOffset === 0 || loading} onClick={() => onChangeOffset(Math.max(0, occurrenceRequestOffset - (occurrencePage?.limit || 50)))}>Anterior</button>
      <span>{Math.min(occurrenceRequestOffset + 1, occurrencePage?.total || 0)}–{Math.min(occurrenceRequestOffset + (occurrencePage?.limit || 50), occurrencePage?.total || 0)} de {occurrencePage?.total || 0}</span>
      <button type="button" className="sc-button secondary" disabled={occurrenceRequestOffset + (occurrencePage?.limit || 50) >= (occurrencePage?.total || 0) || loading} onClick={() => onChangeOffset(occurrenceRequestOffset + (occurrencePage?.limit || 50))}>Siguiente</button>
    </div>
    {obligationChanges.length > 0 && <details className="finance-history">
      <summary>Cambios recientes en obligaciones</summary>
      <div className="finance-obligations">
        {obligationChanges.map((change) => {
          const obligation = obligations.find((item) => item.id === change.obligation_id);
          const title = change.change_type === 'rescheduled' ? 'Vencimiento reprogramado' : change.change_type === 'cancelled' ? 'Vencimiento cancelado' : 'Obligación actualizada';
          const when = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Tijuana' }).format(new Date(change.changed_at));
          return <article className="finance-obligation-card" key={change.id}>
            <div><strong>{title}{obligation ? ` · ${obligation.name}` : ''}</strong><small>{when} · {change.actor_name}{change.apply_to ? ` · ${change.apply_to === 'occurrence' ? 'Solo este vencimiento' : 'Este y futuros vencimientos'}` : ''}{change.reason ? ` · ${change.reason}` : ''}</small></div>
          </article>;
        })}
      </div>
    </details>}
  </div>;
}

type FormProps = { dialog: string | null; form: FormState; set: (key: string, value: string) => void; categories: Category[]; frequencyLabel: Record<string, string>; todayTijuana: () => string };

function ScheduleFields({ form, set, frequencyLabel, todayTijuana }: Pick<FormProps, 'form' | 'set' | 'frequencyLabel' | 'todayTijuana'>) {
  return <>
    <Field label="Frecuencia"><select value={form.frequency || 'monthly'} onChange={(event) => set('frequency', event.target.value)}>{Object.entries(frequencyLabel).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
    {['custom', 'every_n_weeks'].includes(form.frequency || '') && <Field label={form.frequency === 'every_n_weeks' ? 'Semanas entre vencimientos' : 'Días entre vencimientos'}><input type="number" required min="1" max={form.frequency === 'every_n_weeks' ? 520 : 3650} value={form.customIntervalDays || ''} onChange={(event) => set('customIntervalDays', event.target.value)} /></Field>}
    {form.frequency === 'twice_monthly' && <Field label="Segunda fecha del mes"><input type="number" required min="1" max="31" value={form.secondMonthlyDay || ''} onChange={(event) => set('secondMonthlyDay', event.target.value)} /></Field>}
    <Field label="Primer vencimiento"><input type="date" required value={form.nextDueOn || todayTijuana()} onChange={(event) => set('nextDueOn', event.target.value)} /></Field>
  </>;
}

export function ObligationFormFields({ dialog, form, set, categories, frequencyLabel, todayTijuana }: FormProps) {
  return <>
    {dialog === 'obligation' && <>
      <Field label="Nombre"><input required maxLength={160} autoFocus value={form.name || ''} onChange={(event) => set('name', event.target.value)} /></Field>
      <Field label="Importe por vencimiento"><input type="number" min="0.01" step="0.01" required value={form.amount || ''} onChange={(event) => set('amount', event.target.value)} /></Field>
      <Field label="Moneda"><select value={form.currency || 'MXN'} onChange={(event) => set('currency', event.target.value)}><option value="MXN">MXN</option><option value="USD">USD</option></select></Field>
      <ScheduleFields form={form} set={set} frequencyLabel={frequencyLabel} todayTijuana={todayTijuana} />
      <Field label="Categoría (opcional)"><select value={form.categoryId || ''} onChange={(event) => set('categoryId', event.target.value)}><option value="">Sin categoría</option>{categories.filter((item) => item.active && ['obligation', 'expense'].includes(item.kind)).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
    </>}
  </>;
}

export function ObligationManagementFormFields({ dialog, form, set, categories, frequencyLabel, todayTijuana }: FormProps) {
  return <>
    {dialog === 'updateObligation' && <>
      {form.applyTo === 'future' && <Field label="Nombre"><input required maxLength={160} autoFocus value={form.name || ''} onChange={(event) => set('name', event.target.value)} /></Field>}
      <Field label="Importe por vencimiento"><input type="number" min="0.01" step="0.01" required value={form.amount || ''} onChange={(event) => set('amount', event.target.value)} /></Field>
      <Field label="Moneda"><select value={form.currency || 'MXN'} onChange={(event) => set('currency', event.target.value)}><option value="MXN">MXN</option><option value="USD">USD</option></select></Field>
      {form.applyTo === 'occurrence' && <Field label="Fecha del vencimiento"><input type="date" required value={form.nextDueOn || todayTijuana()} onChange={(event) => set('nextDueOn', event.target.value)} /></Field>}
      {form.applyTo === 'future' && <>
        <ScheduleFields form={form} set={set} frequencyLabel={frequencyLabel} todayTijuana={todayTijuana} />
        <Field label="Categoría (opcional)"><select value={form.categoryId || ''} onChange={(event) => set('categoryId', event.target.value)}><option value="">Sin categoría</option>{categories.filter((item) => item.active && ['obligation', 'expense'].includes(item.kind)).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
        <Field label="Prioridad"><select value={form.priority || '3'} onChange={(event) => set('priority', event.target.value)}><option value="1">1 · Urgente</option><option value="2">2 · Alta</option><option value="3">3 · Normal</option><option value="4">4 · Baja</option><option value="5">5 · Flexible</option></select></Field>
        <Field label="Notas"><textarea maxLength={1000} value={form.notes || ''} onChange={(event) => set('notes', event.target.value)} /></Field>
        <p className="finance-form-note">Se actualizarán los vencimientos pendientes desde esta fecha. Los pagos y vencimientos con pagos parciales conservarán sus datos.</p>
      </>}
    </>}
    {dialog === 'rescheduleOccurrence' && <>
      <Field label="Nueva fecha"><input type="date" required value={form.newDueOn || todayTijuana()} onChange={(event) => set('newDueOn', event.target.value)} /></Field>
      <Field label="Motivo"><textarea required minLength={1} maxLength={500} value={form.reason || ''} onChange={(event) => set('reason', event.target.value)} /></Field>
      <p className="finance-form-note">Se conservará la fecha anterior en el historial. No se registrarán pagos ni movimientos.</p>
    </>}
    {dialog === 'cancelOccurrence' && <>
      <Field label="Motivo de cancelación"><textarea required minLength={1} maxLength={500} autoFocus value={form.reason || ''} onChange={(event) => set('reason', event.target.value)} /></Field>
      <p className="finance-form-note">El vencimiento se conservará en el historial. No se registrarán pagos ni movimientos.</p>
    </>}
  </>;
}

type PaymentProps = { dialog: string | null; form: FormState; set: (key: string, value: string) => void; selectedAccounts: Account[]; todayTijuana: () => string };
export function OccurrencePaymentFormFields({ dialog, form, set, selectedAccounts, todayTijuana }: PaymentProps) {
  return <>
    {dialog === 'payOccurrence' && <>
      <Field label="Importe del pago"><input type="number" required min="0.01" step="0.01" value={form.amount || ''} onChange={(event) => set('amount', event.target.value)} /></Field>
      <Field label="Cuenta de pago"><select required value={form.accountId || ''} onChange={(event) => set('accountId', event.target.value)}>{selectedAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}</select></Field>
      <Field label="Fecha de pago"><input type="date" required value={form.paidAt || todayTijuana()} onChange={(event) => set('paidAt', event.target.value)} /></Field>
    </>}
  </>;
}
