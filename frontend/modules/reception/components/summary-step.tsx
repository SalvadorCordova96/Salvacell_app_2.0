'use client';

import { money } from '@/lib/types';
import {
  cents,
  getDeviceBranchLabel,
  getRepairBranchLabel,
  type DeviceDraft,
  type ReceptionCustomer,
  type ReceptionDraft,
} from '../types';

const deviceTypeLabels: Record<string, string> = {
  movil: 'Teléfono móvil',
  tablet: 'Tablet',
  laptop: 'Laptop',
  otro: 'Otro dispositivo',
};

export function ReceptionSummaryStep({
  selectedCustomer,
  customer,
  devices,
  orderTotal,
}: {
  selectedCustomer?: ReceptionCustomer;
  customer: ReceptionDraft['customer'];
  devices: DeviceDraft[];
  orderTotal: (device: DeviceDraft) => number;
}) {
  const customerName = selectedCustomer
    ? `${selectedCustomer.firstName} ${selectedCustomer.lastName}`.trim()
    : `${customer.firstName} ${customer.lastName}`.trim();
  const contactPhone = selectedCustomer
    ? selectedCustomer.phoneAdditional
    : customer.phoneAdditional;
  const personalPhone = selectedCustomer ? selectedCustomer.phone : customer.phone;

  return (
    <div className="guided-summary">
      <section className="guided-summary-customer">
        <h4>{customerName || 'Cliente pendiente'}</h4>
        <dl className="guided-summary-pairs">
          <div>
            <dt>Teléfono de contacto</dt>
            <dd>{contactPhone || 'Sin registrar'}</dd>
          </div>
          <div>
            <dt>Teléfono personal</dt>
            <dd>{personalPhone || 'Sin registrar'}</dd>
          </div>
        </dl>
      </section>
      {devices.map((device, index) => {
        const totalCents = orderTotal(device);
        const depositCents = cents(device.deposit);
        const dueCents = Math.max(0, totalCents - depositCents);
        return (
          <section key={device.uiKey} className="guided-summary-device">
            <header className="guided-summary-device-head">
              <div>
                <span className="guided-summary-kicker">{getDeviceBranchLabel(index)}</span>
                <h4>
                  {device.brand || 'Sin marca'} {device.model || 'Sin modelo'}
                </h4>
                <p className="guided-summary-device-meta">
                  {deviceTypeLabels[device.deviceType] || device.deviceType}
                  {device.accessoriesLeft.trim()
                    ? `. Se queda en el taller: ${device.accessoriesLeft.trim()}`
                    : '. No se queda ningún accesorio.'}
                </p>
              </div>
            </header>
            <ol className="guided-summary-repairs">
              {device.repairs.map((repair, repairIndex) => (
                <li key={repair.uiKey} className="guided-summary-repair">
                  <span className="guided-summary-repair-label">
                    {getRepairBranchLabel(repairIndex)}
                  </span>
                  <div className="guided-summary-repair-body">
                    <span>
                      <em>Problema reportado:</em> {repair.problem.trim() || 'Sin especificar'}
                    </span>
                    <span>
                      <em>Proceso a realizar:</em> {repair.repairType.trim() || 'Sin especificar'}
                    </span>
                  </div>
                  <strong className="guided-summary-repair-price">
                    {money(cents(repair.total), device.currency)}
                  </strong>
                </li>
              ))}
            </ol>
            <dl className="guided-summary-closure">
              <div>
                <dt>Total del dispositivo</dt>
                <dd>{money(totalCents, device.currency)}</dd>
              </div>
              <div>
                <dt>Anticipo recibido</dt>
                <dd>{money(depositCents, device.currency)}</dd>
              </div>
              <div>
                <dt>Saldo pendiente</dt>
                <dd>{money(dueCents, device.currency)}</dd>
              </div>
              <div>
                <dt>Fecha prometida de entrega</dt>
                <dd>{device.promisedDate || 'Por definir'}</dd>
              </div>
            </dl>
          </section>
        );
      })}
      <p className="help">
        Este resumen no expone códigos de desbloqueo ni costos internos de refacciones.
      </p>
    </div>
  );
}
