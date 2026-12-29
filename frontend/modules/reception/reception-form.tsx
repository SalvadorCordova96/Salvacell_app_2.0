'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent, type Key, type ReactNode } from 'react';
import { Button } from '@heroui/react';
import { AlertCircle, ArrowLeft, ArrowRight, Check, ChevronDown, LoaderCircle, Plus } from 'lucide-react';
import {
  date,
  folio,
  money,
  type Brand,
  type Currency,
  type DeviceModel,
  type PartQuote,
  type PriceRequest,
  type RecordData,
  type SupplierResponse,
} from '@/lib/types';
import { DraftRecovery, useFormDraft, type WorkshopDraft } from './hooks/use-form-draft';
import { ReceptionCustomerStep } from './components/customer-step';
import { ReceptionPhone } from './components/reception-phone';
import { ReceptionPhotoStep } from './components/photo-step';
import { ReceptionSummaryStep } from './components/summary-step';
import './reception.css';
import {
  buildReceptionSteps,
  cents,
  getDeviceBranchLabel,
  getRepairBranchLabel,
  getShortStepLabel,
  isReceptionStepFilled,
  newCustomerKey,
  newDevice,
  newPart,
  newRepair,
  normalizeSearch,
  type DeviceDraft,
  type FlowStep,
  type PartDraft,
  type ReceptionCustomer,
  type ReceptionDraft,
  type ReceptionFormResult,
  type ReceptionPayload,
  type ReceptionPaymentMethod,
  type ReceptionSupplier,
  type ReceptionVoiceDraft,
  type RepairDraft,
} from './types';

export type {
  ReceptionCustomer,
  ReceptionSupplier,
  ReceptionPaymentMethod,
  ReceptionFormResult,
  ReceptionVoiceDraft,
};

function normalizeVoicePrice(value: string | undefined) {
  if (!value) return '';
  let normalized = value.trim().replace(/\s|\$|MXN|pesos?/gi, '');
  if (normalized.includes(',')) {
    const lastComma = normalized.lastIndexOf(',');
    const decimalComma = !normalized.includes('.') && normalized.length - lastComma - 1 <= 2;
    normalized = decimalComma
      ? `${normalized.slice(0, lastComma).replace(/,/g, '')}.${normalized.slice(lastComma + 1)}`
      : normalized.replace(/,/g, '');
  }
  return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? normalized : '';
}

function normalizeVoiceDate(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? '' : value;
}

function deviceFromVoiceDraft(
  source: Record<string, string>,
  currency: Currency,
  method: string
): DeviceDraft {
  const device = newDevice(currency, method);
  const deviceType = source.deviceType?.toLocaleLowerCase();
  if (deviceType && ['movil', 'tablet', 'laptop', 'otro'].includes(deviceType)) {
    device.deviceType = deviceType;
  }
  device.brand = source.brand || '';
  device.model = source.model || '';
  device.accessoriesLeft = source.accessoriesLeft || '';
  device.physicalCondition = source.physicalCondition || '';
  device.promisedDate = normalizeVoiceDate(source.promisedDate);
  Object.assign(device.repairs[0], {
    repairType: source.repairType || '',
    problem: source.problem || '',
    total: normalizeVoicePrice(source.agreedPrice),
  });
  return device;
}

/** Guided intake: one customer, multiple device orders, repairs, and independently tracked part requests. */
export function ReceptionForm({
  customers,
  brands = [],
  suppliers = [],
  paymentMethods = [],
  previousOrders = [],
  deviceModels = [],
  priceRequests = [],
  supplierResponses = [],
  partQuotes = [],
  defaultCurrency = 'MXN',
  mutate,
  close,
  saved,
  initialCustomerId,
  assistantDraft,
  voiceDraft,
  clearVoiceDraft,
}: {
  customers: ReceptionCustomer[];
  brands?: Brand[];
  suppliers?: ReceptionSupplier[];
  paymentMethods?: ReceptionPaymentMethod[];
  previousOrders?: RecordData[];
  deviceModels?: DeviceModel[];
  priceRequests?: PriceRequest[];
  supplierResponses?: SupplierResponse[];
  partQuotes?: PartQuote[];
  defaultCurrency?: Currency;
  mutate: (payload: Record<string, unknown>) => Promise<ReceptionFormResult>;
  close: () => void;
  saved: (result: ReceptionFormResult) => void;
  initialCustomerId?: number;
  assistantDraft?: Record<string, string>;
  voiceDraft?: ReceptionVoiceDraft;
  clearVoiceDraft?: () => void;
}) {
  const [createdBrands, setCreatedBrands] = useState<Brand[]>([]);
  const [createdModels, setCreatedModels] = useState<DeviceModel[]>([]);

  const allBrands = useMemo(() => [...brands, ...createdBrands], [brands, createdBrands]);
  const activeBrands = useMemo(() => allBrands.filter((item) => item.active), [allBrands]);
  const allDeviceModels = useMemo(
    () => [...deviceModels, ...createdModels],
    [deviceModels, createdModels]
  );
  const activeModels = useMemo(() => allDeviceModels.filter((item) => item.active), [allDeviceModels]);

  const methodDefault = paymentMethods.find((item) => item.active)?.key || 'efectivo';
  const voiceCustomerId = voiceDraft?.customerId;
  const validVoiceCustomerId =
    voiceCustomerId != null && customers.some((item) => item.id === voiceCustomerId)
      ? voiceCustomerId
      : null;
  const startCustomerId = voiceDraft
    ? validVoiceCustomerId ?? ''
    : initialCustomerId ?? '';
  const intakeCustomer = voiceDraft?.customer;
  const intakeName = [intakeCustomer?.firstName, intakeCustomer?.lastName]
    .filter(Boolean)
    .join(' ');
  const [customerId, setCustomerId] = useState<number | ''>(startCustomerId);
  const [customer, setCustomer] = useState({
    firstName: intakeCustomer?.firstName || assistantDraft?.firstName || '',
    lastName: intakeCustomer?.lastName || assistantDraft?.lastName || '',
    phone: intakeCustomer?.phone || assistantDraft?.phone || '',
    phoneAdditional: intakeCustomer?.phoneAdditional || assistantDraft?.phoneAdditional || '',
    notes: assistantDraft?.customerNotes || '',
  });
  const initialCustomer = customers.find((item) => item.id === startCustomerId);
  const [customerSearch, setCustomerSearch] = useState(
    initialCustomer
      ? `${initialCustomer.firstName} ${initialCustomer.lastName}`.trim()
      : intakeCustomer?.phone || intakeName || assistantDraft?.phone || [assistantDraft?.firstName, assistantDraft?.lastName].filter(Boolean).join(' ')
  );
  const [, setCustomerPickerOpen] = useState(false);
  const [receptionNotes, setReceptionNotes] = useState('');
  const [devices, setDevices] = useState<DeviceDraft[]>(() => {
    if (voiceDraft?.devices.length) {
      return voiceDraft.devices
        .slice(0, 8)
        .map((device) => deviceFromVoiceDraft(device, defaultCurrency, methodDefault));
    }
    const device = newDevice(defaultCurrency, methodDefault);
    if (assistantDraft) {
      device.deviceType = assistantDraft.deviceType || device.deviceType;
      device.brand = assistantDraft.brand || '';
      device.model = assistantDraft.model || '';
      device.imei = assistantDraft.imei || '';
      device.accessoriesLeft = assistantDraft.accessoriesLeft || '';
      device.physicalCondition = assistantDraft.physicalCondition || '';
      device.notes = assistantDraft.deviceNotes || '';
      device.promisedDate = assistantDraft.promisedDate || '';
      device.technician = assistantDraft.technician || '';
      device.warrantyDays = assistantDraft.warrantyDays || '0';
      Object.assign(device.repairs[0], {
        repairType: assistantDraft.repairType || '',
        problem: assistantDraft.problem || '',
        diagnosis: assistantDraft.diagnosis || '',
        solution: assistantDraft.solution || '',
        notes: assistantDraft.repairNotes || '',
      });
    }
    return [device];
  });
  const [activeStepKey, setActiveStepKey] = useState('customer');
  const [catalogDropdownOpen, setCatalogDropdownOpen] = useState<'brand' | 'model' | null>(null);
  const [printStatus, setPrintStatus] = useState('');
  const [createdReception, setCreatedReception] = useState<ReceptionFormResult | null>(null);

  useEffect(() => {
    setCatalogDropdownOpen(null);
  }, [activeStepKey]);
  const [photoDeviceIndex, setPhotoDeviceIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());

  const formRef = useRef<HTMLFormElement>(null);
  const customerSearchInput = useRef<HTMLInputElement>(null);
  const explicitSubmit = useRef<'save' | 'tickets' | 'responsiva' | null>(null);

  const draftPayload: ReceptionDraft = {
    customerId,
    customer,
    receptionNotes,
    devices,
    requestKey,
    activeStepKey,
  };

  const hasDraftContent =
    !!(
      customer.firstName.trim() ||
      customer.lastName.trim() ||
      customer.phone.trim() ||
      customer.phoneAdditional.trim() ||
      customer.notes.trim() ||
      receptionNotes.trim()
    ) ||
    devices.some(
      (device) =>
        device.brand.trim() ||
        device.model.trim() ||
        device.imei.trim() ||
        device.physicalCondition.trim() ||
        device.repairs.some(
          (repair) =>
            repair.repairType.trim() ||
            repair.total.trim() ||
            repair.parts.some((part) => part.name.trim())
        )
    );

  const draft = useFormDraft<ReceptionDraft>({
    kind: 'reception',
    payload: draftPayload,
    enabled: !assistantDraft && !voiceDraft,
    hasContent: hasDraftContent,
    restore: (value) => {
      setCustomerId(value.customerId);
      setCustomer(value.customer);
      setCustomerSearch(
        value.customerId
          ? `${customers.find((item) => item.id === value.customerId)?.firstName || ''} ${customers.find((item) => item.id === value.customerId)?.lastName || ''}`.trim()
          : value.customer.firstName
      );
      setReceptionNotes(value.receptionNotes);
      setDevices(
        (value.devices || []).map((device) => {
          const restored = { ...device } as DeviceDraft & { unlockCode?: string };
          delete restored.unlockCode;
          return {
            ...restored,
            moreDevice: restored.moreDevice ?? null,
            repairs: (restored.repairs || []).map(
              (
                repair: RepairDraft & {
                  partName?: string;
                  partCost?: string;
                  supplierId?: string;
                  requestQuote?: boolean;
                  quoteSupplierIds?: number[];
                }
              ) => ({
                ...repair,
                needsPart: repair.needsPart ?? (repair.partName ? true : false),
                moreRepair: repair.moreRepair ?? null,
                nextAction: repair.nextAction ?? null,
                parts:
                  repair.parts ||
                  (repair.partName
                    ? [
                      {
                        ...newPart(),
                        name: repair.partName,
                        cost: repair.partCost || '',
                        supplierId: repair.supplierId || '',
                        requestQuote: repair.requestQuote || false,
                        quoteSupplierIds: repair.quoteSupplierIds || [],
                      },
                    ]
                    : []),
              })
            ),
          };
        })
      );
      setRequestKey(value.requestKey || crypto.randomUUID());
      setActiveStepKey(value.activeStepKey || 'customer');
    },
  });

  const selectedCustomer = customers.find((item) => item.id === customerId);
  const normalizedCustomerSearch = normalizeSearch(customerSearch);
  const numericCustomerSearch = customerSearch.replace(/\D/g, '');

  const customerMatches = customers
    .filter(
      (item) =>
        !normalizedCustomerSearch ||
        normalizeSearch(
          `${item.firstName} ${item.lastName} ${item.phone} ${item.phoneAdditional || ''}`
        ).includes(normalizedCustomerSearch) ||
        (numericCustomerSearch.length >= 3 &&
          [item.phone, item.phoneAdditional || ''].some((phone) =>
            phone.replace(/\D/g, '').includes(numericCustomerSearch)
          ))
    )
    .sort((a, b) =>
      `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, 'es-MX')
    );

  const exactCustomerMatch = customerMatches.find(
    (item) =>
      normalizeSearch(`${item.firstName} ${item.lastName}`) === normalizedCustomerSearch ||
      (numericCustomerSearch.length >= 3 &&
        [item.phone, item.phoneAdditional || ''].some(
          (phone) => phone.replace(/\D/g, '') === numericCustomerSearch
        ))
  );

  const previousCustomerOrders = useMemo(
    () =>
      selectedCustomer
        ? previousOrders
          .filter((order) => order.customerId === selectedCustomer.id && order.deviceId != null)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
          .filter(
            (order, index, orders) =>
              orders.findIndex((candidate) => candidate.deviceId === order.deviceId) === index
          )
        : [],
    [previousOrders, selectedCustomer]
  );

  const activeSuppliers = suppliers.filter((item) => item.active && item.suppliesParts);

  const steps = useMemo(
    () =>
      buildReceptionSteps({
        customerId,
        customer,
        devices,
        selectedCustomer,
        previousCustomerOrders,
      }),
    [customer, customerId, devices, previousCustomerOrders, selectedCustomer]
  );

  const stepFilledStates = useMemo(
    () =>
      steps.map((step) =>
        isReceptionStepFilled(step, {
          customerId,
          customer,
          devices,
          selectedCustomer,
          receptionNotes,
        })
      ),
    [customer, customerId, devices, receptionNotes, selectedCustomer, steps]
  );

  const currentIndex = Math.max(
    0,
    steps.findIndex((step) => step.key === activeStepKey)
  );
  const currentStep = steps[currentIndex] || steps[0];
  const currentDevice = devices.find((item) => item.uiKey === currentStep.deviceKey);
  const currentRepair = currentDevice?.repairs.find(
    (item) => item.uiKey === currentStep.repairKey
  );
  const repairIndex =
    currentDevice && currentRepair
      ? currentDevice.repairs.findIndex((item) => item.uiKey === currentRepair.uiKey)
      : -1;
  const currentPart = currentRepair?.parts.find((item) => item.uiKey === currentStep.partKey);
  const partIndex =
    currentRepair && currentPart
      ? currentRepair.parts.findIndex((item) => item.uiKey === currentPart.uiKey)
      : -1;

  const navigationRows = useMemo(() => {
    const customerSteps: { step: FlowStep; index: number }[] = [];
    const summarySteps: { step: FlowStep; index: number }[] = [];

    steps.forEach((step, index) => {
      if (step.kind === 'customer' || step.kind === 'customerField') {
        customerSteps.push({ step, index });
      } else if (step.kind === 'summary' || step.kind === 'finish') {
        summarySteps.push({ step, index });
      }
    });

    const deviceGroups = devices.map((device, devIdx) => {
      const devSteps: { step: FlowStep; index: number }[] = [];
      const devClosureSteps: { step: FlowStep; index: number }[] = [];
      const repairGroups = device.repairs.map((repair, repIdx) => {
        const repSteps: { step: FlowStep; index: number }[] = [];
        steps.forEach((step, index) => {
          if (step.deviceKey === device.uiKey && step.repairKey === repair.uiKey) {
            repSteps.push({ step, index });
          }
        });
        return {
          key: repair.uiKey,
          label: getRepairBranchLabel(repIdx),
          steps: repSteps,
        };
      });

      steps.forEach((step, index) => {
        if (step.deviceKey === device.uiKey && !step.repairKey) {
          const isClosure =
            ['deposit', 'paymentMethod', 'moreDevice'].includes(step.kind) ||
            (step.kind === 'deviceField' && step.field === 'promisedDate');
          if (isClosure) {
            devClosureSteps.push({ step, index });
          } else {
            devSteps.push({ step, index });
          }
        }
      });

      return {
        key: device.uiKey,
        label: getDeviceBranchLabel(devIdx),
        deviceSteps: devSteps,
        repairs: repairGroups,
        closureSteps: devClosureSteps,
      };
    });

    const firstDevice = deviceGroups[0];
    const mainSteps = [
      ...customerSteps,
      ...(firstDevice?.deviceSteps ?? []),
      ...(firstDevice?.repairs[0]?.steps ?? []),
      ...(firstDevice?.closureSteps ?? []),
      ...summarySteps,
    ];

    const branchRows: {
      key: string;
      label: string;
      isNested?: boolean;
      steps: { step: FlowStep; index: number }[];
    }[] = [];

    if (firstDevice) {
      firstDevice.repairs.slice(1).forEach((rep) => {
        branchRows.push({
          key: `branch-${firstDevice.key}-${rep.key}`,
          label: rep.label,
          steps: rep.steps,
        });
      });
    }

    deviceGroups.slice(1).forEach((dev) => {
      branchRows.push({
        key: `branch-${dev.key}`,
        label: dev.label,
        steps: [
          ...dev.deviceSteps,
          ...(dev.repairs[0]?.steps ?? []),
          ...dev.closureSteps,
        ],
      });
      dev.repairs.slice(1).forEach((rep) => {
        branchRows.push({
          key: `branch-${dev.key}-${rep.key}`,
          label: `${dev.label} · ${rep.label}`,
          isNested: true,
          steps: rep.steps,
        });
      });
    });

    return {
      mainSteps,
      branchRows,
    };
  }, [devices, steps]);

  const treeRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const syncCurrentStepVisibility = () => {
      const tree = treeRef.current;
      const current = tree?.querySelector<HTMLElement>('.guided-story-card.current');
      if (!tree || !current) return;
      const track = current.closest<HTMLElement>('.guided-story-track');
      if (track) {
        const trackRect = track.getBoundingClientRect();
        const curRect = current.getBoundingClientRect();
        const offsetLeft = curRect.left - trackRect.left + track.scrollLeft;
        const maxLeft = Math.max(0, track.scrollWidth - track.clientWidth);
        const centeredLeft = Math.min(
          maxLeft,
          Math.max(0, offsetLeft - (track.clientWidth - current.offsetWidth) / 2)
        );
        track.scrollTo({ left: centeredLeft, behavior: 'auto' });
      }
      const treeRect = tree.getBoundingClientRect();
      const curRect = current.getBoundingClientRect();
      if (curRect.top < treeRect.top || curRect.bottom > treeRect.bottom) {
        current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    const frame = window.requestAnimationFrame(syncCurrentStepVisibility);
    window.addEventListener('resize', syncCurrentStepVisibility);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', syncCurrentStepVisibility);
    };
  }, [activeStepKey, currentIndex, steps.length]);

  const renderStepButton = (step: FlowStep, index: number) => {
    const filled = stepFilledStates[index];
    const isCurrent = index === currentIndex;
    return (
      <button
        key={step.key}
        type="button"
        className={`guided-story-card ${filled ? 'filled' : 'unfilled'}${isCurrent ? ' current' : ''}`}
        aria-current={isCurrent ? 'step' : undefined}
        aria-label={`Paso ${index + 1}: ${step.title} (${filled ? 'Completado' : 'Pendiente'})`}
        title={`${index + 1}. ${step.title}`}
        onClick={() => {
          setActiveStepKey(step.key);
          setError('');
        }}
      >
        <span className="guided-story-bar" aria-hidden="true" />
        <span className="guided-story-num">{index + 1}</span>
      </button>
    );
  };

  const updateDevice = (key: string, patch: Partial<DeviceDraft>) =>
    setDevices((items) =>
      items.map((item) =>
        item.uiKey === key
          ? {
            ...item,
            ...patch,
            ...(['deviceType', 'brand', 'model', 'imei'].some((field) => field in patch)
              ? { selectedHistoryDeviceId: null }
              : {}),
          }
          : item
      )
    );

  const updateRepair = (deviceKey: string, repairKey: string, patch: Partial<RepairDraft>) =>
    setDevices((items) =>
      items.map((device) =>
        device.uiKey === deviceKey
          ? {
            ...device,
            repairs: device.repairs.map((repair) =>
              repair.uiKey === repairKey ? { ...repair, ...patch } : repair
            ),
          }
          : device
      )
    );

  const updatePart = (
    deviceKey: string,
    repairKey: string,
    partKey: string,
    patch: Partial<PartDraft>
  ) =>
    setDevices((items) =>
      items.map((device) =>
        device.uiKey === deviceKey
          ? {
            ...device,
            repairs: device.repairs.map((repair) =>
              repair.uiKey === repairKey
                ? {
                  ...repair,
                  parts: repair.parts.map((part) =>
                    part.uiKey === partKey ? { ...part, ...patch } : part
                  ),
                }
                : repair
            ),
          }
          : device
      )
    );

  const appendDevice = () => {
    const device = newDevice(defaultCurrency, methodDefault);
    setDevices((items) => [...items, device]);
    setActiveStepKey(`device:${device.uiKey}:deviceType`);
  };

  const appendRepair = (deviceKey: string) => {
    const repair = newRepair();
    setDevices((items) =>
      items.map((device) =>
        device.uiKey === deviceKey
          ? { ...device, repairs: [...device.repairs, repair] }
          : device
      )
    );
    setActiveStepKey(`repair:${repair.uiKey}:problem`);
  };

  const chooseCustomer = (key: Key | null, searchedName = customerSearch) => {
    setCustomerPickerOpen(false);
    if (String(key) === newCustomerKey) {
      const name = (searchedName || customerSearch).trim();
      const suggestedCustomer = voiceDraft?.customer || assistantDraft;
      const suggestedFullName = [suggestedCustomer?.firstName, suggestedCustomer?.lastName]
        .filter(Boolean)
        .join(' ');
      const isSuggestedCustomer = Boolean(
        suggestedCustomer &&
          ((suggestedCustomer.phone && name === suggestedCustomer.phone) ||
            (suggestedFullName && normalizeSearch(name) === normalizeSearch(suggestedFullName)))
      );
      setCustomerId('');
      setCustomer({
        firstName: isSuggestedCustomer ? suggestedCustomer?.firstName || '' : name,
        lastName: isSuggestedCustomer ? suggestedCustomer?.lastName || '' : '',
        phone: isSuggestedCustomer ? suggestedCustomer?.phone || '' : '',
        phoneAdditional: isSuggestedCustomer ? suggestedCustomer?.phoneAdditional || '' : '',
        notes: '',
      });
      setCustomerSearch('');
      customerSearchInput.current?.blur();
      setActiveStepKey(isSuggestedCustomer && !suggestedCustomer?.firstName ? 'customer' : 'customer:lastName');
      return;
    }
    const found = customers.find((item) => String(item.id) === String(key));
    if (!found) return;
    setCustomerId(found.id);
    setCustomer({
      firstName: found.firstName,
      lastName: found.lastName,
      phone: found.phone || '',
      phoneAdditional: found.phoneAdditional || '',
      notes: receptionNotes,
    });
    setCustomerSearch(`${found.firstName} ${found.lastName}`.trim());
    setActiveStepKey(`device:${devices[0].uiKey}:deviceType`);
  };

  const changeCustomerSearch = (value: string) => {
    setCustomerSearch(value);
    if (
      selectedCustomer &&
      normalizeSearch(value) !==
      normalizeSearch(`${selectedCustomer.firstName} ${selectedCustomer.lastName}`)
    ) {
      setCustomerId('');
    }
  };

  const selectPreviousDevice = (deviceKey: string, deviceId: string) => {
    const previous = previousCustomerOrders.find(
      (order) => String(order.deviceId) === deviceId
    );
    if (!previous) {
      updateDevice(deviceKey, { selectedHistoryDeviceId: null });
      return;
    }
    setDevices((items) =>
      items.map((device) =>
        device.uiKey === deviceKey
          ? {
            ...device,
            selectedHistoryDeviceId: previous.deviceId,
            deviceType: previous.deviceType || 'movil',
            brand: previous.brand,
            model: previous.model,
            imei: previous.imei || '',
            accessoriesLeft: previous.accessoriesLeft || '',
            physicalCondition: previous.physicalCondition || '',
          }
          : device
      )
    );
  };

  const orderTotal = (device: DeviceDraft) =>
    device.repairs.reduce((sum, repair) => sum + cents(repair.total), 0);

  const totalsByCurrency = devices.reduce<Record<Currency, number>>(
    (totals, device) => ({
      ...totals,
      [device.currency]: totals[device.currency] + orderTotal(device),
    }),
    { MXN: 0, USD: 0 }
  );

  const oldPrices = (device: DeviceDraft, part: PartDraft) => {
    const key = normalizeSearch(part.name);
    const quotes = partQuotes
      .filter(
        (item) =>
          normalizeSearch(item.brand) === normalizeSearch(device.brand) &&
          normalizeSearch(item.model) === normalizeSearch(device.model) &&
          normalizeSearch(item.partName) === key &&
          item.currency === device.currency &&
          suppliers.some(
            (supplier) =>
              supplier.id === item.supplierId && supplier.active && supplier.suppliesParts
          )
      )
      .map((item) => ({
        id: `quote:${item.id}`,
        quoteId: item.id,
        responseId: null as number | null,
        supplierId: item.supplierId,
        name: item.supplierName,
        price: item.costCents,
        date: item.quotedAt,
        quality: item.quality,
      }));

    const responses = priceRequests
      .filter(
        (request) =>
          !request.quoteId &&
          normalizeSearch(request.brand) === normalizeSearch(device.brand) &&
          normalizeSearch(request.model) === normalizeSearch(device.model) &&
          normalizeSearch(request.partName) === key
      )
      .flatMap((request) =>
        supplierResponses
          .filter(
            (response) =>
              response.priceRequestId === request.id &&
              response.priceCents !== null &&
              response.currency === device.currency &&
              suppliers.some(
                (supplier) =>
                  supplier.id === response.supplierId &&
                  supplier.active &&
                  supplier.suppliesParts
              )
          )
          .map((response) => ({
            id: `response:${response.id}`,
            quoteId: null as number | null,
            responseId: response.id,
            supplierId: response.supplierId,
            name: response.supplierName,
            price: response.priceCents!,
            date: response.receivedAt,
            quality: response.quality,
          }))
      );

    return [...quotes, ...responses].sort((a, b) => b.date.localeCompare(a.date));
  };

  function advance() {
    setError('');
    if (currentStep.kind === 'customer') {
      if (customerId) {
        setActiveStepKey(`device:${devices[0].uiKey}:deviceType`);
        return;
      }
      const rawSearch = (customerSearchInput.current?.value || customerSearch).trim();
      if (rawSearch && !customer.firstName.trim()) {
        setCustomer((curr) => ({
          ...curr,
          firstName: rawSearch,
          lastName: '',
          phone: '',
          phoneAdditional: '',
        }));
        setCustomerSearch('');
        setActiveStepKey('customer:lastName');
        return;
      }
      if (customer.firstName.trim()) {
        setActiveStepKey('customer:lastName');
        return;
      }
      setError('Escribe el nombre del cliente o selecciona un perfil existente.');
      return;
    }

    if (
      currentStep.kind === 'deposit' &&
      cents(currentDevice?.deposit || '') > orderTotal(currentDevice!)
    ) {
      setError('El anticipo no puede superar el total acordado del equipo.');
      return;
    }

    if (currentStep.kind === 'addMore' && currentRepair?.nextAction === 'repair') {
      appendRepair(currentDevice!.uiKey);
      return;
    }
    if (currentStep.kind === 'moreDevice' && currentDevice?.moreDevice) {
      appendDevice();
      return;
    }
    setActiveStepKey(steps[currentIndex + 1]?.key || 'summary');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!explicitSubmit.current) {
      advance();
      return;
    }
    const output = explicitSubmit.current;
    explicitSubmit.current = null;

    if (!selectedCustomer && (!customer.firstName.trim() || !customer.lastName.trim())) {
      setError('Completa nombre y apellido del cliente.');
      setActiveStepKey(!customer.firstName.trim() ? 'customer' : 'customer:lastName');
      return;
    }

    const invalidDevice = devices.find(
      (device) =>
        !device.brand.trim() ||
        !device.model.trim() ||
        device.repairs.some(
          (repair) => !repair.repairType.trim() || repair.total === '' || cents(repair.total) <= 0
        )
    );
    if (invalidDevice) {
      setError(
        'Revisa los datos requeridos del equipo, sus reparaciones y solicitudes de refacciones.'
      );
      setActiveStepKey(`device:${invalidDevice.uiKey}:brand`);
      return;
    }

    if (devices.some((device) => cents(device.deposit) > orderTotal(device))) {
      setError('Uno de los anticipos supera el total de su orden.');
      return;
    }

    setBusy(true);
    const payload: ReceptionPayload = {
      action: 'createReception',
      requestKey,
      notes: '',
      ...(customerId
        ? { customerId: Number(customerId) }
        : {
          customer: {
            firstName: customer.firstName,
            lastName: customer.lastName,
            phone: customer.phone,
            phoneAdditional: customer.phoneAdditional,
            notes: customer.notes,
          },
        }),
      devices: devices.map((device) => ({
        deviceType: device.deviceType,
        brand: device.brand,
        model: device.model,
        currency: device.currency,
        notes: device.notes,
        imei: device.imei,
        accessoriesLeft: device.accessoriesLeft,
        physicalCondition: device.physicalCondition,
        promisedDate: device.promisedDate,
        technician: device.technician,
        deposit: cents(device.deposit),
        warrantyDays: Number(device.warrantyDays) || 0,
        method: device.method,
        deviceId: device.selectedHistoryDeviceId || null,
        repairs: device.repairs.map((repair) => ({
          repairType: repair.repairType,
          problem: repair.problem,
          diagnosis: repair.diagnosis,
          solution: repair.solution,
          notes: repair.notes,
          customerTotalCents: cents(repair.total),
          partRequests: repair.parts.map((part) => {
            const supplier = suppliers.find((item) => item.id === Number(part.supplierId));
            return {
              name: part.name,
              internalCostCents: part.cost === '' ? null : cents(part.cost),
              supplierId: supplier?.id ?? null,
              supplierName: supplier?.name ?? '',
              requestQuote: Boolean(part.requestQuote),
              quoteSupplierIds: part.requestQuote ? part.quoteSupplierIds : [],
              sourceResponseId: part.sourceResponseId,
              sourceQuoteId: part.sourceQuoteId,
            };
          }),
        })),
      })),
    };

    try {
      const result = await mutate(payload as unknown as Record<string, unknown>);
      void draft.discard().catch(() => undefined);
      setCreatedReception(result);
      setPhotoDeviceIndex(0);
      if (output === 'save') {
        setPrintStatus('Datos guardados. No se enviaron impresiones.');
        return;
      }
      setPrintStatus('Enviando impresiones…');
      const ids = result.orderIds;
      const items = ids.map((id) => ({
        id, folio: folio(id), tickets: output === 'tickets', responsiva: output === 'responsiva',
      }));
      void fetch('/api/recepcion-impresion', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }), signal: AbortSignal.timeout(120000),
      }).then(async (response) => {
        const outcome = await response.json();
        if (!response.ok) throw new Error(outcome.error || 'No se confirmó el envío.');
        setPrintStatus(outcome.trabajos.map((job: { folio: string; estado: string }) => job.folio + ': ' + job.estado).join(' · '));
      }).catch((cause) => setPrintStatus(cause instanceof Error ? cause.message : 'No se confirmó el envío; revisa las colas.'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo registrar la recepción.');
    } finally {
      setBusy(false);
    }
  }

  if (createdReception) {
    return (
      <ReceptionPhotoStep
        createdReception={createdReception}
        photoDeviceIndex={photoDeviceIndex}
        devices={devices}
        printStatus={printStatus}
        onAdvance={() => {
          if (photoDeviceIndex + 1 < createdReception.orderIds.length) {
            setPhotoDeviceIndex((index) => index + 1);
          } else {
            saved(createdReception);
          }
        }}
      />
    );
  }

  const input = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: {
      type?: string;
      placeholder?: string;
      required?: boolean;
      min?: string;
      max?: string;
      step?: string;
      list?: string;
    } = {}
  ) => (
    <label className="field guided-field">
      <span>
        {label}
        {options.required ? ' *' : ''}
      </span>
      <input
        autoFocus
        data-wizard-field
        value={value}
        onChange={(event) => onChange(event.target.value)}
        type={options.type || 'text'}
        placeholder={options.placeholder}
        required={options.required}
        min={options.min}
        max={options.max}
        step={options.step}
        list={options.list}
      />
    </label>
  );

  const renderStep = (): ReactNode => {
    if (currentStep.kind === 'customer') {
      return (
        <ReceptionCustomerStep
          customerId={customerId}
          selectedCustomer={selectedCustomer}
          customer={customer}
          customerSearch={customerSearch}
          customerMatches={customerMatches}
          exactCustomerMatch={exactCustomerMatch}
          customerSearchInput={customerSearchInput}
          onChangeCustomerSearch={changeCustomerSearch}
          onChooseCustomer={chooseCustomer}
          onResetCustomer={() => {
            setCustomerPickerOpen(false);
            setCustomerId('');
            setCustomer({
              firstName: '',
              lastName: '',
              phone: '',
              phoneAdditional: '',
              notes: '',
            });
            setCustomerSearch('');
          }}
          onOpenChange={setCustomerPickerOpen}
        />
      );
    }

    if (currentStep.kind === 'customerField') {
      const field = currentStep.field as keyof typeof customer;
      if (field === 'phone' || field === 'phoneAdditional') {
        return <ReceptionPhone key={field} label={currentStep.title} value={customer[field]} change={(value) => setCustomer((current) => ({ ...current, [field]: value }))} />;
      }
      return input(
        currentStep.title,
        customer[field],
        (value) => setCustomer((current) => ({ ...current, [field]: value })),
        {
          required: field !== 'notes',
          placeholder: currentStep.hint,
        }
      );
    }

    if (currentStep.kind === 'historyDevice' && currentDevice) {
      return (
        <label className="field guided-field">
          <span>Equipo anterior del cliente (opcional)</span>
          <select
            autoFocus
            data-wizard-field
            value={currentDevice.selectedHistoryDeviceId || ''}
            onChange={(event) => selectPreviousDevice(currentDevice.uiKey, event.target.value)}
          >
            <option value="">Es un equipo nuevo</option>
            {previousCustomerOrders.map((order) => (
              <option key={String(order.deviceId)} value={String(order.deviceId)}>
                {order.brand} {order.model} · folio {folio(order.id)} · {date(order.createdAt)}
              </option>
            ))}
          </select>
        </label>
      );
    }

    if (currentStep.kind === 'deviceField' && currentDevice) {
      const field = currentStep.field as keyof DeviceDraft;
      const value = String(currentDevice[field] ?? '');
      const set = (next: string) =>
        updateDevice(currentDevice.uiKey, { [field]: next } as Partial<DeviceDraft>);

      if (field === 'deviceType') {
        return (
          <label className="field guided-field">
            <span>{currentStep.title}</span>
            <select
              autoFocus
              data-wizard-field
              value={value}
              onChange={(event) => set(event.target.value)}
            >
              <option value="movil">Teléfono móvil</option>
              <option value="tablet">Tablet</option>
              <option value="laptop">Laptop</option>
              <option value="otro">Otro dispositivo</option>
            </select>
          </label>
        );
      }

      if (field === 'currency') {
        return (
          <label className="field guided-field">
            <span>{currentStep.title}</span>
            <select
              autoFocus
              data-wizard-field
              value={value}
              onChange={(event) => set(event.target.value)}
            >
              <option value="MXN">MXN — Peso mexicano</option>
              <option value="USD">USD — Dólar estadounidense</option>
            </select>
          </label>
        );
      }

      if (field === 'brand') {
        const trimmedBrand = currentDevice.brand.trim();
        const brandExists = activeBrands.some(
          (item) => normalizeSearch(item.name) === normalizeSearch(trimmedBrand)
        );
        const isBrandMenuOpen = catalogDropdownOpen === 'brand';
        return (
          <div className="guided-catalog-field">
            <div className="guided-combobox-wrap">
              <label className="field guided-field">
                <span>{currentStep.title}</span>
                <div className="guided-combobox-input-row">
                  <input
                    autoFocus
                    data-wizard-field
                    required
                    value={value}
                    placeholder={currentStep.hint}
                    onChange={(event) => set(event.target.value)}
                  />
                  {activeBrands.length > 0 && (
                    <button
                      type="button"
                      className="guided-combobox-trigger"
                      aria-label="Mostrar marcas del catálogo"
                      aria-expanded={isBrandMenuOpen}
                      onClick={() =>
                        setCatalogDropdownOpen((open) => (open === 'brand' ? null : 'brand'))
                      }
                    >
                      <ChevronDown size={16} />
                    </button>
                  )}
                </div>
              </label>
              {isBrandMenuOpen && activeBrands.length > 0 && (
                <ul className="guided-combobox-menu" role="listbox" aria-label="Marcas activas">
                  {activeBrands.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={normalizeSearch(item.name) === normalizeSearch(currentDevice.brand)}
                        className={`guided-combobox-option${normalizeSearch(item.name) === normalizeSearch(currentDevice.brand) ? ' active' : ''}`}
                        onClick={() => {
                          set(item.name);
                          setCatalogDropdownOpen(null);
                        }}
                      >
                        {item.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {activeBrands.length > 0 && (
              <div className="guided-catalog-options" role="group" aria-label="Marcas activas">
                <small>Marcas en catálogo:</small>
                <div className="guided-catalog-chips">
                  {activeBrands.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`guided-catalog-chip${normalizeSearch(item.name) === normalizeSearch(currentDevice.brand) ? ' active' : ''}`}
                      onClick={() => set(item.name)}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {trimmedBrand && !brandExists && (
              <div className="guided-catalog-register">
                <Button
                  type="button"
                  variant="secondary"
                  onPress={async () => {
                    try {
                      const res = await mutate({
                        action: 'createBrand',
                        name: trimmedBrand,
                        active: true,
                        sort: allBrands.length + 1,
                      });
                      const newId = (res as { id?: number })?.id || Date.now();
                      setCreatedBrands((prev) => [
                        ...prev,
                        { id: newId, name: trimmedBrand, active: 1, sort: allBrands.length + 1 },
                      ]);
                    } catch (e) {
                      setError(e instanceof Error ? e.message : 'No se pudo registrar la marca.');
                    }
                  }}
                >
                  <Plus size={16} />
                  Registrar marca «{trimmedBrand}» en el catálogo
                </Button>
              </div>
            )}
          </div>
        );
      }

      if (field === 'model') {
        const trimmedBrand = currentDevice.brand.trim();
        const selectedBrand = allBrands.find(
          (item) => normalizeSearch(item.name) === normalizeSearch(trimmedBrand)
        );
        const filteredModels = activeModels.filter(
          (item) =>
            (selectedBrand && item.brandId === selectedBrand.id) ||
            normalizeSearch(item.brandName) === normalizeSearch(trimmedBrand)
        );
        const trimmedModel = currentDevice.model.trim();
        const modelExists = filteredModels.some(
          (item) => normalizeSearch(item.name) === normalizeSearch(trimmedModel)
        );

        const isModelMenuOpen = catalogDropdownOpen === 'model';
        return (
          <div className="guided-catalog-field">
            <div className="guided-combobox-wrap">
              <label className="field guided-field">
                <span>{currentStep.title}</span>
                <div className="guided-combobox-input-row">
                  <input
                    autoFocus
                    data-wizard-field
                    required
                    value={value}
                    placeholder={currentStep.hint}
                    onChange={(event) => set(event.target.value)}
                  />
                  {filteredModels.length > 0 && (
                    <button
                      type="button"
                      className="guided-combobox-trigger"
                      aria-label={`Mostrar modelos de ${currentDevice.brand || 'la marca'}`}
                      aria-expanded={isModelMenuOpen}
                      onClick={() =>
                        setCatalogDropdownOpen((open) => (open === 'model' ? null : 'model'))
                      }
                    >
                      <ChevronDown size={16} />
                    </button>
                  )}
                </div>
              </label>
              {isModelMenuOpen && filteredModels.length > 0 && (
                <ul
                  className="guided-combobox-menu"
                  role="listbox"
                  aria-label={`Modelos de ${currentDevice.brand || 'la marca'}`}
                >
                  {filteredModels.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={normalizeSearch(item.name) === normalizeSearch(currentDevice.model)}
                        className={`guided-combobox-option${normalizeSearch(item.name) === normalizeSearch(currentDevice.model) ? ' active' : ''}`}
                        onClick={() => {
                          set(item.name);
                          setCatalogDropdownOpen(null);
                        }}
                      >
                        {item.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {filteredModels.length > 0 ? (
              <div
                className="guided-catalog-options"
                role="group"
                aria-label={`Modelos de ${currentDevice.brand}`}
              >
                <small>Modelos de {currentDevice.brand || 'la marca'}:</small>
                <div className="guided-catalog-chips">
                  {filteredModels.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`guided-catalog-chip${normalizeSearch(item.name) === normalizeSearch(currentDevice.model) ? ' active' : ''}`}
                      onClick={() => set(item.name)}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              trimmedBrand && (
                <p className="help">
                  No hay modelos registrados para {trimmedBrand}. Puedes escribir el modelo y
                  registrarlo a continuación.
                </p>
              )
            )}
            {trimmedModel && !modelExists && (
              <div className="guided-catalog-register">
                <Button
                  type="button"
                  variant="secondary"
                  onPress={async () => {
                    try {
                      let brandId = selectedBrand?.id;
                      if (!brandId && trimmedBrand) {
                        const brandRes = await mutate({
                          action: 'createBrand',
                          name: trimmedBrand,
                          active: true,
                          sort: allBrands.length + 1,
                        });
                        brandId = (brandRes as { id?: number })?.id || Date.now();
                        setCreatedBrands((prev) => [
                          ...prev,
                          {
                            id: brandId!,
                            name: trimmedBrand,
                            active: 1,
                            sort: allBrands.length + 1,
                          },
                        ]);
                      }
                      if (brandId) {
                        const modelRes = await mutate({
                          action: 'createDeviceModel',
                          brandId,
                          name: trimmedModel,
                          active: true,
                          sort: allDeviceModels.length + 1,
                        });
                        const newModelId = (modelRes as { id?: number })?.id || Date.now();
                        setCreatedModels((prev) => [
                          ...prev,
                          {
                            id: newModelId,
                            brandId: brandId!,
                            brandName: trimmedBrand,
                            name: trimmedModel,
                            active: 1,
                            sort: allDeviceModels.length + 1,
                          },
                        ]);
                      }
                    } catch (e) {
                      setError(e instanceof Error ? e.message : 'No se pudo registrar el modelo.');
                    }
                  }}
                >
                  <Plus size={16} />
                  Registrar modelo «{trimmedModel}» en {trimmedBrand || 'el catálogo'}
                </Button>
              </div>
            )}
          </div>
        );
      }

      if (field === 'accessoriesLeft') {
        return (
          <div className="guided-accessories-step">
            <div className="notice guided-accessories-notice">
              <span>
                <strong>Recordatorio:</strong> Devuelve al cliente sus pertenencias, fundas, chips y
                memorias. Si se queda algo en el taller para pruebas o revisión (por ejemplo un
                cargador o cable), anótalo aquí:
              </span>
            </div>
            <label className="field guided-field">
              <span>{currentStep.title}</span>
              <textarea
                autoFocus
                data-wizard-field
                rows={4}
                maxLength={5000}
                value={value}
                onChange={(event) => set(event.target.value)}
                placeholder="Por ejemplo: cargador original, cable USB-C (opcional)"
              />
            </label>
          </div>
        );
      }

      if (field === 'physicalCondition') {
        return (
          <label className="field guided-field">
            <span>{currentStep.title}</span>
            <textarea
              autoFocus
              data-wizard-field
              rows={4}
              maxLength={5000}
              value={value}
              onChange={(event) => set(event.target.value)}
              placeholder={currentStep.hint}
            />
          </label>
        );
      }

      if (field === 'promisedDate') return input(currentStep.title, value, set, { type: 'date' });
      if (field === 'warrantyDays') {
        return input(currentStep.title, value, set, { type: 'number', min: '0', max: '3650' });
      }
      return input(currentStep.title, value, set, { placeholder: currentStep.hint });
    }

    if (currentStep.kind === 'repairField' && currentDevice && currentRepair) {
      const field = currentStep.field as keyof RepairDraft;
      const value = String(currentRepair[field] ?? '');

      if (field === 'total') {
        return input(
          currentStep.title,
          value,
          (next) => updateRepair(currentDevice.uiKey, currentRepair.uiKey, { total: next }),
          { type: 'number', min: '0', step: '0.01', required: true, placeholder: '0.00' }
        );
      }

      if (['problem', 'diagnosis', 'solution', 'notes'].includes(field)) {
        return (
          <label className="field guided-field">
            <span>{currentStep.title}</span>
            <textarea
              autoFocus
              data-wizard-field
              rows={4}
              value={value}
              onChange={(event) =>
                updateRepair(currentDevice.uiKey, currentRepair.uiKey, {
                  [field]: event.target.value,
                } as Partial<RepairDraft>)
              }
              placeholder={currentStep.hint}
            />
          </label>
        );
      }

      return input(
        currentStep.title,
        value,
        (next) =>
          updateRepair(currentDevice.uiKey, currentRepair.uiKey, {
            [field]: next,
          } as Partial<RepairDraft>),
        { required: true, placeholder: currentStep.hint }
      );
    }

    if (currentStep.kind === 'needsPart' && currentRepair && currentDevice) {
      return (
        <div className="guided-choice">
          <Button
            type="button"
            variant={currentRepair.needsPart === true ? 'primary' : 'secondary'}
            onPress={() =>
              updateRepair(currentDevice.uiKey, currentRepair.uiKey, { needsPart: true })
            }
          >
            <Plus size={17} />
            Sí, agregar refacción
          </Button>
          <Button
            type="button"
            variant={currentRepair.needsPart === false ? 'primary' : 'secondary'}
            onPress={() =>
              updateRepair(currentDevice.uiKey, currentRepair.uiKey, {
                needsPart: false,
                parts: [],
              })
            }
          >
            No, continuar sin refacciones
          </Button>
        </div>
      );
    }

    if (currentStep.kind === 'partField' && currentDevice && currentRepair && currentPart) {
      const field = currentStep.field as keyof PartDraft;
      const value = String(currentPart[field] ?? '');

      if (field === 'name') {
        return input(
          currentStep.title,
          value,
          (next) =>
            updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
              name: next,
              sourceQuoteId: null,
              sourceResponseId: null,
            }),
          { required: true, placeholder: currentStep.hint }
        );
      }

      if (field === 'cost') {
        return (
          <>
            {input(
              currentStep.title,
              value,
              (next) =>
                updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                  cost: next,
                  sourceQuoteId: null,
                  sourceResponseId: null,
                }),
              { type: 'number', min: '0', step: '0.01', placeholder: 'Opcional' }
            )}
            {currentPart.name.trim() && (
              <label className="field guided-field">
                <span>
                  Precios anteriores de {currentDevice.brand} {currentDevice.model} ·{' '}
                  {currentPart.name}
                </span>
                {(() => {
                  const prices = oldPrices(currentDevice, currentPart);
                  return prices.length ? (
                    <>
                      <select
                        value={
                          currentPart.sourceResponseId
                            ? `response:${currentPart.sourceResponseId}`
                            : currentPart.sourceQuoteId
                              ? `quote:${currentPart.sourceQuoteId}`
                              : ''
                        }
                        onChange={(event) => {
                          const selected = prices.find((item) => item.id === event.target.value);
                          updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                            sourceResponseId: selected?.responseId ?? null,
                            sourceQuoteId: selected?.quoteId ?? null,
                            cost: selected ? String(selected.price / 100) : '',
                            supplierId: selected ? String(selected.supplierId) : '',
                          });
                        }}
                      >
                        <option value="">Elegir una cotización anterior (opcional)</option>
                        {prices.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} · {money(item.price, currentDevice.currency)} ·{' '}
                            {date(item.date)}
                            {item.quality ? ` · ${item.quality}` : ''}
                          </option>
                        ))}
                      </select>
                      <small>Solo se usa como costo interno; puedes corregirlo después.</small>
                    </>
                  ) : (
                    <small>No hay precios anteriores para esta pieza, marca y modelo.</small>
                  );
                })()}
              </label>
            )}
          </>
        );
      }

      if (field === 'supplierId') {
        return (
          <label className="field guided-field">
            <span>{currentStep.title}</span>
            <select
              autoFocus
              data-wizard-field
              value={value}
              onChange={(event) =>
                updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                  supplierId: event.target.value,
                })
              }
            >
              <option value="">Sin proveedor seleccionado</option>
              {activeSuppliers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        );
      }
    }

    if (currentStep.kind === 'requestQuote' && currentPart && currentDevice && currentRepair) {
      return (
        <div className="guided-choice">
          <Button
            type="button"
            variant={currentPart.requestQuote ? 'primary' : 'secondary'}
            onPress={() =>
              updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                requestQuote: true,
              })
            }
          >
            Sí, preparar solicitud
          </Button>
          <Button
            type="button"
            variant={!currentPart.requestQuote ? 'primary' : 'secondary'}
            onPress={() =>
              updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                requestQuote: false,
                quoteSupplierIds: [],
              })
            }
          >
            No por ahora
          </Button>
        </div>
      );
    }

    if (currentStep.kind === 'quoteSuppliers' && currentPart && currentDevice && currentRepair) {
      return (
        <div className="check-list guided-suppliers">
          {activeSuppliers.map((item) => (
            <label key={item.id}>
              <input
                type="checkbox"
                checked={currentPart.quoteSupplierIds.includes(item.id)}
                onChange={(event) =>
                  updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                    quoteSupplierIds: event.target.checked
                      ? [...currentPart.quoteSupplierIds, item.id]
                      : currentPart.quoteSupplierIds.filter((id) => id !== item.id),
                  })
                }
              />
              {item.name}
            </label>
          ))}
          {!activeSuppliers.length && (
            <p className="help">No hay proveedores activos clasificados para refacciones.</p>
          )}
        </div>
      );
    }

    if (currentStep.kind === 'morePart' && currentPart && currentDevice && currentRepair) {
      return (
        <div className="guided-choice">
          <Button
            type="button"
            isDisabled={currentRepair.parts.length >= 20}
            variant={currentPart.morePart === true ? 'primary' : 'secondary'}
            onPress={() =>
              updatePart(currentDevice.uiKey, currentRepair.uiKey, currentPart.uiKey, {
                morePart: true,
              })
            }
          >
            <Plus size={17} />
            Sí, agregar otra
          </Button>
          <Button
            type="button"
            variant={currentPart.morePart === false ? 'primary' : 'secondary'}
            onPress={() =>
              setDevices((items) =>
                items.map((device) =>
                  device.uiKey === currentDevice.uiKey
                    ? {
                      ...device,
                      repairs: device.repairs.map((repair) =>
                        repair.uiKey === currentRepair.uiKey
                          ? {
                            ...repair,
                            parts: repair.parts
                              .slice(0, partIndex + 1)
                              .map((part) =>
                                part.uiKey === currentPart.uiKey
                                  ? { ...part, morePart: false }
                                  : part
                              ),
                          }
                          : repair
                      ),
                    }
                    : device
                )
              )
            }
          >
            No, seguir
          </Button>
          {currentRepair.parts.length >= 20 && <small>Máximo 20 refacciones por reparación.</small>}
        </div>
      );
    }

    if (currentStep.kind === 'moreRepair' && currentRepair && currentDevice) {
      return (
        <div className="guided-choice">
          <Button
            type="button"
            isDisabled={currentDevice.repairs.length >= 20}
            variant={currentRepair.moreRepair === true ? 'primary' : 'secondary'}
            onPress={() =>
              updateRepair(currentDevice.uiKey, currentRepair.uiKey, { moreRepair: true })
            }
          >
            <Plus size={17} />
            Sí, agregar reparación
          </Button>
          <Button
            type="button"
            variant={currentRepair.moreRepair === false ? 'primary' : 'secondary'}
            onPress={() =>
              setDevices((items) =>
                items.map((device) =>
                  device.uiKey === currentDevice.uiKey
                    ? {
                      ...device,
                      repairs: device.repairs
                        .slice(0, repairIndex + 1)
                        .map((repair) =>
                          repair.uiKey === currentRepair.uiKey
                            ? { ...repair, moreRepair: false }
                            : repair
                        ),
                    }
                    : device
                )
              )
            }
          >
            No, terminar este equipo
          </Button>
          {currentDevice.repairs.length >= 20 && (
            <small>Máximo 20 reparaciones por dispositivo.</small>
          )}
        </div>
      );
    }

    if (currentStep.kind === 'moreDevice' && currentDevice) {
      return (
        <div className="guided-choice">
          <Button
            type="button"
            isDisabled={devices.length >= 8}
            variant={currentDevice.moreDevice === true ? 'primary' : 'secondary'}
            onPress={() => updateDevice(currentDevice.uiKey, { moreDevice: true })}
          >
            <Plus size={17} />
            Agregar otro dispositivo
          </Button>
          <Button
            type="button"
            variant={currentDevice.moreDevice === false ? 'primary' : 'secondary'}
            onPress={() => updateDevice(currentDevice.uiKey, { moreDevice: false })}
          >
            Continuar a precios y anticipos
          </Button>
          {devices.length >= 8 && <small>Máximo 8 dispositivos por recepción.</small>}
        </div>
      );
    }

    if (currentStep.kind === 'addMore' && currentRepair && currentDevice) {
      return (
        <div className="guided-choice">
          <Button
            type="button"
            isDisabled={currentDevice.repairs.length >= 20}
            variant={currentRepair.nextAction === 'repair' ? 'primary' : 'secondary'}
            onPress={() =>
              updateRepair(currentDevice.uiKey, currentRepair.uiKey, { nextAction: 'repair' })
            }
          >
            <Plus size={17} />
            Agregar otra reparación a este equipo
          </Button>
          <Button
            type="button"
            variant={currentRepair.nextAction === 'finish' ? 'primary' : 'secondary'}
            onPress={() =>
              setDevices((items) =>
                items.map((device) =>
                  device.uiKey === currentDevice.uiKey
                    ? {
                      ...device,
                      repairs: device.repairs
                        .slice(0, repairIndex + 1)
                        .map((repair) =>
                          repair.uiKey === currentRepair.uiKey
                            ? { ...repair, nextAction: 'finish' }
                            : repair
                        ),
                    }
                    : device
                )
              )
            }
          >
            Terminar este equipo
          </Button>
          {currentDevice.repairs.length >= 20 && (
            <small>Máximo 20 reparaciones por dispositivo.</small>
          )}
        </div>
      );
    }

    const missingRequiredSteps: { key: string; label: string }[] = [];
    if (!selectedCustomer && !customer.firstName.trim()) {
      missingRequiredSteps.push({
        key: 'customer',
        label: 'Nombre del cliente',
      });
    }
    if (!selectedCustomer && !customer.lastName.trim()) {
      missingRequiredSteps.push({
        key: 'customer:lastName',
        label: 'Apellido del cliente',
      });
    }
    devices.forEach((device, deviceIdx) => {
      const devLabel = getDeviceBranchLabel(deviceIdx);
      if (!device.brand.trim()) {
        missingRequiredSteps.push({
          key: `device:${device.uiKey}:brand`,
          label: `${devLabel}: Marca`,
        });
      }
      if (!device.model.trim()) {
        missingRequiredSteps.push({
          key: `device:${device.uiKey}:model`,
          label: `${devLabel}: Modelo`,
        });
      }
      device.repairs.forEach((repair, repairIdx) => {
        const repLabel = getRepairBranchLabel(repairIdx);
        if (!repair.repairType.trim()) {
          missingRequiredSteps.push({
            key: `repair:${repair.uiKey}:repairType`,
            label: `${devLabel}, ${repLabel}: Proceso`,
          });
        }
        if (repair.total === '' || cents(repair.total) <= 0) {
          missingRequiredSteps.push({
            key: `repair:${repair.uiKey}:total`,
            label: `${devLabel}, ${repLabel}: Precio`,
          });
        }
      });
    });

    if (currentStep.kind === 'summary' || currentStep.kind === 'finish') {
      return (
        <div className="guided-summary-wrap">
          {missingRequiredSteps.length > 0 && (
            <div className="guided-missing-box">
              <strong>
                Faltan {missingRequiredSteps.length}{' '}
                {missingRequiredSteps.length === 1 ? 'dato obligatorio' : 'datos obligatorios'}:
              </strong>
              <div className="guided-missing-chips">
                {missingRequiredSteps.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="guided-missing-chip"
                    onClick={() => {
                      setActiveStepKey(item.key);
                      setError('');
                    }}
                  >
                    Ir a {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <ReceptionSummaryStep
            selectedCustomer={selectedCustomer}
            customer={customer}
            devices={devices}
            orderTotal={orderTotal}
          />
          <div className="notice" style={{ marginTop: '14px' }}>
            <Check size={18} />
            <span>
              Las tres opciones guardan la recepción. La responsiva sale en hoja carta.
              «Imprimir tickets» envía el comprobante del cliente y el del local.
            </span>
          </div>
        </div>
      );
    }

    if (currentStep.kind === 'deposit' && currentDevice) {
      const devTotal = orderTotal(currentDevice);
      return (
        <div className="guided-deposit-step">
          <div className="notice guided-deposit-total-card">
            <span>Total acordado del dispositivo:</span>
            <strong>{money(devTotal, currentDevice.currency)}</strong>
          </div>
          {input(
            currentStep.title,
            currentDevice.deposit,
            (value) => updateDevice(currentDevice.uiKey, { deposit: value }),
            {
              type: 'number',
              min: '0',
              max: String(devTotal / 100),
              step: '0.01',
              placeholder: '0.00',
            }
          )}
          {cents(currentDevice.deposit) > 0 && (
            <label className="field guided-field" style={{ marginTop: '12px' }}>
              <span>Método de pago del anticipo</span>
              <select
                value={currentDevice.method}
                onChange={(event) =>
                  updateDevice(currentDevice.uiKey, { method: event.target.value })
                }
              >
                {paymentMethods
                  .filter((item) => item.active)
                  .map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                {!paymentMethods.length && <option value="efectivo">Efectivo</option>}
              </select>
            </label>
          )}
          <p className="help">
            Si no se recibe anticipo para este dispositivo, deja el campo en 0.00 y continúa.
          </p>
        </div>
      );
    }

    return null;
  };

  return (
    <form
      ref={formRef}
      className="panel reception-form guided-reception"
      onSubmit={(event) => {
        if (explicitSubmit.current) {
          void submit(event);
        } else {
          event.preventDefault();
          advance();
        }
      }}
      noValidate
    >
      <fieldset disabled={busy}>
        <div
          className="guided-progress"
          role="region"
          aria-label={`Progreso: paso ${currentIndex + 1} de ${steps.length}`}
        >
          <div className="guided-progress-top">
            <div className="guided-progress-status">
              <strong className="guided-step-counter">
                Paso {currentIndex + 1} de {steps.length}
              </strong>
              <span className="guided-step-short-label">
                {getShortStepLabel(currentStep)}
              </span>
            </div>
            {draft.drafts.length > 0 && (
              <DraftRecovery
                compact
                drafts={draft.drafts}
                onRestore={draft.restoreDraft}
                onDiscard={(item: WorkshopDraft<ReceptionDraft>) => {
                  void draft
                    .discard(item.id)
                    .catch((cause) =>
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : 'No se pudo descartar el borrador.'
                      )
                    );
                }}
              />
            )}
          </div>
          <div className="guided-compact-bar" aria-hidden="true">
            <span
              className="guided-compact-bar-fill"
              style={{ width: `${((currentIndex + 1) / Math.max(1, steps.length)) * 100}%` }}
            />
          </div>
          <div className="guided-progress-head">
            <nav
              ref={treeRef}
              className="guided-story-nav"
              aria-label="Navegación por pasos de la orden"
            >
              <div className="guided-story-track">
                {navigationRows.mainSteps.map(({ step, index }) => renderStepButton(step, index))}
              </div>

              {navigationRows.branchRows.map((branch) => (
                <div
                  key={branch.key}
                  className={`guided-story-branch${branch.isNested ? ' is-nested' : ''}`}
                >
                  <span className="guided-story-branch-tag">{branch.label}</span>
                  <div className="guided-story-track">
                    {branch.steps.map(({ step, index }) => renderStepButton(step, index))}
                  </div>
                </div>
              ))}
            </nav>
          </div>
          <span className="sr-only" aria-live="polite">
            {draft.status === 'saving'
              ? 'Guardando borrador automáticamente'
              : draft.status === 'saved'
                ? 'Borrador guardado automáticamente'
                : ''}
          </span>
        </div>
        {draft.error && (
          <p role="alert" className="form-error">
            {draft.error}
          </p>
        )}
        {voiceDraft && (
          <div className="notice" role="status">
            <div>
              <strong>Campos prellenados desde voz</strong>
              <p>
                Revisa los datos antes de registrar. Este borrador permanece temporal y no se guarda
                hasta que confirmes la recepción.
              </p>
            </div>
            <button
              type="button"
              className="sc-button ghost"
              disabled={busy}
              onClick={() => {
                clearVoiceDraft?.();
                close();
              }}
            >
              Descartar borrador y cerrar para empezar en blanco
            </button>
          </div>
        )}
        <section className="guided-question" key={currentStep.key}>
          <div className="guided-question-inner">
            <div className="guided-prompt">
              <h3>{currentStep.title}</h3>
              {currentStep.hint && <p>{currentStep.hint}</p>}
            </div>
            <div className="guided-step-body">{renderStep()}</div>
          </div>
        </section>
        {error && (
          <p className="form-error" role="alert">
            <AlertCircle size={17} />
            {error}
          </p>
        )}
        {voiceDraft && voiceDraft.devices.length > 8 && (
          <p className="form-error" role="alert">
            El borrador detectó {voiceDraft.devices.length} equipos, pero una recepción admite hasta
            8. Se precargaron los primeros 8; revisa y divide los restantes antes de registrar.
          </p>
        )}
      </fieldset>

      <div className="dialog-actions guided-actions">
        <button
          type="button"
          className="sc-button ghost guided-cancel-btn"
          disabled={busy}
          onClick={close}
        >
          Cancelar
        </button>
        <div className="guided-actions-nav">
          <button
            type="button"
            className="sc-button secondary"
            disabled={busy || currentIndex === 0}
            onClick={() => {
              setActiveStepKey(steps[Math.max(0, currentIndex - 1)]?.key || 'customer');
              setError('');
            }}
          >
            <ArrowLeft size={16} />
            Atrás
          </button>
          {currentStep.kind === 'finish' || currentStep.kind === 'summary' ? (
            <>
              {([
                ['save', 'Guardar datos'],
                ['tickets', 'Imprimir tickets'],
                ['responsiva', 'Imprimir responsiva'],
              ] as const).map(([action, label]) => (
                <button key={action} type="submit" className={'sc-button ' + (action === 'save' ? 'primary' : 'secondary')}
                  disabled={busy} onClick={() => { explicitSubmit.current = action; }}>
                  {label}
                </button>
              ))}
            </>
          ) : (
            <button type="submit" className="sc-button primary" disabled={busy}>
              {(currentStep.kind === 'addMore' && currentRepair?.nextAction === 'repair') ||
                (currentStep.kind === 'moreDevice' && currentDevice?.moreDevice === true) ||
                (currentStep.kind === 'needsPart' && currentRepair?.needsPart === true) ||
                (currentStep.kind === 'morePart' && currentPart?.morePart === true) ||
                (currentStep.kind === 'moreRepair' && currentRepair?.moreRepair === true) ? (
                <>
                  <Plus size={16} />
                  Agregar
                </>
              ) : (
                <>
                  Continuar
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
