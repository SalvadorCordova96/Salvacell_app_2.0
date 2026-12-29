'use client';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowDownLeft, ArrowUp, ArrowUpRight, Plus, SlidersHorizontal } from 'lucide-react';
import { renderMovements } from '@/modules/finance/finance-ledger';
import type { Movement } from '@/modules/finance/finance-types';
import { FinanceTip } from '@/modules/finance/finance-tip';

export type DashboardPeriod = 'today' | 'yesterday' | 'week' | 'fortnight' | 'month' | 'year' | 'custom';
export type DashboardMetric = { key: string; label: string; value_cents: number | null; status: 'real' | 'proyectado' | 'unavailable'; basis: string | null; reason: string | null };
export type FinanceDashboard = { period: DashboardPeriod; startDate: string; endDate: string; asOfDate: string; currencies: Array<{ currency: 'MXN' | 'USD'; indicators: DashboardMetric[] }> };

type Dialog = 'account' | 'category' | 'movement' | 'reverse';
type Props = {
  movements: Movement[]; scope: 'business' | 'personal'; canWrite: boolean; movementLabel: Record<string, string>; displayDate: (value: string) => string;
  onOpen: (dialog: Dialog, values: Record<string, string>) => void; onViewAll: () => void;
  dashboard?: FinanceDashboard; onDashboardPeriodChange?: (period: DashboardPeriod) => void;
  onDashboardCustomRangeChange?: (startDate: string, endDate: string) => void;
};

const periodLabels: Record<DashboardPeriod, string> = { today: 'Hoy', yesterday: 'Ayer', week: 'Esta semana', fortnight: 'Quincena', month: 'Este mes', year: 'Este año', custom: 'Rango' };
const fallbackCardOrder = ['cash_total', 'cash_reserved', 'cash_free_after_commitments', 'income_collected', 'gross_profit', 'operating_profit', 'estimated_net_result', 'net_collections', 'upcoming_payments', 'upcoming_obligations', 'upcoming_debt_payments', 'debt_balance', 'salary_accrued', 'salary_pending', 'withdrawable_today', 'personal_free_money', 'personal_obligations', 'inventory_value', 'inventory_potential_gain', 'preliminary_known_margin'];
const defaultCards = ['cash_total', 'cash_reserved', 'cash_free_after_commitments', 'income_collected', 'gross_profit', 'operating_profit', 'estimated_net_result', 'net_collections', 'upcoming_payments', 'upcoming_obligations', 'upcoming_debt_payments', 'debt_balance', 'salary_accrued', 'salary_pending', 'withdrawable_today', 'personal_free_money', 'personal_obligations', 'inventory_value', 'inventory_potential_gain', 'preliminary_known_margin'];
const cardLabels: Record<string, string> = { cash_total: 'Efectivo total', cash_reserved: 'Reservado', cash_free_after_commitments: 'Libre tras compromisos', income_collected: 'Ingresos cobrados', gross_profit: 'Utilidad bruta', operating_profit: 'Utilidad operativa', estimated_net_result: 'Resultado neto estimado', net_collections: 'Cobros y devoluciones netos', upcoming_payments: 'Pagos próximos', upcoming_obligations: 'Obligaciones próximas', upcoming_debt_payments: 'Cuotas de deuda próximas', debt_balance: 'Saldo de deudas', salary_accrued: 'Sueldo acumulado', salary_pending: 'Sueldo pendiente', withdrawable_today: 'Retirable hoy', personal_free_money: 'Dinero libre personal', personal_obligations: 'Obligaciones personales', inventory_value: 'Valor de inventario', inventory_potential_gain: 'Ganancia potencial de inventario', preliminary_known_margin: 'Margen preliminar conocido' };
const cardTips: Record<string, string> = {
  cash_total: 'Suma actual del dinero disponible en todas tus cuentas activas de esta moneda.',
  cash_reserved: 'Dinero separado en tus apartados virtuales (fondos) para metas o imprevistos.',
  cash_free_after_commitments: 'Efectivo que te queda libre después de restar tus apartados y vencimientos próximos.',
  income_collected: 'Entradas reales de dinero por órdenes, ventas o ingresos registrados en el periodo.',
  gross_profit: 'Ingresos cobrados menos el costo conocido de refacciones y productos vendidos.',
  operating_profit: 'Resultado operativo del periodo descontando gastos de operación e intereses de deuda.',
  estimated_net_result: 'Resultado neto estimado tras gastos operativos, costos conocidos y cargos financieros.',
  net_collections: 'Total cobrado en órdenes y punto de venta menos devoluciones a clientes.',
  upcoming_payments: 'Suma de obligaciones fijas y cuotas de deuda que vencen próximamente.',
  upcoming_obligations: 'Gastos fijos recurrentes (renta, luz, internet, etc.) pendientes en el horizonte.',
  upcoming_debt_payments: 'Cuotas proyectadas de tus préstamos o créditos próximos a vencer.',
  debt_balance: 'Capital total pendiente por pagar en tus deudas y financiamientos activos.',
  salary_accrued: 'Sueldo del propietario generado por día calendario desde la fecha configurada.',
  salary_pending: 'Sueldo devengado que aún no te has transferido a tu cuenta personal.',
  withdrawable_today: 'Monto seguro que puedes retirar hoy sin desproteger reservas ni compromisos.',
  personal_free_money: 'Efectivo personal disponible después de descontar tus apartados y compromisos cercanos.',
  personal_obligations: 'Pagos fijos personales pendientes en los próximos 30 días.',
  inventory_value: 'Valor al costo de las piezas y accesorios que tienes actualmente en existencia.',
  inventory_potential_gain: 'Ganancia estimada si vendieras todo tu inventario actual al precio de lista.',
  preliminary_known_margin: 'Diferencia entre el precio acordado en órdenes y el costo registrado de sus piezas.',
};
const storageKey = (scope: string) => `salvacel.finance.dashboard.cards.v1.${scope}`;
const defaultCardsSnapshot = JSON.stringify(defaultCards);

function parseCardOrder(saved: string | null): string[] { try { if (!saved) return defaultCards; const parsed: unknown = JSON.parse(saved); if (!Array.isArray(parsed) || parsed.some((key) => typeof key !== 'string')) return defaultCards; return [...new Set(parsed.filter((key: string) => fallbackCardOrder.includes(key)))]; } catch { return defaultCards; } }
function useCardOrder(scope: string) {
  const saved = useSyncExternalStore((notify) => { const changed = () => notify(); window.addEventListener('storage', changed); window.addEventListener('salvacel-finance-dashboard-cards', changed); return () => { window.removeEventListener('storage', changed); window.removeEventListener('salvacel-finance-dashboard-cards', changed); }; }, () => { try { return window.localStorage.getItem(storageKey(scope)); } catch { return null; } }, () => defaultCardsSnapshot);
  return parseCardOrder(saved);
}
function saveCardOrder(scope: string, change: (current: string[]) => string[]) { try { const next = change(parseCardOrder(window.localStorage.getItem(storageKey(scope)))); window.localStorage.setItem(storageKey(scope), JSON.stringify(next)); window.dispatchEvent(new Event('salvacel-finance-dashboard-cards')); } catch {/* Local preference storage can be disabled. */ } }
function money(cents: number, currency: 'MXN' | 'USD') { return new Intl.NumberFormat('es-MX', { style: 'currency', currency, maximumFractionDigits: 2 }).format(cents / 100); }

export function FinanceDashboardWorkspace({ movements, scope, canWrite, movementLabel, displayDate, onOpen, onViewAll, dashboard, onDashboardPeriodChange, onDashboardCustomRangeChange }: Props) {
  const cardOrder = useCardOrder(scope), [showCardSettings, setShowCardSettings] = useState(false), [customStart, setCustomStart] = useState(''), [customEnd, setCustomEnd] = useState(''), [rangeError, setRangeError] = useState('');
  const setCardOrder = (change: (current: string[]) => string[]) => saveCardOrder(scope, change);
  const knownMetrics = useMemo(() => new Map((dashboard?.currencies || []).flatMap((item) => item.indicators.map((indicator) => [indicator.key, indicator] as const))), [dashboard]);
  const moveCard = (key: string, direction: -1 | 1) => setCardOrder((current) => { const visible = current.filter((item) => knownMetrics.has(item)), index = visible.indexOf(key), target = index + direction; if (index < 0 || target < 0 || target >= visible.length) return current; const next = [...visible];[next[index], next[target]] = [next[target], next[index]]; return [...next, ...current.filter((item) => !knownMetrics.has(item))]; });
  const applyCustomRange = () => {
    if (!customStart || !customEnd || customStart > customEnd) { setRangeError('Elige un rango válido con fecha inicial anterior o igual a la final.'); return; }
    const start = Date.parse(`${customStart}T00:00:00Z`), end = Date.parse(`${customEnd}T00:00:00Z`);
    if ((end - start) / 86_400_000 + 1 > 366) { setRangeError('El rango no puede superar 366 días.'); return; }
    setRangeError(''); onDashboardCustomRangeChange?.(customStart, customEnd);
  };
  const orderedVisible = cardOrder.filter((key) => knownMetrics.has(key));
  const allowedKeys = scope === 'personal' ? new Set(['personal_free_money', 'personal_obligations']) : new Set(fallbackCardOrder.filter((key) => !key.startsWith('personal_')));
  return <div className="finance-panel">
    {dashboard && <section className="finance-dashboard-summary" aria-label="Panel financiero" style={{ display: 'grid', gap: 12 }}>
      <div className="finance-panel-head"><div><h3 className="finance-title-with-tip">Panel financiero <FinanceTip align="start" text="Indicadores calculados en tiempo real. Puedes ocultar o cambiar el orden de las tarjetas con el botón Personalizar tarjetas." /></h3><p>Importes separados por moneda. Corte al {displayDate(dashboard.asOfDate)}; las proyecciones están identificadas.</p></div><button type="button" className="sc-button secondary" title="Elegir qué indicadores ver y en qué orden" aria-expanded={showCardSettings} onClick={() => setShowCardSettings((current) => !current)}><SlidersHorizontal size={16} />Personalizar tarjetas</button></div>
      <div className="finance-dashboard-filters finance-actions"><label>Periodo<select aria-label="Periodo del panel financiero" value={dashboard.period} onChange={(event) => onDashboardPeriodChange?.(event.target.value as DashboardPeriod)}>{Object.entries(periodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{dashboard.period === 'custom' && <div className="finance-dashboard-custom-range finance-actions"><label>Desde<input aria-label="Fecha inicial" type="date" value={customStart || dashboard.startDate} onChange={(event) => setCustomStart(event.target.value)} /></label><label>Hasta<input aria-label="Fecha final" type="date" value={customEnd || dashboard.endDate} onChange={(event) => setCustomEnd(event.target.value)} /></label><button type="button" className="sc-button secondary" onClick={applyCustomRange}>Aplicar</button></div>}<span className="finance-dashboard-range">{displayDate(dashboard.startDate)} – {displayDate(dashboard.endDate)}</span></div>
      {rangeError && <p className="form-error" role="alert">{rangeError}</p>}
      {showCardSettings && <div className="finance-dashboard-card-settings finance-obligations" aria-label="Seleccionar y ordenar tarjetas">
        {cardOrder.filter((key) => { const current = knownMetrics.get(key); return !!current && allowedKeys.has(key); }).map((key, index) => {
          const current = knownMetrics.get(key)!;
          return <div className="finance-dashboard-card-setting finance-obligation-card" key={key}>
            <label><input type="checkbox" checked={true} onChange={() => setCardOrder((order) => order.filter((item) => item !== key))} />{current.label}</label>
            <button type="button" aria-label={`Subir ${current.label}`} disabled={index === 0} onClick={() => moveCard(key, -1)}><ArrowUp size={15} /></button>
            <button type="button" aria-label={`Bajar ${current.label}`} disabled={index === orderedVisible.length - 1} onClick={() => moveCard(key, 1)}><ArrowDown size={15} /></button>
          </div>;
        })}
        {fallbackCardOrder.filter((key) => allowedKeys.has(key) && !cardOrder.includes(key)).map((key) => <label className="finance-dashboard-card-setting finance-obligation-card" key={key}><input type="checkbox" onChange={() => setCardOrder((order) => [...order, key])} />{cardLabels[key]}</label>)}
      </div>}
      {!dashboard.currencies.length ? <p className="finance-empty">No hay cuentas o actividad financiera para mostrar todavía.</p> : dashboard.currencies.map(({ currency, indicators }) => <section className="finance-dashboard-currency" aria-label={`Indicadores en ${currency}`} key={currency}><h4>{currency}</h4><div className="finance-dashboard-grid finance-account-grid">{indicators.filter((indicator) => allowedKeys.has(indicator.key) && orderedVisible.includes(indicator.key)).sort((a, b) => orderedVisible.indexOf(a.key) - orderedVisible.indexOf(b.key)).map((indicator) => { const displayed = indicator.value_cents === null ? 'No disponible' : money(indicator.value_cents, currency); const kind = indicator.status === 'real' ? 'Real' : indicator.status === 'proyectado' ? 'Proyectado' : 'No disponible'; return <article className={`finance-dashboard-card finance-account-card ${indicator.status}`} key={indicator.key}><div className="finance-dashboard-card-head"><h5 className="finance-title-with-tip">{indicator.label} <FinanceTip text={cardTips[indicator.key] || indicator.basis || indicator.label} /></h5><span className="finance-dashboard-status finance-status" title={indicator.status === 'real' ? 'Calculado con movimientos ya registrados' : 'Estimación basada en vencimientos o existencias actuales'}>{kind}</span></div><strong>{displayed}</strong><small>{indicator.reason || indicator.basis}</small></article>; })}</div></section>)}
    </section>}
    <div className="finance-panel-head"><div><h3 className="finance-title-with-tip">Actividad reciente <FinanceTip align="start" text="Últimos movimientos registrados en tus cuentas. Usa los botones de la derecha para registrar un gasto o ingreso en ventana modal." /></h3><p>Los saldos se calculan con movimientos guardados.</p></div><div className="finance-actions"><button type="button" className="sc-button secondary" disabled={!canWrite} title="Abrir ventana modal para registrar un gasto" onClick={() => onOpen('movement', { kind: 'expense', direction: 'out' })}><ArrowUpRight size={15} /> Gasto</button><button type="button" className="sc-button secondary" disabled={!canWrite} title="Abrir ventana modal para registrar un ingreso" onClick={() => onOpen('movement', { kind: 'income', direction: 'in' })}><ArrowDownLeft size={15} /> Ingreso</button><button type="button" className="sc-button primary" disabled={!canWrite} title="Abrir ventana modal de registro de movimiento" onClick={() => onOpen('movement', {})}><Plus size={16} /> Registrar movimiento</button></div></div>{renderMovements(movements, onOpen, scope, canWrite, movementLabel, displayDate)}<button type="button" className="finance-text-button" onClick={onViewAll}>Ver todos los movimientos</button>
  </div>;
}
