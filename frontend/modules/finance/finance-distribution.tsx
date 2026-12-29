'use client';

import { useMemo, useState } from 'react';
import { FinanceTip } from '@/modules/finance/finance-tip';

type Currency = 'MXN' | 'USD';
type Destination = { fundId: number; percentBps: number; priority: number; capCents: number | null; targetCents: number | null; paused: boolean; condition: null | { kind: 'minimum_surplus_cents'; valueCents: number } };
type Fund = { id: number; name: string; currency: Currency; target_cents: number | null; active: number; balance_cents: number };
type Rules = { id: number; name: string; active: boolean; revision: number; horizonDays: number; reserveCents: number; remainderPolicy: 'unassigned' | 'fund'; remainderFundId: number | null; destinations: Destination[] };
type CurrencyData = { currency: Currency; today: string; end_date: string; horizon_days: number; revision: number; reserve_cents: number | null; cash_cents: number; reserved_cents: number; obligations_cents: number; debt_commitments_cents: number; free_cents: number; projected_free_cents: number; ready: boolean; reasons: string[]; rules: Rules | null; scenarios: Rules[]; preset: { applied: false; destinations: Array<{ name: string; percentBps: number }> } };
type Props = { canWrite: boolean; distribution: { currencies: CurrencyData[]; funds: Fund[] }; onSaved: () => void };

const money = (cents: number, code: Currency) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: code }).format(cents / 100);
const newDestination = (fundId: number): Destination => ({ fundId, percentBps: 0, priority: 1, capCents: null, targetCents: null, paused: false, condition: null });

function simulateDistribution(data: CurrencyData, funds: Fund[], destinations: Destination[], remainderPolicy: 'unassigned' | 'fund', remainderFundId: string) {
  const balances = new Map(funds.map(item => [item.id, item.balance_cents]));
  const sorted = destinations.filter(item => !item.paused && (!item.condition || data.free_cents >= item.condition.valueCents)).slice().sort((a, b) => a.priority - b.priority);
  const result = sorted.reduce((state, item) => {
    const desired = Math.floor(data.free_cents * item.percentBps / 10_000);
    const limited = Math.min(desired, item.capCents ?? desired, item.targetCents === null ? desired : Math.max(0, item.targetCents - (balances.get(item.fundId) ?? 0)));
    const amount = Math.max(0, Math.min(limited, data.free_cents - state.used));
    state.used += amount;
    if (amount > 0) state.allocations.push({ fundId: item.fundId, amountCents: amount });
    return state;
  }, { used: 0, allocations: [] as Array<{ fundId: number; amountCents: number }> });
  let remainder = Math.max(0, data.free_cents - result.used);
  if (remainderPolicy === 'fund' && remainderFundId) {
    const destination = destinations.find(item => item.fundId === Number(remainderFundId) && !item.paused);
    if (destination) {
      const existing = result.allocations.find(item => item.fundId === destination.fundId);
      const current = existing?.amountCents ?? 0;
      const capLeft = destination.capCents === null ? remainder : Math.max(0, destination.capCents - current);
      const targetLeft = destination.targetCents === null ? remainder : Math.max(0, destination.targetCents - (balances.get(destination.fundId) ?? 0) - current);
      const extra = Math.min(remainder, capLeft, targetLeft);
      if (existing) existing.amountCents += extra; else if (extra > 0) result.allocations.push({ fundId: destination.fundId, amountCents: extra });
      remainder -= extra;
    }
  }
  return { allocations: result.allocations, remainder };
}

export function FinanceDistributionWorkspace({ canWrite, distribution, onSaved }: Props) {
  const [currency, setCurrency] = useState<Currency>('MXN');
  const data = distribution.currencies.find(item => item.currency === currency) ?? distribution.currencies[0];
  if (!data) return <section className="finance-panel"><p className="finance-empty">Todavía no hay información de distribución.</p></section>;
  return <DistributionEditor key={`${data.currency}-${data.rules?.id ?? 'none'}-${data.rules?.revision ?? 0}`} canWrite={canWrite} data={data} funds={distribution.funds} onSaved={onSaved} onCurrencyChange={setCurrency} />;
}

function DistributionEditor({ canWrite, data, funds: allFunds, onSaved, onCurrencyChange }: { canWrite: boolean; data: CurrencyData; funds: Fund[]; onSaved: () => void; onCurrencyChange: (value: Currency) => void }) {
  const currency = data.currency;
  const [scenarioId, setScenarioId] = useState(data.rules ? String(data.rules.id) : 'new');
  const selected = scenarioId === 'new' ? null : data.scenarios.find(item => String(item.id) === scenarioId) ?? null;
  const [name, setName] = useState(data.rules?.name ?? 'Principal');
  const [reserve, setReserve] = useState(data.rules ? String(data.rules.reserveCents / 100) : '');
  const [horizon, setHorizon] = useState(String(data.rules?.horizonDays ?? 30));
  const [remainderPolicy, setRemainderPolicy] = useState<'unassigned' | 'fund'>(data.rules?.remainderPolicy ?? 'unassigned');
  const [remainderFundId, setRemainderFundId] = useState(data.rules?.remainderFundId ? String(data.rules.remainderFundId) : '');
  const [destinations, setDestinations] = useState<Destination[]>(data.rules?.destinations ?? []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const funds = allFunds.filter(item => item.currency === currency && item.active === 1);
  const amountCents = /^\d+(\.\d{1,2})?$/.test(reserve.trim()) ? Math.round(Number(reserve) * 100) : null;
  const totalBps = destinations.reduce((sum, item) => sum + item.percentBps, 0);
  const simulated = useMemo(() => simulateDistribution(data, funds, destinations, remainderPolicy, remainderFundId), [data, funds, destinations, remainderPolicy, remainderFundId]);
  const isActiveDraft = Boolean(data.rules && selected?.id === data.rules.id && name === data.rules.name && amountCents === data.rules.reserveCents && Number(horizon) === data.rules.horizonDays && remainderPolicy === data.rules.remainderPolicy && (remainderFundId ? Number(remainderFundId) : null) === data.rules.remainderFundId && JSON.stringify(destinations) === JSON.stringify(data.rules.destinations));
  const update = (index: number, patch: Partial<Destination>) => setDestinations(current => current.map((item, currentIndex) => currentIndex === index ? { ...item, ...patch } : item));
  const addDestination = () => { const first = funds.find(item => !destinations.some(entry => entry.fundId === item.id)); if (first) setDestinations([...destinations, newDestination(first.id)]); };
  const selectScenario = (id: string) => {
    setScenarioId(id || 'new');
    const rule = data.scenarios.find(item => String(item.id) === id);
    if (rule) { setName(rule.name); setReserve(String(rule.reserveCents / 100)); setHorizon(String(rule.horizonDays)); setRemainderPolicy(rule.remainderPolicy); setRemainderFundId(rule.remainderFundId ? String(rule.remainderFundId) : ''); setDestinations(rule.destinations); }
    else { setName(''); setReserve(''); setHorizon('30'); setRemainderPolicy('unassigned'); setRemainderFundId(''); setDestinations([]); }
  };

  async function submit(mode: 'saveFinancialDistributionRules' | 'applyFinancialDistribution') {
    if (!canWrite || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = mode === 'saveFinancialDistributionRules' ? {
        action: mode, scope: 'business', currency, name: name.trim(), expectedRevision: (selected?.name === name.trim() ? selected.revision : data.scenarios.find(item => item.name === name.trim())?.revision) ?? 0,
        reserveCents: amountCents, horizonDays: Number(horizon), remainderPolicy,
        remainderFundId: remainderPolicy === 'fund' ? Number(remainderFundId) : null,
        destinations, requestKey: crypto.randomUUID().replaceAll('-', ''),
      } : {
        action: mode, scope: 'business', currency, expectedRevision: data.rules?.revision,
        confirmed: true, requestKey: crypto.randomUUID().replaceAll('-', ''),
      };
      const response = await fetch('/api/finance', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json() as { error?: string; applied_cents?: number };
      if (!response.ok) throw new Error(body.error || 'No se pudo procesar la distribución.');
      setNotice(mode === 'saveFinancialDistributionRules' ? 'Regla guardada. No se movió dinero.' : `Aportaciones virtuales registradas: ${money(body.applied_cents ?? 0, currency)}.`);
      onSaved();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo procesar la distribución.'); }
    finally { setBusy(false); }
  }

  const apply = () => {
    if (!data.ready || !data.rules || !isActiveDraft) return;
    if (window.confirm(`Aplicar ${money(simulated.allocations.reduce((sum, item) => sum + item.amountCents, 0), currency)} a fondos virtuales en ${currency}?`)) void submit('applyFinancialDistribution');
  };

  return <section className="finance-panel finance-distribution" aria-label="Distribución financiera por moneda">
    <div className="finance-panel-head"><div><h3 className="finance-title-with-tip">Distribución de excedentes <FinanceTip align="start" text="Configura cómo repartir tu efectivo verdaderamente libre (después de apartados, obligaciones, cuotas de deuda y colchón de seguridad) hacia tus fondos virtuales." /></h3><p>Calculada sobre efectivo libre después de reservas, vencimientos y colchón requerido. No usa porcentajes del ingreso bruto.</p></div></div>
    <div className="finance-form-inline">
      <label className="finance-field"><span>Moneda</span><select value={currency} onChange={event => onCurrencyChange(event.target.value as Currency)}><option value="MXN">MXN</option><option value="USD">USD</option></select></label>
      <label className="finance-field"><span>Alternativa guardada</span><select value={scenarioId} onChange={event => selectScenario(event.target.value)}><option value="new">Nueva alternativa</option>{data.scenarios.map(item => <option key={item.id} value={item.id}>{item.name}{item.active ? ' · activa' : ''}</option>)}</select></label>
    </div>
    {error && <div className="finance-error" role="alert">{error}</div>}{notice && <p className="finance-notice" role="status">{notice}</p>}
    <div className="finance-availability"><div className="finance-availability-currency"><strong>{currency} · horizonte {data.horizon_days} días</strong><span>Efectivo total {money(data.cash_cents, currency)}</span><span>Fondos reservados {money(data.reserved_cents, currency)}</span><span>Obligaciones próximas {money(data.obligations_cents, currency)}</span><span>Cuotas proyectadas {money(data.debt_commitments_cents, currency)}</span><span>Colchón requerido {data.reserve_cents === null ? 'Sin configurar' : money(data.reserve_cents, currency)}</span><span>Excedente libre {money(data.free_cents, currency)}</span></div></div>
    {!data.ready && <div className="finance-error" role="status"><strong>Esta moneda requiere revisión antes de aplicar.</strong><ul>{data.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></div>}
    <div className="finance-panel-head"><div><h4>Propuesta inicial, todavía sin aplicar</h4><p>Es solo un preset editable. No crea apartados ni aplica porcentajes hasta guardar y confirmar.</p></div></div>
    <ul className="finance-list">{data.preset.destinations.map(item => <li className="finance-list-row" key={item.name}><strong>{item.name}</strong><span>{item.percentBps / 100}%</span></li>)}</ul>
    <div className="finance-form-inline">
      <label className="finance-field"><span>Nombre de alternativa</span><input value={name} maxLength={80} onChange={event => setName(event.target.value)} /></label>
      <label className="finance-field"><span>Colchón requerido ({currency})</span><input type="number" min="0" step="0.01" value={reserve} onChange={event => setReserve(event.target.value)} /></label>
      <label className="finance-field"><span>Horizonte de compromisos (días)</span><input type="number" min="1" max="365" step="1" value={horizon} onChange={event => setHorizon(event.target.value)} /></label>
    </div>
    <div className="finance-panel-head"><div><h4>Destinos de fondos virtuales</h4><p>Los topes y metas se aplican a cada alternativa. La prioridad ordena el cálculo cuando los límites reducen asignaciones.</p></div><button type="button" className="sc-button secondary" onClick={addDestination} disabled={!canWrite || funds.length <= destinations.length}>Agregar fondo</button></div>
    {destinations.map((item, index) => <article className="finance-fund-card" key={`${item.fundId}-${index}`}>
      <div className="finance-form-inline">
        <label className="finance-field"><span>Fondo</span><select value={item.fundId} onChange={event => update(index, { fundId: Number(event.target.value) })}>{funds.filter(fund => fund.id === item.fundId || !destinations.some((entry, entryIndex) => entryIndex !== index && entry.fundId === fund.id)).map(fund => <option key={fund.id} value={fund.id}>{fund.name} · saldo {money(fund.balance_cents, currency)}</option>)}</select></label>
        <label className="finance-field"><span>Porcentaje</span><input type="number" min="0" max="100" step="0.01" value={(item.percentBps / 100).toFixed(2)} onChange={event => update(index, { percentBps: Math.round(Number(event.target.value) * 100) || 0 })} /></label>
        <label className="finance-field"><span>Prioridad</span><input type="number" min="1" max="100" value={item.priority} onChange={event => update(index, { priority: Number(event.target.value) || 1 })} /></label>
        <label className="finance-field"><span>Tope por aplicación</span><input type="number" min="0" step="0.01" placeholder="Sin tope" value={item.capCents === null ? '' : item.capCents / 100} onChange={event => update(index, { capCents: event.target.value === '' ? null : Math.round(Number(event.target.value) * 100) })} /></label>
        <label className="finance-field"><span>Saldo meta</span><input type="number" min="0" step="0.01" placeholder="Sin meta" value={item.targetCents === null ? '' : item.targetCents / 100} onChange={event => update(index, { targetCents: event.target.value === '' ? null : Math.round(Number(event.target.value) * 100) })} /></label>
      </div>
      <label><input type="checkbox" checked={item.paused} onChange={event => update(index, { paused: event.target.checked })} /> Pausar este destino</label>
      <label><input type="checkbox" checked={item.condition !== null} onChange={event => update(index, { condition: event.target.checked ? { kind: 'minimum_surplus_cents', valueCents: 0 } : null })} /> Aplicar solo si el excedente alcanza un umbral</label>
      {item.condition && <label className="finance-field"><span>Excedente mínimo ({currency})</span><input type="number" min="0" step="0.01" value={item.condition.valueCents / 100} onChange={event => update(index, { condition: { ...item.condition!, valueCents: Math.round(Number(event.target.value) * 100) || 0 } })} /></label>}
      <button type="button" className="sc-button secondary" onClick={() => setDestinations(current => current.filter((_, itemIndex) => itemIndex !== index))}>Quitar destino</button>
    </article>)}
    <div className="finance-form-inline">
      <label className="finance-field"><span>Política del remanente</span><select value={remainderPolicy} onChange={event => setRemainderPolicy(event.target.value as 'unassigned' | 'fund')}><option value="unassigned">Dejar sin asignar</option><option value="fund">Aportar a un fondo</option></select></label>
      {remainderPolicy === 'fund' && <label className="finance-field"><span>Fondo destino del remanente</span><select value={remainderFundId} onChange={event => setRemainderFundId(event.target.value)}><option value="">Selecciona un destino</option>{destinations.map(item => { const fund = funds.find(entry => entry.id === item.fundId); return fund ? <option key={item.fundId} value={item.fundId}>{fund.name}</option> : null; })}</select></label>}
    </div>
    <p className="finance-notice">Porcentajes activos: {(totalBps / 100).toFixed(2)}%. Máximo permitido: 100%.</p>
    <div className="finance-availability"><div className="finance-availability-currency"><strong>Simulación sin cambios</strong>{data.ready ? <>{simulated.allocations.map(item => <span key={item.fundId}>{funds.find(fund => fund.id === item.fundId)?.name}: {money(item.amountCents, currency)}</span>)}<span>Sin asignar: {money(simulated.remainder, currency)}</span></> : <span>Disponible después de revisar los datos de proyección.</span>}</div></div>
    <div className="finance-form-actions"><button type="button" className="sc-button secondary" disabled={!canWrite || busy || amountCents === null || totalBps > 10_000} onClick={() => void submit('saveFinancialDistributionRules')}>{busy ? 'Guardando…' : 'Guardar alternativa'}</button><button type="button" className="sc-button primary" disabled={!canWrite || busy || !data.ready || !isActiveDraft || totalBps > 10_000} onClick={apply}>Revisar y aplicar</button></div>
  </section>;
}
