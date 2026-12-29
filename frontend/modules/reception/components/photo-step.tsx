'use client';

import { ArrowRight } from 'lucide-react';
import { folio } from '@/lib/types';
import { PhotoEvidence } from '../photo-evidence';
import { getDeviceBranchLabel, type DeviceDraft, type ReceptionFormResult } from '../types';

export function ReceptionPhotoStep({
  createdReception,
  photoDeviceIndex,
  devices,
  printStatus,
  onAdvance,
}: {
  createdReception: ReceptionFormResult;
  photoDeviceIndex: number;
  devices: DeviceDraft[];
  printStatus?: string;
  onAdvance: () => void;
}) {
  const orderId = createdReception.orderIds[photoDeviceIndex];
  const device = devices[photoDeviceIndex];
  const totalOrders = createdReception.orderIds.length;
  const deviceLabel = getDeviceBranchLabel(photoDeviceIndex);

  return (
    <section
      className="panel reception-form guided-reception guided-photo-step"
      aria-labelledby="reception-photo-title"
    >
      <div
        className="guided-progress"
        role="status"
        aria-label={`Fotos del equipo ${photoDeviceIndex + 1} de ${totalOrders}`}
      >
        <div className="guided-progress-label">
          <span>
            Estado físico · {deviceLabel} ({photoDeviceIndex + 1} de {totalOrders})
          </span>
          <span>Orden confirmada: {folio(orderId)}</span>
        </div>
        <progress max={totalOrders} value={photoDeviceIndex + 1} />
      </div>

      <section className="guided-question">
        <div className="guided-prompt">
          <h3 id="reception-photo-title">Toma fotos del estado físico</h3>
          <p>
            La orden {folio(orderId)} ya está registrada. Selecciona una cámara conectada a esta
            computadora para fotografiar {device?.brand} {device?.model}.
          </p>
        </div>
        <PhotoEvidence orderId={orderId} />
        <p className="help">
          La captura es opcional. Puedes usar la cámara integrada, DroidCam u otra cámara que Windows
          reconozca.
        </p>
      </section>

      {printStatus && <p className="notice" role="status">{printStatus}</p>}
      <div className="dialog-actions">
        <button type="button" className="sc-button secondary" onClick={onAdvance}>
          Continuar sin fotos
        </button>
        <button type="button" className="sc-button primary" onClick={onAdvance}>
          {photoDeviceIndex + 1 < totalOrders
            ? 'Siguiente dispositivo'
            : 'Finalizar y abrir órdenes'}
          <ArrowRight size={16} />
        </button>
      </div>
    </section>
  );
}
