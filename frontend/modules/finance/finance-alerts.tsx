'use client';

import { useState } from 'react';
import { FinanceTip } from '@/modules/finance/finance-tip';

type Scope = 'business' | 'personal';
type Currency = 'MXN' | 'USD';
export type FinancialAlert = {
  id: string;
  scope: Scope;
  kind: 'obligation_due' | 'budget_warning' | 'budget_exceeded' | 'fund_goal' | 'low_cash' | 'cash_shortfall' | 'debt_nearly_paid';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  currency: Currency;
  amount_cents?: number;
  due_on?: string;
  source_id?: number;
  reason?: string;
};
export type FinancialAlertThreshold = { scope: Scope; currency: Currency; threshold_cents: number | null; revision: number };
type Props = {
  scope: Scope;
  canWrite: boolean;
  alerts: FinancialAlert[];
  thresholds: FinancialAlertThreshold[];
  onSaved: () => void;
  onOpenSection: (section: 'obligations' | 'debts' | 'planning' | 'distribution') => void;
};

const currencies: Currency[] = ['MXN', 'USD'];
const sectionFor = (kind: FinancialAlert['kind']): 'obligations' | 'debts' | 'planning' | 'distribution' => {
  if (kind === 'obligation_due') return 'obligations';
  if (kind === 'debt_nearly_paid') return 'debts';
  if (kind === 'fund_goal') return 'distribution';
  return 'planning';
};
const sectionLabel = (section: ReturnType<typeof sectionFor>) => ({ obligations: 'Ver vencimientos', debts: 'Ver deudas', planning: 'Ver planeación', distribution: 'Ver fondos' })[section];

export function FinanceAlertsWorkspace(props: Props) {
  return <AlertsEditor key={props.scope} {...props} />;
}

function AlertsEditor({ scope, canWrite, alerts, thresholds, onSaved, onOpenSection }: Props) {
  const [values, setValues] = useState<Record<Currency, string>>(() => Object.fromEntries(currencies.map(currency => {
    const saved = thresholds.find(item => item.currency === currency)?.threshold_cents;
    return [currency, saved === null || saved === undefined ? '' : String(saved / 100)];
  })) as Record<Currency, string>);
  const [revisions, setRevisions] = useState<Record<Currency, number>>(() => Object.fromEntries(currencies.map(currency => [currency, thresholds.find(item => item.currency === currency)?.revision ?? 0])) as Record<Currency, number>);
  const [busy, setBusy] = useState<Currency | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function save(currency: Currency) {
    if (!canWrite || busy) return;
    const input = values[currency].trim();
    if (!/^\d+(\.\d{1,2})?$/.test(input)) { setError('Escribe un umbral válido con hasta dos decimales.'); return; }
    const thresholdCents = Math.round(Number(input) * 100);
    if (!Number.isSafeInteger(thresholdCents) || thresholdCents < 0 || thresholdCents > 2_000_000_000) { setError('El umbral debe ser un importe no negativo dentro del rango permitido.'); return; }
    setBusy(currency); setError(''); setNotice('');
    try {
      const expectedRevision = revisions[currency];
      const response = await fetch('/api/finance', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          action: 'saveFinancialAlertThreshold', scope, currency, thresholdCents, expectedRevision,
          requestKey: crypto.randomUUID().replaceAll('-', ''),
        })
      });
      const body = await response.json() as { error?: string; revision?: number };
      if (!response.ok) throw new Error(body.error || 'No se pudo guardar el umbral.');
      setRevisions(current => ({ ...current, [currency]: body.revision ?? current[currency] + 1 }));
      setNotice(`Umbral de ${currency} guardado. Las alertas se actualizarán al recargar Finanzas.`);
      onSaved();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo guardar el umbral.'); }
    finally { setBusy(null); }
  }

  return <section className="finance-panel finance-alerts" aria-label="Alertas financieras">
    <div className="finance-panel-head"><div><h3 className="finance-title-with-tip">Alertas financieras <FinanceTip align="start" text="Avisos automáticos cuando se acerca un vencimiento, cuando superas un presupuesto mensual o cuando tu efectivo libre baja del umbral que definas abajo." /></h3><p>Avisos calculados al consultar esta área. No pagan, reservan ni mueven dinero.</p></div></div>
    {error && <div className="finance-error" role="alert">{error}</div>}
    {notice && <p className="finance-notice" role="status">{notice}</p>}
    {alerts.length === 0
      ? <p className="finance-empty">No hay alertas para este ámbito con los datos y umbrales configurados.</p>
      : <div className="finance-alert-list">{alerts.map(alert => {
        const section = sectionFor(alert.kind);
        return <article className={`finance-alert finance-alert-${alert.severity}`} key={alert.id}>
          <div><strong>{alert.title}</strong><p>{alert.message}</p>
            {alert.reason && <p className="finance-muted">{alert.reason}</p>}
            {alert.due_on && <p className="finance-muted">Fecha: {alert.due_on}</p>}
          </div>
          <button type="button" className="sc-button secondary" onClick={() => onOpenSection(section)}>{sectionLabel(section)}</button>
        </article>;
      })}</div>}
    <div className="finance-panel-head"><div><h4>Umbral de efectivo libre</h4><p>Se guarda por moneda y ámbito. Un umbral de cero avisa cuando el efectivo libre es cero o negativo. Si queda vacío, no se genera esta alerta.</p></div></div>
    <div className="finance-form-inline">{currencies.map(currency => <label className="finance-field" key={currency}>
      <span>Umbral {currency}</span>
      <input aria-label={`Umbral de efectivo libre ${currency}`} type="number" min="0" step="0.01" value={values[currency]} placeholder="Sin configurar" disabled={!canWrite || busy !== null} onChange={event => setValues(current => ({ ...current, [currency]: event.target.value }))} />
      <button type="button" className="sc-button secondary" disabled={!canWrite || busy !== null || values[currency].trim() === ''} onClick={() => void save(currency)}>{busy === currency ? 'Guardando…' : `Guardar ${currency}`}</button>
      <span className="finance-muted">Revisión {thresholds.find(item => item.currency === currency)?.revision ?? 0}</span>
    </label>)}</div>
  </section>;
}
