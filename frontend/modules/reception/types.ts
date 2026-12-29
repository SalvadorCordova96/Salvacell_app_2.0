import { type BootData, type Currency, type RecordData } from '@/lib/types';

export type ReceptionCustomer = {
  id: number;
  firstName: string;
  lastName: string;
  phone: string;
  phoneAdditional?: string;
  notes?: string;
};

export type ReceptionSupplier = {
  id: number;
  name: string;
  active: number;
  suppliesParts: number;
  suppliesAccessories: number;
};

export type ReceptionPaymentMethod = {
  key: string;
  label: string;
  active: number;
};

export type ReceptionFormResult = {
  id: number;
  customerId: number;
  receptionId: number;
  orderIds: number[];
  data?: BootData;
};

export type PartDraft = {
  uiKey: string;
  name: string;
  cost: string;
  sourceResponseId: number | null;
  sourceQuoteId: number | null;
  supplierId: string;
  requestQuote: boolean | null;
  quoteSupplierIds: number[];
  morePart: boolean | null;
};

export type RepairDraft = {
  uiKey: string;
  repairType: string;
  problem: string;
  diagnosis: string;
  solution: string;
  notes: string;
  total: string;
  needsPart: boolean | null;
  parts: PartDraft[];
  moreRepair: boolean | null;
  nextAction: 'repair' | 'finish' | null;
};

export type DeviceDraft = {
  uiKey: string;
  selectedHistoryDeviceId?: number | null;
  deviceType: string;
  brand: string;
  model: string;
  currency: Currency;
  notes: string;
  imei: string;
  accessoriesLeft: string;
  physicalCondition: string;
  promisedDate: string;
  technician: string;
  warrantyDays: string;
  deposit: string;
  method: string;
  repairs: RepairDraft[];
  moreDevice: boolean | null;
};

export type ReceptionPayload = {
  action: 'createReception';
  requestKey: string;
  customerId?: number;
  customer?: {
    firstName: string;
    lastName: string;
    phone: string;
    phoneAdditional: string;
    notes: string;
  };
  notes: string;
  devices: Array<
    Omit<
      DeviceDraft,
      'uiKey' | 'selectedHistoryDeviceId' | 'repairs' | 'deposit' | 'warrantyDays' | 'moreDevice'
    > & {
      deposit: number;
      warrantyDays: number;
      deviceId?: number | null;
      repairs: Array<{
        repairType: string;
        problem: string;
        diagnosis: string;
        solution: string;
        notes: string;
        customerTotalCents: number;
        partRequests: Array<{
          name: string;
          internalCostCents: number | null;
          supplierId: number | null;
          supplierName: string;
          requestQuote: boolean;
          quoteSupplierIds: number[];
          sourceResponseId: number | null;
          sourceQuoteId: number | null;
        }>;
      }>;
    }
  >;
};

export type ReceptionDraft = {
  customerId: number | '';
  customer: {
    firstName: string;
    lastName: string;
    phone: string;
    phoneAdditional: string;
    notes: string;
  };
  receptionNotes: string;
  devices: DeviceDraft[];
  requestKey: string;
  activeStepKey: string;
};

/** Ephemeral, operator-confirmed voice intake passed to a new reception form. */
export type ReceptionVoiceDraft = {
  customerId: number | null;
  customer: Record<string, string>;
  devices: Array<Record<string, string>>;
  summary?: string;
};

export type StepKind =
  | 'customer'
  | 'customerField'
  | 'historyDevice'
  | 'deviceField'
  | 'repairField'
  | 'needsPart'
  | 'partField'
  | 'requestQuote'
  | 'quoteSuppliers'
  | 'morePart'
  | 'moreRepair'
  | 'moreDevice'
  | 'addMore'
  | 'summary'
  | 'deposit'
  | 'paymentMethod'
  | 'receptionNotes'
  | 'finish';

export type FlowStep = {
  key: string;
  kind: StepKind;
  title: string;
  shortLabel?: string;
  hint: string;
  deviceKey?: string;
  repairKey?: string;
  partKey?: string;
  field?: string;
  deviceIndex?: number;
  repairIndex?: number;
};

export const getDeviceBranchLabel = (deviceIndex: number): string =>
  deviceIndex === 0 ? 'Dispositivo' : `Dispositivo ${deviceIndex + 1}`;

export const getRepairBranchLabel = (repairIndex: number): string =>
  repairIndex === 0 ? 'Reparación inicial' : `Reparación ${repairIndex + 1}`;

export const newPart = (): PartDraft => ({
  uiKey: crypto.randomUUID(),
  name: '',
  cost: '',
  sourceResponseId: null,
  sourceQuoteId: null,
  supplierId: '',
  requestQuote: null,
  quoteSupplierIds: [],
  morePart: null,
});

export const newRepair = (): RepairDraft => ({
  uiKey: crypto.randomUUID(),
  repairType: '',
  problem: '',
  diagnosis: '',
  solution: '',
  notes: '',
  total: '',
  needsPart: null,
  parts: [],
  moreRepair: null,
  nextAction: null,
});

export const newDevice = (currency: Currency, method: string): DeviceDraft => ({
  uiKey: crypto.randomUUID(),
  selectedHistoryDeviceId: null,
  deviceType: 'movil',
  brand: '',
  model: '',
  currency,
  notes: '',
  imei: '',
  accessoriesLeft: '',
  physicalCondition: '',
  promisedDate: '',
  technician: '',
  warrantyDays: '0',
  deposit: '',
  method,
  repairs: [newRepair()],
  moreDevice: null,
});

export const cents = (value: string) => Math.round((Number(value) || 0) * 100);

export const normalizeSearch = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLocaleLowerCase();

export const newCustomerKey = '__create_customer__';

export const customerFields = [
  ['lastName', 'Apellido del cliente', 'Escribe el apellido del cliente.', 'Apellido'],
  [
    'phoneAdditional',
    'Teléfono de contacto para informar sobre la reparación',
    'Opcional. Número al que se avisará sobre el estado de la reparación.',
    'Tel. contacto',
  ],
  [
    'phone',
    'Teléfono personal para el registro',
    'Opcional. Número personal del cliente para su expediente.',
    'Tel. personal',
  ],
] as const;

export const deviceFields = [
  ['deviceType', 'Tipo de dispositivo', 'Elige qué equipo recibes.', 'Tipo'],
  ['brand', 'Marca del dispositivo', 'Elige una marca activa o registra una nueva.', 'Marca'],
  [
    'model',
    'Modelo del dispositivo',
    'Elige un modelo de la marca seleccionada o registra uno nuevo.',
    'Modelo',
  ],
  [
    'accessoriesLeft',
    'Recordatorio: devolver al cliente sus pertenencias y accesorios',
    'Recuerda devolver al cliente sus pertenencias (chip, funda, memoria). Anota abajo (opcional) solo aquello que se queda en el taller para pruebas o revisión, por ejemplo un cargador o cable.',
    'Accesorios',
  ],
] as const;

export const repairFields = [
  ['problem', 'Problema reportado', '¿Qué comenta el cliente? Puedes dejarlo vacío.', 'Problema'],
  [
    'repairType',
    'Proceso a realizar',
    'Por ejemplo: diagnóstico, cambio de pantalla o cambio de batería.',
    'Proceso',
  ],
] as const;

export const partFields = [
  ['name', 'Nombre de la refacción', '¿Qué pieza necesita este proceso?'],
  ['cost', 'Costo interno estimado', 'Opcional. No aparece en el ticket del cliente.'],
  ['supplierId', 'Proveedor preferido', 'Opcional. Puedes dejarlo sin elegir.'],
] as const;

export function buildReceptionSteps({
  customerId,
  devices,
}: {
  customerId: number | '';
  customer: ReceptionDraft['customer'];
  devices: DeviceDraft[];
  selectedCustomer?: ReceptionCustomer;
  previousCustomerOrders: RecordData[];
}): FlowStep[] {
  const result: FlowStep[] = [
    {
      key: 'customer',
      kind: 'customer',
      title: 'Nombre del cliente',
      shortLabel: 'Nombre',
      hint: 'Escribe el nombre para filtrar perfiles coincidentes o crea un perfil nuevo.',
    },
  ];

  if (!customerId) {
    for (const [field, title, hint, shortLabel] of customerFields) {
      result.push({
        key: `customer:${field}`,
        kind: 'customerField',
        field,
        title,
        shortLabel,
        hint,
      });
    }
  }

  devices.forEach((device, deviceIndex) => {
    for (const [field, title, hint, shortLabel] of deviceFields) {
      result.push({
        key: `device:${device.uiKey}:${field}`,
        kind: 'deviceField',
        deviceKey: device.uiKey,
        deviceIndex,
        field,
        title,
        shortLabel,
        hint,
      });
    }

    device.repairs.forEach((repair, repairIndex) => {
      for (const [field, title, hint, shortLabel] of repairFields) {
        result.push({
          key: `repair:${repair.uiKey}:${field}`,
          kind: 'repairField',
          deviceKey: device.uiKey,
          repairKey: repair.uiKey,
          deviceIndex,
          repairIndex,
          field,
          title,
          shortLabel,
          hint,
        });
      }

      result.push({
        key: `repair:${repair.uiKey}:total`,
        kind: 'repairField',
        deviceKey: device.uiKey,
        repairKey: repair.uiKey,
        deviceIndex,
        repairIndex,
        field: 'total',
        title: 'Precio acordado de la reparación',
        shortLabel: 'Precio',
        hint: 'Anota el precio acordado para esta reparación.',
      });

      result.push({
        key: `repair:${repair.uiKey}:addMore`,
        kind: 'addMore',
        deviceKey: device.uiKey,
        repairKey: repair.uiKey,
        deviceIndex,
        repairIndex,
        title: '¿Se agregará otra reparación al dispositivo?',
        shortLabel: '+ Reparación',
        hint: 'Si respondes sí, se creará una rama para la siguiente reparación de este mismo dispositivo.',
      });
    });

    result.push({
      key: `payment:${device.uiKey}:deposit`,
      kind: 'deposit',
      deviceKey: device.uiKey,
      deviceIndex,
      title: 'Anticipo recibido para este dispositivo',
      shortLabel: 'Anticipo',
      hint: 'Revisa el total calculado del dispositivo y registra el anticipo recibido (opcional).',
    });

    result.push({
      key: `device:${device.uiKey}:promisedDate`,
      kind: 'deviceField',
      deviceKey: device.uiKey,
      deviceIndex,
      field: 'promisedDate',
      title: 'Fecha prometida de entrega',
      shortLabel: 'Entrega',
      hint: 'Opcional. Fecha comprometida de entrega para este dispositivo.',
    });

    result.push({
      key: `device:${device.uiKey}:more`,
      kind: 'moreDevice',
      deviceKey: device.uiKey,
      deviceIndex,
      title: '¿Se agregará otro dispositivo al mismo cliente?',
      shortLabel: '+ Dispositivo',
      hint: 'Si agregas otro dispositivo, quedará en una rama separada bajo el mismo cliente con su propia orden.',
    });
  });

  result.push({
    key: 'summary',
    kind: 'summary',
    title: 'Resumen de la recepción',
    shortLabel: 'Resumen',
    hint: 'Revisa por dispositivo sus reparaciones, total, anticipo y fecha prometida antes de confirmar.',
  });

  return result;
}

export function isReceptionStepFilled(
  step: FlowStep,
  {
    customerId,
    customer,
    devices,
    selectedCustomer,
    receptionNotes,
  }: {
    customerId: number | '';
    customer: ReceptionDraft['customer'];
    devices: DeviceDraft[];
    selectedCustomer?: ReceptionCustomer;
    receptionNotes: string;
  }
): boolean {
  const device = step.deviceKey ? devices.find((item) => item.uiKey === step.deviceKey) : undefined;
  const repair =
    device && step.repairKey
      ? device.repairs.find((item) => item.uiKey === step.repairKey)
      : undefined;
  const part =
    repair && step.partKey ? repair.parts.find((item) => item.uiKey === step.partKey) : undefined;

  switch (step.kind) {
    case 'customer':
      return Boolean(customerId || selectedCustomer || customer.firstName.trim());
    case 'customerField': {
      const val = String(customer[step.field as keyof typeof customer] || '').trim();
      return val.length > 0;
    }
    case 'historyDevice':
      return Boolean(device?.selectedHistoryDeviceId);
    case 'deviceField': {
      if (!device || !step.field) return false;
      const val = String(device[step.field as keyof DeviceDraft] || '').trim();
      return val.length > 0;
    }
    case 'repairField': {
      if (!repair || !step.field) return false;
      const val = String(repair[step.field as keyof RepairDraft] || '').trim();
      if (step.field === 'total') return val !== '' && Number(val) >= 0 && cents(val) > 0;
      return val.length > 0;
    }
    case 'needsPart':
      return repair?.needsPart !== null && repair?.needsPart !== undefined;
    case 'partField': {
      if (!part || !step.field) return false;
      const val = String(part[step.field as keyof PartDraft] || '').trim();
      return val.length > 0;
    }
    case 'requestQuote':
      return part?.requestQuote !== null && part?.requestQuote !== undefined;
    case 'quoteSuppliers':
      return Boolean(part && part.quoteSupplierIds.length > 0);
    case 'morePart':
      return part?.morePart !== null && part?.morePart !== undefined;
    case 'moreRepair':
      return repair?.moreRepair !== null && repair?.moreRepair !== undefined;
    case 'moreDevice':
      return device?.moreDevice !== null && device?.moreDevice !== undefined;
    case 'addMore':
      return repair?.nextAction !== null && repair?.nextAction !== undefined;
    case 'summary':
    case 'finish':
      return (
        Boolean(
          customerId || selectedCustomer || (customer.firstName.trim() && customer.lastName.trim())
        ) &&
        devices.every(
          (item) =>
            item.brand.trim() &&
            item.model.trim() &&
            item.repairs.every(
              (rep) => rep.repairType.trim() && rep.total !== '' && cents(rep.total) > 0
            )
        )
      );
    case 'deposit':
      return Boolean(device && device.deposit.trim() !== '');
    case 'paymentMethod':
      return Boolean(device && device.method.trim() !== '');
    case 'receptionNotes':
      return receptionNotes.trim().length > 0;
    default:
      return false;
  }
}

export function getShortStepLabel(step: FlowStep): string {
  if (step.shortLabel) return step.shortLabel;
  if (step.kind === 'customer') return 'Nombre';
  if (step.kind === 'customerField') {
    if (step.field === 'firstName') return 'Nombre';
    if (step.field === 'lastName') return 'Apellido';
    if (step.field === 'phoneAdditional') return 'Tel. contacto';
    if (step.field === 'phone') return 'Tel. personal';
  }
  if (step.kind === 'historyDevice') return 'Historial';
  if (step.kind === 'deviceField') {
    if (step.field === 'deviceType') return 'Tipo';
    if (step.field === 'brand') return 'Marca';
    if (step.field === 'model') return 'Modelo';
    if (step.field === 'accessoriesLeft') return 'Accesorios';
    if (step.field === 'promisedDate') return 'Entrega';
  }
  if (step.kind === 'repairField') {
    if (step.field === 'problem') return 'Problema';
    if (step.field === 'repairType') return 'Proceso';
    if (step.field === 'total') return 'Precio';
  }
  if (step.kind === 'addMore') return '+ Reparación';
  if (step.kind === 'moreDevice') return '+ Dispositivo';
  if (step.kind === 'summary') return 'Resumen';
  if (step.kind === 'deposit') return 'Anticipo';
  if (step.kind === 'paymentMethod') return 'Método';
  if (step.kind === 'finish') return 'Confirmar';
  return step.title;
}
