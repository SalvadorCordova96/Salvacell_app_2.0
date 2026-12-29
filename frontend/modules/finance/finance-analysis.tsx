'use client';
import { money } from '@/lib/types';
import { FinanceTip } from '@/modules/finance/finance-tip';

type Props = { analysis: import('@/modules/finance/finance-types').FinanceAnalysis; period: 'month' | 'year' | 'all'; displayDate: (value: string) => string; onPeriodChange: (value: 'month' | 'year' | 'all') => void; capitalByCurrency?: Partial<Record<'MXN' | 'USD', number>> };

function amount(value: number | null, currency: 'MXN' | 'USD') { return value === null ? 'Desconocido' : money(value, currency); }

export function FinanceAnalysisWorkspace({ analysis, period, displayDate, onPeriodChange, capitalByCurrency = {} }: Props) {
  return <section className="finance-analysis" aria-label="Análisis de rentabilidad">
    <div className="finance-panel">
      <div className="finance-panel-head"><div><h3 className="finance-title-with-tip">Rentabilidad e inventario <FinanceTip align="start" text="Analiza cuánto ganas realmente en reparaciones y venta de accesorios, cuánto vale tu inventario y si tu efectivo libre cubre la reposición." /></h3><p>Los datos históricos usan lo registrado; el inventario muestra una proyección con existencias y precios actuales.</p></div><label className="finance-period">Periodo del análisis<select aria-label="Periodo del análisis" value={period} onChange={event => onPeriodChange(event.target.value as 'month' | 'year' | 'all')}><option value="month">Este mes</option><option value="year">Este año</option><option value="all">Todo el historial</option></select></label></div>
      <p className="finance-analysis-period">{analysis.startDate ? `Desde ${displayDate(analysis.startDate)} · ` : 'Todo el historial · '}hasta {displayDate(analysis.endDate)}. Las monedas se presentan por separado.</p>
      <div className="finance-analysis-groups">
        <article className="finance-analysis-group"><h4>Movimiento real en el libro</h4>{analysis.movements.length ? analysis.movements.map(item => <div className="finance-analysis-row" key={item.currency}><strong>{item.currency} · {item.movement_count} movimientos</strong><span>Ingresos reconocidos {money(item.operating_in_cents, item.currency)}</span><span>Salidas consideradas {money(item.operating_out_cents, item.currency)}</span>{item.debt_interest_out_cents > 0 && <span>Intereses de deuda {money(item.debt_interest_out_cents, item.currency)}</span>}{item.debt_fee_out_cents > 0 && <span>Comisiones de deuda {money(item.debt_fee_out_cents, item.currency)}</span>}<span>Flujo operativo neto {money(item.operating_in_cents - item.operating_out_cents, item.currency)}</span><small>No incluye abonos a capital, financiamientos, transferencias ni compra de inventario; intereses y comisiones sí cuentan como costo. MXN y USD no se combinan.</small></div>) : <p className="finance-empty">No hay movimientos registrados en este periodo.</p>}</article>
        <article className="finance-analysis-group"><h4>Reparaciones cobradas</h4>{analysis.repairs.length ? analysis.repairs.map(item => <div className="finance-analysis-row" key={item.currency}><strong>{item.currency}</strong><span>{item.order_count} órdenes creadas en el periodo</span><span>Cobros netos ocurridos en el periodo {money(item.collected_cents, item.currency)}</span><span>Costos conocidos de esas órdenes {money(item.known_cost_cents, item.currency)}</span><span>Utilidad bruta del ciclo de órdenes con costo completo {money(item.gross_profit_fully_costed_cents, item.currency)}</span><small>{item.orders_with_unknown_cost} órdenes creadas en el periodo tienen costos faltantes; no se estiman. La utilidad usa todos los cobros y devoluciones de las órdenes creadas en el periodo, aunque hayan ocurrido fuera de este rango.</small></div>) : <p className="finance-empty">No hay reparaciones en este periodo.</p>}</article>
        <article className="finance-analysis-group"><h4>Detalle por orden y reparación</h4><p>La fecha de creación determina si la orden entra en el periodo. El cobro neto corresponde a toda la vida de la orden y se muestra una sola vez; los pagos no se atribuyen a reparaciones individuales.</p>{analysis.repair_details.length ? analysis.repair_details.map(order => <div className="finance-analysis-row" key={order.order_id}>
          <strong>Orden #{order.order_id} · {order.currency} · creada {displayDate(order.created_on)}</strong>
          <span>Total pactado de la orden {amount(order.order_agreed_amount_cents, order.currency)}</span>
          <span>Cobro neto de toda la vida de la orden {money(order.lifetime_net_collected_cents, order.currency)}</span>
          {order.repairs.length ? order.repairs.map(repair => <div className="finance-analysis-row" key={repair.repair_id}>
            <strong>{repair.repair_type}</strong>
            <span>Importe pactado {amount(repair.agreed_amount_cents, order.currency)}</span>
            <span>Costo conocido de piezas {amount(repair.known_part_cost_cents, order.currency)}</span>
            <span>Margen preliminar {amount(repair.estimated_margin_cents, order.currency)}</span>
          </div>) : <small>Esta orden no tiene reparaciones registradas para mostrar.</small>}
          <small>El margen preliminar compara el importe pactado con el costo conocido de piezas. No incluye mano de obra, gastos generales ni otros costos; no representa utilidad neta.</small>
        </div>) : <p className="finance-empty">No hay órdenes creadas en este periodo.</p>}</article>
        <article className="finance-analysis-group"><h4>Accesorios vendidos</h4>{analysis.accessories.length ? analysis.accessories.map(item => <div className="finance-analysis-row" key={item.currency}><strong>{item.currency}</strong><span>{item.units_sold} unidades · ingresos asignados {money(item.revenue_cents, item.currency)}</span><span>Costo conocido {money(item.known_cost_cents, item.currency)}</span><span>Ingresos de partidas con costo conocido {money(item.revenue_with_known_cost_cents, item.currency)}</span><small>{item.items_without_known_cost} partidas sin costo histórico confiable.</small></div>) : <p className="finance-empty">No hay ventas de accesorios en este periodo.</p>}</article>
        <article className="finance-analysis-group"><h4>Detalle por producto vendido</h4><p>El ingreso neto de cada partida descuenta la proporción que le corresponde del descuento de la venta. El costo procede del registro histórico de esa venta.</p>{analysis.accessory_details.length ? analysis.accessory_details.map((line, index) => <div className="finance-analysis-row" key={`${line.sale_id}:${line.sku}:${index}`}>
          <strong>{line.product_name}{line.sku ? ` · ${line.sku}` : ''}</strong>
          <span>Venta #{line.sale_id} · {line.currency} · {displayDate(line.sold_on)} · cantidad {line.quantity}</span>
          <span>Ingreso neto asignado {money(line.revenue_cents, line.currency)}</span>
          <span>Costo histórico por unidad {line.unit_cost_cents === null || line.cost_currency === null ? 'Desconocido' : `${money(line.unit_cost_cents, line.cost_currency)} (${line.cost_currency})`}</span>
          <span>Costo conocido de la partida {amount(line.known_cost_cents, line.currency)}</span>
          <span>Margen {amount(line.margin_cents, line.currency)}</span>
        </div>) : <p className="finance-empty">No hay partidas vendidas en este periodo.</p>}</article>
        <article className="finance-analysis-group"><h4>Inventario actual · proyección</h4>{analysis.inventory.length ? analysis.inventory.map(item => <div className="finance-analysis-row" key={item.currency}><strong>{item.currency}</strong><span>{item.units_on_hand} piezas en existencia</span><span>Valor de costo conocido {money(item.known_stock_value_cents, item.currency)}</span><span>Ingreso potencial al vender todo {money(item.potential_revenue_cents, item.currency)}</span><span>Ganancia potencial con costo conocido {money(item.known_potential_profit_cents, item.currency)}</span><small>{item.products_with_unknown_cost} productos con existencia sin costo registrado; valor conocido de {item.products_with_known_cost} productos.</small></div>) : <p className="finance-empty">No hay inventario activo.</p>}</article>
        <article className="finance-analysis-group"><h4>Rotación y reposición preliminar</h4><p>La rotación cuenta unidades vendidas en los últimos 30 días calendario de Tijuana. La sugerencia busca recuperar el mínimo configurado y descuenta piezas de pedidos a proveedor solicitados o parciales. No se registra una compra ni cambia existencias; el catálogo no guarda plazo de entrega.</p>{analysis.inventory_details.length ? analysis.inventory_details.map(item => {
          const freeNow = capitalByCurrency[item.currency];
          const enoughCapital = freeNow !== undefined && item.indicative_restock_cost_cents !== null && item.indicative_restock_cost_cents <= freeNow;
          return <div className="finance-analysis-row" key={item.product_id}>
            <strong>{item.product_name}{item.sku ? ` · ${item.sku}` : ''} · {item.currency}</strong>
            <span>Existencia {item.stock === null ? 'Desconocida' : item.stock} · mínimo {item.minimum_stock === null ? 'Sin configurar' : item.minimum_stock}</span>
            <span>Unidades vendidas en 30 días {item.units_sold_30d} · {item.days_since_last_sale === null ? 'Sin venta en ese periodo' : `última venta hace ${item.days_since_last_sale} días`}</span>
            <span>Piezas pendientes en pedidos abiertos {item.open_purchase_quantity}</span>
            <span>{item.suggested_restock_quantity === null ? (item.minimum_stock === null ? 'Cantidad sugerida desconocida: no hay mínimo configurado.' : 'Cantidad sugerida desconocida: la existencia no está registrada.') : item.suggested_restock_quantity === 0 ? 'No hace falta reponer para alcanzar el mínimo.' : `Sugerencia preliminar: reponer ${item.suggested_restock_quantity} piezas para volver al mínimo.`}</span>
            <span>Costo indicativo {amount(item.indicative_restock_cost_cents, item.currency)}</span>
            <span>Capital libre hoy {freeNow === undefined ? 'Sin dato' : money(freeNow, item.currency)}{item.indicative_restock_cost_cents === null || freeNow === undefined ? '' : enoughCapital ? ' · el costo indicativo cabe en ese saldo' : ' · el costo indicativo supera ese saldo'}</span>
            <small>El costo usa el costo vigente del catálogo, no el costo de una compra nueva. La comparación usa efectivo libre hoy y no incorpora vencimientos futuros. Plazo de entrega desconocido; la sugerencia requiere revisión antes de comprar.</small>
          </div>;
        }) : <p className="finance-empty">No hay productos activos en el catálogo.</p>}</article>
      </div>
      <p className="finance-form-note finance-analysis-note">La utilidad agregada de reparaciones solo se muestra donde cada costo quedó registrado. Los precios y costos históricos faltantes se muestran como desconocidos. La ganancia potencial supone vender todas las existencias al precio actual y no descuenta otros gastos.</p>
    </div>
  </section>;
}
