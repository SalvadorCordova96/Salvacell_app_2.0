'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BellRing,
  BriefcaseBusiness,
  CalendarClock,
  Check,
  CreditCard,
  FolderKanban,
  HandCoins,
  Landmark,
  LayoutDashboard,
  LoaderCircle,
  PiggyBank,
  Plus,
  ReceiptText,
  RefreshCw,
  Settings2,
  Sparkles,
  TrendingUp,
  UserRound,
} from 'lucide-react';
import { Field, Modal } from '@/lib/ui';
import { money } from '@/lib/types';
import { FinanceTip } from '@/modules/finance/finance-tip';
import { FinancePlanningWorkspace } from '@/modules/finance/finance-planning';
import { FinanceDashboardWorkspace } from '@/modules/finance/finance-dashboard';
import type { DashboardPeriod } from '@/modules/finance/finance-dashboard';
import { FinanceAnalysisWorkspace } from '@/modules/finance/finance-analysis';
import { FinanceSettingsWorkspace } from '@/modules/finance/finance-settings';
import { FinanceDistributionWorkspace } from '@/modules/finance/finance-distribution';
import { FinanceAlertsWorkspace } from '@/modules/finance/finance-alerts';
import { DebtFormFields, FinanceDebtsWorkspace } from '@/modules/finance/finance-debts';
import {
  FinanceAccountsWorkspace,
  FinanceLedgerFormFields,
  FinanceMovementsWorkspace,
} from '@/modules/finance/finance-ledger';
import {
  FinanceObligationsWorkspace,
  ObligationFormFields,
  ObligationManagementFormFields,
  OccurrencePaymentFormFields,
} from '@/modules/finance/finance-obligations';
import {
  accountSchema,
  categorySchema,
  debtSchema,
  financeAlertSchema,
  financeAlertThresholdSchema,
  financeAnalysisSchema,
  financeDashboardSchema,
  financeDistributionSchema,
  financeSettingsSchema,
  movementSchema,
  obligationSchema,
  occurrenceSchema,
} from '@/modules/finance/finance-types';

const personalRecommendationSchema = z.object({
  horizon_end: z.string(),
  ready: z.boolean(),
  reasons: z.array(z.string()),
  items: z.array(
    z.object({
      kind: z.enum(['obligation', 'debt']),
      id: z.number(),
      name: z.string(),
      due_on: z.string(),
      amount_cents: z.number(),
      unreserved_cents: z.number(),
      weeks_remaining: z.number(),
      weekly_cents: z.number(),
    })
  ),
  committed_cents: z.number(),
  unreserved_cents: z.number(),
  weekly_cents: z.number(),
  goals: z.array(
    z.object({
      fund_id: z.number(),
      name: z.string(),
      target_date: z.string().nullable(),
      target_cents: z.number(),
      balance_cents: z.number(),
      remaining_cents: z.number(),
      weeks_remaining: z.number(),
      suggested_cents: z.number(),
    })
  ),
  goal_available_cents: z.number(),
});

const planningSchema = z.object({
  today: z.string(),
  budgets: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      category_id: z.number().nullable(),
      category_name: z.string().nullable(),
      currency: z.enum(['MXN', 'USD']),
      period_start: z.string(),
      limit_cents: z.number(),
      spent_cents: z.number(),
      remaining_cents: z.number(),
      percent_used: z.number(),
    })
  ),
  funds: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      currency: z.enum(['MXN', 'USD']),
      target_cents: z.number().nullable(),
      target_date: z.string().nullable(),
      balance_cents: z.number(),
      active: z.number(),
    })
  ),
  transferAccounts: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      scope: z.enum(['business', 'personal']),
      currency: z.enum(['MXN', 'USD']),
      balance_cents: z.number(),
    })
  ),
  transfers: z.array(
    z.object({
      id: z.number(),
      from_scope: z.enum(['business', 'personal']),
      to_scope: z.enum(['business', 'personal']),
      amount_cents: z.number(),
      currency: z.enum(['MXN', 'USD']),
      transfer_date: z.string(),
      purpose: z.string(),
      description: z.string(),
      from_account_name: z.string(),
      to_account_name: z.string(),
    })
  ),
  salary: z.object({
    enabled: z.boolean(),
    id: z.number().optional(),
    monthly_target_cents: z.number().optional(),
    starts_on: z.string().optional(),
    accrued_cents: z.number(),
    paid_cents: z.number(),
    pending_cents: z.number(),
  }),
  availability: z.object({
    by_currency: z.array(
      z.object({
        currency: z.enum(['MXN', 'USD']),
        cash_cents: z.number(),
        reserved_cents: z.number(),
        obligation_due_cents: z.number(),
        free_now_cents: z.number(),
        recommended_free_cents: z.number(),
        recommendation: personalRecommendationSchema.nullable(),
      })
    ),
  }),
  integrations: z.object({
    mappings: z.array(
      z.object({
        id: z.number(),
        source_type: z.string(),
        method: z.string(),
        currency: z.string(),
        account_id: z.number(),
        account_name: z.string(),
        active: z.number(),
      })
    ),
    pending: z.array(
      z.object({
        source_type: z.string(),
        method: z.string(),
        currency: z.string(),
        count: z.number(),
        amount_cents: z.number(),
      })
    ),
    paymentMethods: z.array(
      z.object({ key: z.string(), label: z.string(), active: z.number() })
    ),
  }),
  distribution: financeDistributionSchema.nullable(),
});

const dataSchema = z.object({
  scope: z.enum(['business', 'personal']),
  accounts: z.array(accountSchema),
  categories: z.array(categorySchema),
  debts: z.array(debtSchema),
  obligations: z.array(obligationSchema),
  occurrences: z.array(occurrenceSchema),
  obligationChanges: z.array(
    z.object({
      id: z.number(),
      obligation_id: z.number(),
      occurrence_id: z.number().nullable(),
      related_occurrence_id: z.number().nullable(),
      change_type: z.enum(['updated', 'rescheduled', 'cancelled']),
      apply_to: z.enum(['occurrence', 'future']).nullable(),
      previous_snapshot: z.record(z.string(), z.unknown()),
      new_snapshot: z.record(z.string(), z.unknown()),
      reason: z.string(),
      actor_name: z.string(),
      changed_at: z.string(),
    })
  ),
  occurrencePage: z.object({
    view: z.enum(['all', 'open', 'history']),
    offset: z.number(),
    limit: z.number(),
    total: z.number(),
  }),
  movements: z.object({
    items: z.array(movementSchema),
    total: z.number(),
    offset: z.number(),
    limit: z.number(),
  }),
  planning: planningSchema,
  analysis: financeAnalysisSchema,
  settings: financeSettingsSchema,
  dashboard: financeDashboardSchema,
  alerts: z.array(financeAlertSchema),
  alertThresholds: z.array(financeAlertThresholdSchema),
});

type Data = z.infer<typeof dataSchema>;
type Dialog =
  | 'account'
  | 'category'
  | 'debt'
  | 'configureDebtSchedule'
  | 'configureDebtInterest'
  | 'changeDebtDate'
  | 'obligation'
  | 'updateObligation'
  | 'rescheduleOccurrence'
  | 'cancelOccurrence'
  | 'movement'
  | 'debtPayment'
  | 'payOccurrence'
  | 'settleDebt'
  | 'reverse'
  | null;
type Section =
  | 'overview'
  | 'movements'
  | 'debts'
  | 'obligations'
  | 'accounts'
  | 'planning'
  | 'analysis'
  | 'settings'
  | 'distribution'
  | 'alerts';

const scopeLabel = { business: 'Negocio', personal: 'Personal' };
const accountKindLabel: Record<string, string> = {
  cash: 'Efectivo',
  bank: 'Banco',
  card: 'Tarjeta',
  digital: 'Billetera digital',
  other: 'Otra',
};
const movementLabel: Record<string, string> = {
  opening_balance: 'Saldo inicial',
  income: 'Ingreso',
  expense: 'Gasto',
  financing_received: 'Financiamiento recibido',
  debt_principal_payment: 'Abono a deuda',
  debt_interest_payment: 'Intereses',
  debt_fee: 'Comisión o penalización',
  owner_withdrawal: 'Retiro personal',
  salary_payment: 'Sueldo',
  transfer_in: 'Transferencia recibida',
  transfer_out: 'Transferencia enviada',
  reserve: 'Apartado',
  reserve_release: 'Liberación de reserva',
  inventory_purchase: 'Compra de inventario',
  refund: 'Devolución',
  adjustment: 'Corrección',
  other: 'Otro',
};
const frequencyLabel: Record<string, string> = {
  once: 'Una vez',
  daily: 'Diaria',
  weekly: 'Semanal',
  every_n_weeks: 'Cada N semanas',
  every_15_days: 'Cada 15 días',
  twice_monthly: 'Dos fechas al mes',
  monthly: 'Mensual',
  bimonthly: 'Bimestral',
  quarterly: 'Trimestral',
  annual: 'Anual',
  custom: 'Personalizada',
};

function todayTijuana() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Tijuana',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
}

function displayDate(value: string) {
  const parsed = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isFinite(parsed.getTime())
    ? new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Tijuana',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }).format(parsed)
    : value;
}

function textError(value: unknown) {
  return value && typeof value === 'object' && 'error' in value
    ? String((value as { error: unknown }).error)
    : 'No se pudo completar la operación.';
}

export function FinanceWorkspace({ permissions }: { permissions: readonly string[] }) {
  const has = (...values: string[]) =>
    permissions.includes('*') || values.some((value) => permissions.includes(value));
  const canBusiness = has('finance.read', 'finance.write');
  const canPersonal = has('finance.personal.read', 'finance.personal.write');

  const [scope, setScope] = useState<'business' | 'personal'>(
    canBusiness ? 'business' : 'personal'
  );
  const [section, setSection] = useState<Section>('overview');
  const [period, setPeriod] = useState<'month' | 'year' | 'all'>('month');
  const [dashboardPeriod, setDashboardPeriod] = useState<DashboardPeriod>('month');
  const [dashboardStartDate, setDashboardStartDate] = useState('');
  const [dashboardEndDate, setDashboardEndDate] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [occurrenceView, setOccurrenceView] = useState<'open' | 'history'>('open');
  const [occurrenceOffset, setOccurrenceOffset] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const occurrencePage = data?.occurrencePage;
  const occurrenceLastOffset = occurrencePage
    ? Math.floor(Math.max(0, occurrencePage.total - 1) / occurrencePage.limit) *
      occurrencePage.limit
    : 0;
  const occurrenceRequestOffset =
    occurrencePage && occurrenceOffset > occurrenceLastOffset
      ? occurrenceLastOffset
      : occurrenceOffset;

  const retryKeys = useRef(new Map<string, string>());
  const evidenceRetryKeys = useRef(new Map<string, string>());
  const canWrite = scope === 'personal' ? has('finance.personal.write') : has('finance.write');

  const request = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        scope,
        offset: String(offset),
        q: query,
        period,
        occurrenceView,
        occurrenceOffset: String(occurrenceRequestOffset),
        dashboardPeriod,
      });
      if (dashboardPeriod === 'custom') {
        const today = todayTijuana();
        params.set('dashboardStartDate', dashboardStartDate || today);
        params.set('dashboardEndDate', dashboardEndDate || today);
      }
      const response = await fetch(`/api/finance?${params}`, { cache: 'no-store' });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(textError(body));
      const parsed = dataSchema.parse(body);
      const lastValidOffset =
        parsed.occurrencePage.total === 0
          ? 0
          : Math.floor((parsed.occurrencePage.total - 1) / parsed.occurrencePage.limit) *
            parsed.occurrencePage.limit;
      setData(parsed);
      setOccurrenceOffset((current) =>
        current > lastValidOffset ? lastValidOffset : current
      );
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron cargar las finanzas.');
      return false;
    } finally {
      setLoading(false);
    }
  }, [
    scope,
    offset,
    query,
    period,
    occurrenceView,
    occurrenceRequestOffset,
    dashboardPeriod,
    dashboardStartDate,
    dashboardEndDate,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void request();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [request]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const visibleAccounts = useMemo(
    () => data?.accounts.filter((item) => item.active === 1) || [],
    [data]
  );
  const selectedPaymentDebt = data?.debts.find((item) => String(item.id) === form.debtId);

  function openDialog(kind: Exclude<Dialog, null>, values: Record<string, string> = {}) {
    setDialog(kind);
    setForm(values);
    setFormError('');
  }

  function evidenceRetryKey(movementId: number, file: File) {
    const signature = `${movementId}:${file.name}:${file.size}:${file.lastModified}`;
    const key = evidenceRetryKeys.current.get(signature) || crypto.randomUUID();
    evidenceRetryKeys.current.set(signature, key);
    return { signature, key };
  }

  async function uploadEvidence(movementId: number, file: File) {
    const retry = evidenceRetryKey(movementId, file);
    const payload = new FormData();
    payload.append('file', file);
    payload.append('requestKey', retry.key);
    const response = await fetch(`/api/finance/movements/${movementId}/evidence`, {
      method: 'POST',
      body: payload,
    });
    const body: unknown = await response.json();
    if (!response.ok) throw new Error(textError(body));
    evidenceRetryKeys.current.delete(retry.signature);
  }

  async function attachEvidence(movementId: number, file: File) {
    try {
      await uploadEvidence(movementId, file);
      setNotice('Comprobante guardado.');
      await request();
    } catch (cause) {
      setNotice(
        cause instanceof Error ? cause.message : 'No se pudo guardar el comprobante.'
      );
    }
  }

  async function settingsAction(action: Record<string, unknown>) {
    const response = await fetch('/api/finance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action),
    });
    const body: unknown = await response.json();
    if (!response.ok) throw new Error(textError(body));
    setNotice('Configuración financiera guardada.');
    await request();
    return body;
  }

  async function removeEvidence(movementId: number, reason: string) {
    try {
      const response = await fetch(`/api/finance/movements/${movementId}/evidence`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(textError(body));
      setNotice('Comprobante retirado.');
      await request();
    } catch (cause) {
      setNotice(
        cause instanceof Error ? cause.message : 'No se pudo retirar el comprobante.'
      );
    }
  }

  function defaultMovement(kind: Dialog, values: Record<string, string> = {}) {
    const today = todayTijuana();
    return {
      scope,
      businessDate: today,
      paidAt: today,
      startedOn: today,
      nextDueOn: today,
      amount: '',
      principal: '',
      initialBalance: '',
      interest: '0',
      fee: '0',
      direction: 'out',
      currency: 'MXN',
      kind: 'expense',
      accountId: '',
      categoryId: '',
      name: '',
      creditor: '',
      description: '',
      reference: '',
      notes: '',
      accountKind: 'cash',
      categoryKind: 'expense',
      debtKind: 'loan',
      interestType: 'unknown',
      interestMethod: '',
      interestAccrualStartOn: today,
      frequency: 'monthly',
      targetPayment: '',
      interestRatePercent: '',
      intervalWeeks: '',
      customIntervalDays: '',
      secondMonthlyDay: '',
      scheduleType: '',
      occurrenceId: '',
      debtId: '',
      reason: '',
      ...values,
      dialog: String(kind),
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog) return;
    setBusy(true);
    setFormError('');
    try {
      const evidenceFile =
        dialog === 'movement' ? new FormData(event.currentTarget).get('evidenceFile') : null;
      const actionByDialog: Record<Exclude<Dialog, null>, string> = {
        account: 'createFinancialAccount',
        category: 'createFinancialCategory',
        debt: 'createFinancialDebt',
        configureDebtInterest: 'configureFinancialDebtInterestMethod',
        changeDebtDate: 'changeFinancialDebtNextDueDate',
        configureDebtSchedule:
          form.scheduleType === 'weeks'
            ? 'configureFinancialDebtWeekInterval'
            : form.scheduleType === 'days'
              ? 'configureFinancialDebtCustomIntervalDays'
              : 'configureFinancialDebtSecondMonthlyDay',
        obligation: 'createFinancialObligation',
        updateObligation: 'updateFinancialObligation',
        rescheduleOccurrence: 'rescheduleFinancialObligationOccurrence',
        cancelOccurrence: 'cancelFinancialObligationOccurrence',
        movement: 'recordFinancialMovement',
        debtPayment: 'recordFinancialDebtPayment',
        payOccurrence: 'payFinancialObligation',
        settleDebt: 'settleFinancialDebt',
        reverse: 'reverseFinancialMovement',
      };
      const payload: Record<string, unknown> = {
        ...form,
        action: actionByDialog[dialog],
        scope,
      };
      if (dialog === 'movement' && !['income', 'expense'].includes(String(payload.kind))) {
        payload.paymentMethod = '';
        payload.beneficiary = '';
        payload.notes = '';
      }
      if (dialog === 'debt' && form.frequency === 'twice_monthly' && !form.nextDueOn) {
        throw new Error(
          'Indica el próximo vencimiento para configurar las dos fechas mensuales.'
        );
      }
      if (
        dialog === 'debt' &&
        form.interestType === 'rate' &&
        (!form.interestMethod ||
          (form.interestMethod !== 'manual' && !form.interestAccrualStartOn))
      ) {
        throw new Error(
          'Elige el método y, para Actual/365 o Actual/360, la fecha de inicio de devengo.'
        );
      }
      if (
        (dialog === 'debt' || dialog === 'configureDebtInterest') &&
        form.interestMethod === 'manual'
      ) {
        payload.interestAccrualStartOn = '';
      }
      if (dialog === 'account') payload.kind = form.accountKind;
      if (dialog === 'category') payload.kind = form.categoryKind;
      if (dialog === 'debt') payload.kind = form.debtKind;
      if (dialog === 'debt' && form.frequency !== 'custom') payload.customIntervalDays = '';
      if (dialog === 'debt' && form.frequency !== 'every_n_weeks') payload.intervalWeeks = '';
      if (dialog === 'debt' && form.frequency !== 'twice_monthly') {
        payload.secondMonthlyDay = '';
      }
      if (dialog === 'changeDebtDate') {
        payload.expectedRevision = Number(form.expectedRevision);
      }
      if (['updateObligation', 'rescheduleOccurrence', 'cancelOccurrence'].includes(dialog)) {
        payload.expectedRevision = Number(form.expectedRevision);
      }
      if (dialog === 'debtPayment') {
        payload.advanceInstallmentsConfirmed = form.advanceInstallmentsConfirmed === 'true';
        payload.installmentsAdvanced = Number(form.installmentsAdvanced || 0);
        if (form.applicationMode === 'advance_installments') {
          payload.expectedRevision = Number(form.expectedRevision);
        }
      }
      if (dialog === 'configureDebtSchedule' && form.scheduleType === 'weeks') {
        payload.intervalWeeks = form.intervalWeeks;
      }
      if (dialog === 'configureDebtSchedule' && form.scheduleType === 'days') {
        payload.customIntervalDays = form.customIntervalDays;
      }
      if (
        [
          'movement',
          'debtPayment',
          'payOccurrence',
          'updateObligation',
          'rescheduleOccurrence',
          'cancelOccurrence',
        ].includes(dialog)
      ) {
        const sig = JSON.stringify(payload);
        payload.requestKey = retryKeys.current.get(sig) || crypto.randomUUID();
        retryKeys.current.set(sig, String(payload.requestKey));
      }
      if (dialog === 'settleDebt') {
        payload.confirmation = 'LIQUIDAR';
        if (form.interestType !== 'none') {
          payload.expectedRevision = Number(form.expectedRevision);
          payload.interestReconciled =
            new FormData(event.currentTarget).get('interestReconciled') === 'on';
        }
      }
      if (dialog === 'reverse') {
        const sig = JSON.stringify(payload);
        payload.requestKey = retryKeys.current.get(sig) || crypto.randomUUID();
        retryKeys.current.set(sig, String(payload.requestKey));
        payload.confirmation = 'REVERSAR';
      }

      const response = await fetch('/api/finance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(textError(body));

      if (dialog === 'movement' && evidenceFile instanceof File) {
        const movementId = Number((body as { id?: unknown }).id);
        if (!Number.isSafeInteger(movementId) || movementId < 1) {
          throw new Error(
            'El movimiento quedó guardado, pero no pude identificarlo para adjuntar el comprobante.'
          );
        }
        try {
          await uploadEvidence(movementId, evidenceFile);
        } catch (cause) {
          throw new Error(
            `El movimiento quedó guardado. El comprobante sigue pendiente: ${cause instanceof Error ? cause.message : 'no se pudo cargar'}. Reintenta sin volver a registrar el movimiento.`
          );
        }
      }
      retryKeys.current.clear();
      setDialog(null);
      const refreshed = await request();
      if (dialog === 'movement') {
        const savedLabel = form.direction === 'in' ? 'El ingreso' : 'El gasto';
        setNotice(
          refreshed
            ? `${savedLabel} se guardó correctamente y los saldos ya están actualizados.`
            : `${savedLabel} sí se guardó, pero no pude actualizar los saldos en pantalla. No lo captures de nuevo; pulsa «Actualizar» para consultar el resultado.`
        );
      } else {
        setNotice(
          refreshed
            ? 'El registro se guardó y los datos están actualizados.'
            : 'El registro se guardó, pero los datos en pantalla no se actualizaron. Pulsa «Actualizar» para consultarlos.'
        );
      }
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }

  function set(key: string, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  const selectedAccounts = visibleAccounts.filter(
    (account) => !form.currency || account.currency === form.currency
  );
  const title =
    dialog === 'account'
      ? 'Agregar cuenta'
      : dialog === 'category'
        ? 'Agregar categoría'
        : dialog === 'debt'
          ? 'Registrar deuda'
          : dialog === 'configureDebtInterest'
            ? 'Configurar método de interés'
            : dialog === 'configureDebtSchedule'
              ? 'Configurar calendario de deuda'
              : dialog === 'changeDebtDate'
                ? form.changeType === 'suspension'
                  ? 'Suspender vencimiento'
                  : 'Reprogramar vencimiento'
                : dialog === 'obligation'
                  ? 'Agregar obligación'
                  : dialog === 'updateObligation'
                    ? form.applyTo === 'future'
                      ? 'Editar vencimientos futuros'
                      : 'Editar vencimiento'
                    : dialog === 'rescheduleOccurrence'
                      ? 'Reprogramar vencimiento'
                      : dialog === 'cancelOccurrence'
                        ? 'Cancelar vencimiento'
                        : dialog === 'movement'
                          ? 'Registrar movimiento'
                          : dialog === 'debtPayment'
                            ? 'Registrar abono a deuda'
                            : dialog === 'payOccurrence'
                              ? 'Registrar pago'
                              : dialog === 'settleDebt'
                                ? 'Confirmar liquidación'
                                : dialog === 'reverse'
                                  ? 'Corregir movimiento'
                                  : '';

  const showAccountCards = ['overview', 'movements', 'accounts'].includes(section);
  const activeDebts = useMemo(
    () => (data?.debts || []).filter((item) => item.status === 'active'),
    [data]
  );
  const openOccurrencesCount = data?.occurrencePage.view === 'open' ? data.occurrencePage.total : (data?.occurrences || []).filter((item) => ['pending', 'partially_paid'].includes(item.status)).length;
  const activeAlertsCount = data?.alerts.length || 0;

  const sectionMeta: Record<
    Section,
    { tip: string; summary: string; icon: typeof LayoutDashboard }
  > = {
    overview: {
      tip: 'Tablero principal con tus indicadores clave, efectivo disponible y actividad reciente.',
      summary:
        scope === 'business'
          ? 'Consulta de un vistazo el efectivo real del taller, lo reservado para compromisos, la utilidad operativa y tus últimos movimientos.'
          : 'Revisa tu dinero libre personal, lo que tienes apartado y tus próximos compromisos personales sin mezclar cuentas del negocio.',
      icon: LayoutDashboard,
    },
    analysis: {
      tip: 'Analiza ganancias reales por reparaciones, ventas de accesorios, valor de inventario y sugerencias de compra.',
      summary:
        'Compara ingresos cobrados contra costos reales de piezas y accesorios, y revisa cuánto capital tienes libre para reponer inventario.',
      icon: TrendingUp,
    },
    movements: {
      tip: 'Bitácora completa de entradas y salidas de dinero en tus cuentas con soporte para comprobantes.',
      summary:
        'Cada gasto, ingreso, retiro o abono queda auditado aquí. Usa las ventanas modales para registrar nuevos gastos o ingresos en segundos.',
      icon: ReceiptText,
    },
    debts: {
      tip: 'Control de préstamos, créditos y financiamientos con proveedores, calendario de pagos y abonos.',
      summary:
        'Administra tus deudas activas, consulta la proyección de cuotas, reprograma fechas o registra abonos a capital e intereses desde su ventana modal.',
      icon: CreditCard,
    },
    obligations: {
      tip: 'Recordatorios de gastos fijos y recurrentes (renta, luz, internet, nómina, suscripciones).',
      summary:
        'Programa tus pagos recurrentes para que el sistema calcule cuánto dinero debes apartar cada semana y registra el pago cuando lo realices.',
      icon: CalendarClock,
    },
    planning: {
      tip: 'Presupuestos mensuales de gasto, apartados virtuales (fondos), sueldo del propietario y transferencias.',
      summary:
        'Organiza topes de gasto por categoría, separa dinero en apartados virtuales sin sacarlo del banco y transfiere entre cuentas.',
      icon: PiggyBank,
    },
    distribution: {
      tip: 'Reglas automáticas para repartir el excedente libre del negocio entre tus fondos de reserva.',
      summary:
        'Define qué porcentaje de tu utilidad libre va a Sueldo, Crecimiento, Emergencias o Deudas respetando tu colchón operativo.',
      icon: Sparkles,
    },
    alerts: {
      tip: 'Avisos preventivos de vencimientos próximos, presupuestos excedidos o efectivo libre bajo.',
      summary:
        'Revisa alertas activas y configura el umbral mínimo de efectivo libre en MXN y USD para recibir avisos antes de quedarte sin liquidez.',
      icon: BellRing,
    },
    accounts: {
      tip: 'Administra tus cuentas (efectivo, bancos, tarjetas, billeteras) y categorías de clasificación.',
      summary:
        'Da de alta las cuentas donde guardas o recibes dinero y organiza las categorías para etiquetar tus gastos e ingresos.',
      icon: FolderKanban,
    },
    settings: {
      tip: 'Ordena o renombra categorías y consulta la bitácora completa de auditoría financiera.',
      summary:
        'Revisa cada cambio histórico con fecha, usuario y valores anteriores/nuevos, o administra tus categorías en ventanas modales.',
      icon: Settings2,
    },
  };

  const dialogHelp: Record<Exclude<Dialog, null>, string> = {
    account:
      'Crea una cuenta real (caja chica, banco, tarjeta o billetera). Su saldo se calculará automáticamente a partir de los movimientos que registres.',
    category:
      'Crea una etiqueta para clasificar tus gastos, ingresos, deudas u obligaciones y poder medirlos en presupuestos y reportes.',
    debt:
      'Registra un préstamo, crédito o compra financiada. Crear la ficha no altera el saldo de tus cuentas hasta que registres un abono o un financiamiento recibido.',
    configureDebtInterest:
      'Define cómo calcula los intereses tu acreedor para proyectar tus cuotas futuras con precisión.',
    configureDebtSchedule:
      'Completa el intervalo de días, semanas o segunda fecha mensual para activar el calendario estimado de pagos.',
    changeDebtDate:
      'Actualiza o suspende la fecha del próximo vencimiento dejando constancia del motivo en el historial de la deuda.',
    obligation:
      'Programa un gasto fijo o compromiso recurrente (ej. renta, luz, internet). Funciona como recordatorio y reserva sugerida; el dinero solo se descuenta cuando registras el pago.',
    updateObligation:
      'Modifica el importe, fecha o frecuencia de este compromiso recurrente.',
    rescheduleOccurrence:
      'Cambia la fecha de este vencimiento específico conservando el registro original en el historial.',
    cancelOccurrence:
      'Cancela este vencimiento puntual sin borrar el historial ni afectar tus cuentas.',
    movement:
      'Registra una salida (gasto, retiro) o entrada (ingreso, financiamiento) real de dinero. Esto actualizará de inmediato el saldo de la cuenta seleccionada.',
    debtPayment:
      'Descuenta el pago de una de tus cuentas y reduce automáticamente el saldo pendiente de la deuda seleccionada.',
    payOccurrence:
      'Registra el pago total o parcial de este compromiso fijo y descuéntalo de la cuenta con la que pagaste.',
    settleDebt:
      'Marca la deuda como liquidada una vez que el capital e intereses hayan sido cubiertos y conciliados.',
    reverse:
      'Crea un movimiento inverso auditado para anular el efecto de un registro con error sin borrar la trazabilidad.',
  };

  return (
    <section className="finance-workspace" aria-label="Administración financiera">
      <header
        className="finance-heading"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            Finanzas · {scope === 'business' ? 'Negocio' : 'Personal'}
            <FinanceTip
              align="start"
              text={
                scope === 'business'
                  ? 'Área Empresarial: registra cobros de órdenes, ventas POS, gastos del taller, sueldos, proveedores y rentabilidad.'
                  : 'Área Personal Privada: lleva el control de tus cuentas personales, gastos diarios, metas de ahorro y deudas propias por separado del taller.'
              }
            />
          </h2>
          <p>Centro de control financiero estilo CRM con registro rápido en ventanas modales.</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div className="finance-scope-tabs" role="tablist" aria-label="Área financiera">
            {canBusiness && (
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'business'}
                title="Cambiar a la contabilidad del taller y negocio"
                onClick={() => {
                  setScope('business');
                  setOffset(0);
                  setOccurrenceOffset(0);
                  setOccurrenceView('open');
                  setDashboardPeriod('month');
                  setDashboardStartDate('');
                  setDashboardEndDate('');
                  setSection('overview');
                }}
              >
                <BriefcaseBusiness size={16} /> Negocio
              </button>
            )}
            {canPersonal && (
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'personal'}
                title="Cambiar a tus finanzas personales privadas"
                onClick={() => {
                  setScope('personal');
                  setOffset(0);
                  setOccurrenceOffset(0);
                  setOccurrenceView('open');
                  setDashboardPeriod('month');
                  setDashboardStartDate('');
                  setDashboardEndDate('');
                  setSection('overview');
                }}
              >
                <UserRound size={16} /> Personal <span className="finance-private">Privado</span>
              </button>
            )}
          </div>
          <button
            className="sc-button secondary"
            type="button"
            title="Volver a consultar saldos, indicadores y alertas actuales"
            onClick={() => void request()}
            disabled={loading}
          >
            <RefreshCw size={16} />
            Actualizar
          </button>
        </div>
      </header>

      <section className="finance-crm-bar" aria-label="Acciones rápidas en ventana modal">
        <div className="finance-crm-bar-copy">
          <span className="finance-crm-badge">Acciones rápidas</span>
          <strong>¿Qué deseas registrar hoy en {scope === 'business' ? 'tu negocio' : 'tus finanzas personales'}?</strong>
          <FinanceTip
            align="start"
            text="Usa estos botones para abrir directamente la ventana modal de cualquier registro nuevo sin tener que buscar en qué pestaña se encuentra."
          />
        </div>
        <div className="finance-crm-actions">
          <button
            type="button"
            className="finance-crm-btn expense"
            disabled={!canWrite}
            title="Abrir ventana modal para registrar un gasto o salida de dinero de una cuenta"
            onClick={() =>
              openDialog(
                'movement',
                defaultMovement('movement', {
                  kind: 'expense',
                  direction: 'out',
                  accountId: String(visibleAccounts[0]?.id || ''),
                })
              )
            }
          >
            <ArrowUpRight size={15} aria-hidden="true" />
            <span>+ Nuevo gasto</span>
          </button>
          <button
            type="button"
            className="finance-crm-btn income"
            disabled={!canWrite}
            title="Abrir ventana modal para registrar un ingreso o entrada de dinero en una cuenta"
            onClick={() =>
              openDialog(
                'movement',
                defaultMovement('movement', {
                  kind: 'income',
                  direction: 'in',
                  accountId: String(visibleAccounts[0]?.id || ''),
                })
              )
            }
          >
            <ArrowDownLeft size={15} aria-hidden="true" />
            <span>+ Nuevo ingreso</span>
          </button>
          <button
            type="button"
            className="finance-crm-btn debt"
            disabled={!canWrite}
            title="Abrir ventana modal para dar de alta un préstamo, crédito o compra financiada"
            onClick={() => openDialog('debt', defaultMovement('debt'))}
          >
            <CreditCard size={15} aria-hidden="true" />
            <span>+ Nueva deuda</span>
          </button>
          <button
            type="button"
            className="finance-crm-btn obligation"
            disabled={!canWrite}
            title="Abrir ventana modal para programar un pago recurrente o gasto fijo (ej. renta, luz, internet)"
            onClick={() => openDialog('obligation', defaultMovement('obligation'))}
          >
            <CalendarClock size={15} aria-hidden="true" />
            <span>+ Nuevo gasto fijo</span>
          </button>
          {activeDebts.length > 0 && (
            <button
              type="button"
              className="finance-crm-btn payment"
              disabled={!canWrite}
              title="Abrir ventana modal para registrar un abono a una deuda activa"
              onClick={() => {
                const firstDebt = activeDebts[0];
                openDialog(
                  'debtPayment',
                  defaultMovement('debtPayment', {
                    debtId: String(firstDebt.id),
                    currency: firstDebt.currency,
                    accountId: String(
                      visibleAccounts.find((a) => a.currency === firstDebt.currency)?.id || ''
                    ),
                    applicationMode: 'principal_reduction',
                    installmentsAdvanced: '0',
                    advanceInstallmentsConfirmed: 'false',
                    expectedRevision: String(firstDebt.revision),
                  })
                );
              }}
            >
              <HandCoins size={15} aria-hidden="true" />
              <span>+ Abonar a deuda</span>
            </button>
          )}
          <button
            type="button"
            className="finance-crm-btn neutral"
            disabled={!canWrite}
            title="Abrir ventana modal para crear una cuenta bancaria, de efectivo o billetera"
            onClick={() => openDialog('account', defaultMovement('account'))}
          >
            <Landmark size={15} aria-hidden="true" />
            <span>+ Nueva cuenta</span>
          </button>
          <button
            type="button"
            className="finance-crm-btn neutral"
            disabled={!canWrite}
            title="Abrir ventana modal para crear una nueva categoría de gasto o ingreso"
            onClick={() => openDialog('category', defaultMovement('category'))}
          >
            <Plus size={15} aria-hidden="true" />
            <span>+ Nueva categoría</span>
          </button>
        </div>
      </section>

      <nav className="finance-nav" aria-label="Secciones financieras">
        {(
          [
            ['overview', 'Resumen'],
            ['analysis', 'Rentabilidad'],
            ['movements', 'Movimientos'],
            ['debts', 'Deudas'],
            ['obligations', 'Obligaciones'],
            ['planning', 'Presupuestos y apartados'],
            ...(scope === 'business' ? ([['distribution', 'Distribución']] as [Section, string][]) : []),
            ['alerts', 'Alertas'],
            ['accounts', 'Cuentas y categorías'],
            ['settings', 'Configuración e historial'],
          ] as [Section, string][]
        ).map(([id, label]) => {
          const Icon = sectionMeta[id].icon;
          const badge =
            id === 'debts' && activeDebts.length > 0
              ? String(activeDebts.length)
              : id === 'obligations' && openOccurrencesCount > 0
                ? String(openOccurrencesCount)
                : id === 'alerts' && activeAlertsCount > 0
                  ? String(activeAlertsCount)
                  : undefined;
          return (
            <button
              key={id}
              type="button"
              className={section === id ? 'active' : ''}
              title={sectionMeta[id].tip}
              data-badge={badge}
              onClick={() => setSection(id)}
            >
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </nav>

      <div className="finance-section-guide">
        <div className="finance-section-guide-copy">
          <strong>{sectionMeta[section].tip}</strong>
          <p>{sectionMeta[section].summary}</p>
        </div>
        <div className="finance-section-guide-stats">
          <span className="finance-stat-pill" title="Cuentas activas en esta área">
            Cuentas: <strong>{visibleAccounts.length}</strong>
          </span>
          <span className="finance-stat-pill" title="Deudas activas pendientes de liquidar">
            Deudas activas: <strong>{activeDebts.length}</strong>
          </span>
          <span className="finance-stat-pill" title="Vencimientos de obligaciones pendientes">
            Vencimientos abiertos: <strong>{openOccurrencesCount}</strong>
          </span>
          {activeAlertsCount > 0 && (
            <span className="finance-stat-pill warning" title="Alertas financieras que requieren atención">
              Alertas: <strong>{activeAlertsCount}</strong>
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="finance-error" role="alert">
          {error}
          <button type="button" onClick={() => void request()}>
            Reintentar
          </button>
        </div>
      )}
      {notice && (
        <p className="finance-notice" role="status">
          {notice}
        </p>
      )}

      {loading && !data ? (
        <p className="finance-loading" role="status">
          <LoaderCircle size={18} className="spin" /> Cargando finanzas…
        </p>
      ) : (
        <>
          {showAccountCards && (
            <div className="finance-account-grid">
              {visibleAccounts.map((account) => (
                <article className="finance-account-card" key={account.id}>
                  <div className="finance-account-card-top">
                    <span>
                      <Landmark size={17} />
                      {account.name}
                    </span>
                    <FinanceTip
                      align="end"
                      text={`Cuenta de ${(accountKindLabel[account.kind] || account.kind).toLowerCase()} en ${account.currency}. Su saldo sube con ingresos o transferencias recibidas y baja con gastos o pagos.`}
                    />
                  </div>
                  <strong>
                    {money(account.balance_cents, account.currency as 'MXN' | 'USD')}
                  </strong>
                  <div className="finance-account-card-foot">
                    <small>
                      {accountKindLabel[account.kind] || account.kind} · {account.currency}
                    </small>
                    {canWrite && (
                      <div className="finance-account-quick-actions">
                        <button
                          type="button"
                          className="finance-card-chip out"
                          title={`Registrar un gasto pagado desde ${account.name}`}
                          onClick={() =>
                            openDialog(
                              'movement',
                              defaultMovement('movement', {
                                kind: 'expense',
                                direction: 'out',
                                accountId: String(account.id),
                                currency: account.currency,
                              })
                            )
                          }
                        >
                          − Gasto
                        </button>
                        <button
                          type="button"
                          className="finance-card-chip in"
                          title={`Registrar un ingreso depositado en ${account.name}`}
                          onClick={() =>
                            openDialog(
                              'movement',
                              defaultMovement('movement', {
                                kind: 'income',
                                direction: 'in',
                                accountId: String(account.id),
                                currency: account.currency,
                              })
                            )
                          }
                        >
                          + Ingreso
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              ))}
              {!visibleAccounts.length && (
                <div className="finance-empty">
                  Aún no hay cuentas en esta área. Agrega una cuenta para comenzar.
                </div>
              )}
            </div>
          )}

          {section === 'overview' && (
            <FinanceDashboardWorkspace
              movements={data?.movements.items || []}
              scope={scope}
              canWrite={canWrite}
              movementLabel={movementLabel}
              displayDate={displayDate}
              dashboard={data?.dashboard}
              onDashboardPeriodChange={(value) => {
                setDashboardPeriod(value);
                if (value === 'custom') {
                  const today = todayTijuana();
                  setDashboardStartDate(today);
                  setDashboardEndDate(today);
                }
              }}
              onDashboardCustomRangeChange={(start, end) => {
                setDashboardStartDate(start);
                setDashboardEndDate(end);
              }}
              onOpen={(kind, values) => openDialog(kind, defaultMovement(kind, values))}
              onViewAll={() => setSection('movements')}
            />
          )}

          {section === 'analysis' && scope === 'business' && data && (
            <FinanceAnalysisWorkspace
              analysis={data.analysis}
              period={period}
              displayDate={displayDate}
              capitalByCurrency={Object.fromEntries(
                data.planning.availability.by_currency.map((item) => [
                  item.currency,
                  item.free_now_cents,
                ])
              )}
              onPeriodChange={setPeriod}
            />
          )}

          {section === 'movements' && (
            <FinanceMovementsWorkspace
              movements={data?.movements.items || []}
              movementTotal={data?.movements.total || 0}
              offset={offset}
              loading={loading}
              query={query}
              scope={scope}
              canWrite={canWrite}
              movementLabel={movementLabel}
              displayDate={displayDate}
              onSearch={(value) => {
                setQuery(value);
                setOffset(0);
              }}
              onChangeOffset={setOffset}
              onOpen={(kind, values) => openDialog(kind, defaultMovement(kind, values))}
              onAttachEvidence={attachEvidence}
              onDeleteEvidence={removeEvidence}
            />
          )}

          {section === 'debts' && data && (
            <FinanceDebtsWorkspace
              debts={data.debts}
              accounts={visibleAccounts}
              canWrite={canWrite}
              frequencyLabel={frequencyLabel}
              displayDate={displayDate}
              onOpen={(kind, values) => openDialog(kind, defaultMovement(kind, values))}
            />
          )}

          {section === 'obligations' && (
            <FinanceObligationsWorkspace
              occurrences={data?.occurrences || []}
              obligations={data?.obligations || []}
              obligationChanges={data?.obligationChanges || []}
              occurrencePage={data?.occurrencePage}
              occurrenceView={occurrenceView}
              occurrenceRequestOffset={occurrenceRequestOffset}
              loading={loading}
              canWrite={canWrite}
              accounts={visibleAccounts}
              frequencyLabel={frequencyLabel}
              displayDate={displayDate}
              todayTijuana={todayTijuana}
              onSelectView={(view) => {
                setOccurrenceView(view);
                setOccurrenceOffset(0);
              }}
              onChangeOffset={setOccurrenceOffset}
              onOpen={(kind, values) => openDialog(kind, defaultMovement(kind, values))}
            />
          )}

          {section === 'accounts' && (
            <FinanceAccountsWorkspace
              accounts={data?.accounts || []}
              categories={data?.categories || []}
              canWrite={canWrite}
              accountKindLabel={accountKindLabel}
              scopeLabel={scopeLabel}
              onOpen={(kind, values) => openDialog(kind, defaultMovement(kind, values))}
            />
          )}

          {section === 'settings' && data && (
            <FinanceSettingsWorkspace
              scope={scope}
              canWrite={canWrite}
              categories={data.settings.categories}
              categoryHistory={data.settings.categoryHistory}
              financialHistory={data.settings.financialHistory}
              onAction={settingsAction}
            />
          )}

          {section === 'planning' && data?.planning && (
            <FinancePlanningWorkspace
              scope={scope}
              canWrite={canWrite}
              canPersonalWrite={has('finance.personal.write')}
              planning={data.planning}
              categories={data.categories}
              accounts={data.accounts}
              onSaved={() => void request()}
            />
          )}

          {section === 'distribution' && scope === 'business' && data?.planning.distribution && (
            <FinanceDistributionWorkspace
              canWrite={canWrite}
              distribution={data.planning.distribution}
              onSaved={() => void request()}
            />
          )}

          {section === 'alerts' && data && (
            <FinanceAlertsWorkspace
              scope={scope}
              canWrite={canWrite}
              alerts={data.alerts}
              thresholds={data.alertThresholds}
              onSaved={() => void request()}
              onOpenSection={(target) =>
                setSection(target === 'distribution' && scope === 'personal' ? 'planning' : target)
              }
            />
          )}
        </>
      )}

      {dialog && (
        <Modal
          title={title}
          eyebrow={scopeLabel[scope]}
          close={() => {
            if (!busy) setDialog(null);
          }}
        >
          <div className="finance-modal-guide" aria-hidden="true">
            <strong>Guía rápida:</strong> {dialogHelp[dialog]}
          </div>
          <form onSubmit={submit}>
            <fieldset className="finance-form" disabled={busy}>
              {dialog === 'debt' && (
                <Field label="Nombre">
                  <input
                    required
                    maxLength={160}
                    autoFocus
                    placeholder="Ej. Crédito proveedor de pantallas, Préstamo bancario..."
                    title="Nombre identificable para esta deuda o financiamiento"
                    value={form.name || ''}
                    onChange={(e) => set('name', e.target.value)}
                  />
                </Field>
              )}
              <FinanceLedgerFormFields
                dialog={dialog}
                form={form}
                set={set}
                categories={data?.categories || []}
                visibleAccounts={visibleAccounts}
                paymentMethods={data?.planning.integrations.paymentMethods || []}
                todayTijuana={todayTijuana}
              />
              <DebtFormFields
                dialog={dialog}
                form={form}
                set={set}
                setForm={setForm}
                debts={data?.debts || []}
                selectedAccounts={selectedAccounts}
                selectedPaymentDebt={selectedPaymentDebt}
                frequencyLabel={frequencyLabel}
                todayTijuana={todayTijuana}
                displayDate={displayDate}
              />
              <ObligationFormFields
                dialog={dialog}
                form={form}
                set={set}
                categories={data?.categories || []}
                frequencyLabel={frequencyLabel}
                todayTijuana={todayTijuana}
              />
              <ObligationManagementFormFields
                dialog={dialog}
                form={form}
                set={set}
                categories={data?.categories || []}
                frequencyLabel={frequencyLabel}
                todayTijuana={todayTijuana}
              />
              <OccurrencePaymentFormFields
                dialog={dialog}
                form={form}
                set={set}
                selectedAccounts={selectedAccounts}
                todayTijuana={todayTijuana}
              />
              {formError && (
                <p className="form-error" role="alert">
                  {formError}
                </p>
              )}
            </fieldset>
            <div className="dialog-actions">
              <button
                className="sc-button secondary"
                type="button"
                disabled={busy}
                onClick={() => setDialog(null)}
              >
                Cancelar
              </button>
              <button className="sc-button primary" disabled={busy}>
                {busy ? <LoaderCircle size={17} className="spin" /> : <Check size={17} />}
                Guardar
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
