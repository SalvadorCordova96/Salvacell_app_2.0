import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import {
  FinanceError, scope, text,
} from "@/backend/http/finance-common";
import { cancelFinancialObligationOccurrence, createObligation, materializeRecurringObligations, payObligation, readFinancialObligations, rescheduleFinancialObligationOccurrence, updateFinancialObligation } from "@/backend/http/finance-obligations";
import {
  createAccount, createCategory, readFinancialAccountsAndCategories, readFinancialMovements,
  recordMovement, reverseMovement,
} from "@/backend/http/finance-ledger";
import {
  changeDebtNextDueDate, configureDebtCustomIntervalDays, configureDebtInterestMethod,
  configureDebtSecondMonthlyDay, configureDebtWeekInterval, createDebt, readFinancialDebts,
  recordDebtPayment, settleDebt,
} from "@/backend/http/finance-debts";
export { FinanceError } from "@/backend/http/finance-common";
import { readFinancialPlanning, runFinancialPlanningAction } from "@/backend/http/finance-planning";
import { FinanceIntegrationError, readFinancialIntegrations, setFinancialSourceAccountMapping } from "@/backend/http/finance-integrations";
import { readFinanceAnalysis, type FinanceAnalysisPeriod } from "@/backend/http/finance-analysis";
import { readFinancialSettings, runFinancialSettingsAction } from "@/backend/http/finance-settings";
import { FinanceDistributionError, readFinancialDistribution, runFinancialDistributionAction } from "@/backend/http/finance-distribution";
import { FinanceDashboardError, readFinanceDashboard, type FinanceDashboardPeriod } from "@/backend/http/finance-dashboard";
import { FinanceAlertsError, readFinancialAlerts, runFinancialAlertsAction } from "@/backend/http/finance-alerts";
import { businessDateFromTimestamp } from "@/backend/http/financial-date.js";

type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Action = Record<string, unknown>;


function tijuanaDate(): string {
  return businessDateFromTimestamp(new Date());
}

function permission(scopeValue: Scope, write: boolean): string {
  if (scopeValue === "personal") return write ? "finance.personal.write" : "finance.personal.read";
  return write ? "finance.write" : "finance.read";
}

export function financePermissionFor(action: Action, write: boolean): string {
  return permission(scope(action.scope), write);
}

function canReadScope(actor: WorkshopActor, selected: Scope): boolean {
  const read = permission(selected, false);
  const write = permission(selected, true);
  return actor.permissions.includes("*") || actor.permissions.includes(read) || actor.permissions.includes(write);
}

export async function readFinance(database: Database, actor: WorkshopActor, selected: Scope, offsetValue: unknown = 0, queryValue: unknown = "", periodValue: unknown = "month", occurrenceOffsetValue: unknown = 0, occurrenceViewValue: unknown = "all", occurrenceLimitValue: unknown = 50, dashboardPeriodValue: unknown = "month", dashboardStartDateValue?: unknown, dashboardEndDateValue?: unknown) {
  if (!canReadScope(actor, selected)) throw new FinanceError("Tu cuenta no tiene permiso para consultar estas finanzas.", 403);
  const offset = Number(offsetValue);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new FinanceError("La página solicitada no es válida.");
  const search = text(queryValue, "Búsqueda", 120).toLocaleLowerCase("es-MX");
  if (periodValue !== "month" && periodValue !== "year" && periodValue !== "all") throw new FinanceError("El periodo de análisis no es válido.");
  const analysisPeriod = periodValue as FinanceAnalysisPeriod;
  const occurrenceOffset = Number(occurrenceOffsetValue);
  if (!Number.isSafeInteger(occurrenceOffset) || occurrenceOffset < 0 || occurrenceOffset > 1_000_000) throw new FinanceError("La página de vencimientos solicitada no es válida.");
  if (occurrenceViewValue !== "all" && occurrenceViewValue !== "open" && occurrenceViewValue !== "history") throw new FinanceError("El filtro de vencimientos no es válido.");
  const occurrenceView = occurrenceViewValue as "all" | "open" | "history";
  const occurrenceLimit = Number(occurrenceLimitValue);
  if (!Number.isSafeInteger(occurrenceLimit) || occurrenceLimit < 1 || occurrenceLimit > 200) throw new FinanceError("El tamaño de página de vencimientos no es válido.");
  const today = tijuanaDate();
  await materializeRecurringObligations(database, selected, today);
  const ledgerData = await readFinancialAccountsAndCategories(database, selected);
  const debts = await readFinancialDebts(database, selected);
  const obligationData = await readFinancialObligations(database, selected, today, occurrenceOffset, occurrenceView, occurrenceLimit);
  const ledgerMovements = await readFinancialMovements(database, selected, search, offset);
  const [planning, integrations, analysis, settings, distribution, dashboard, alertsData] = await Promise.all([
    readFinancialPlanning(database, selected, actor),
    readFinancialIntegrations(database, selected),
    database.transaction(async client => {
      if (selected !== "business") return { period: analysisPeriod, startDate: null, endDate: today, movements: [], repairs: [], repair_details: [], accessories: [], accessory_details: [], inventory_details: [], inventory: [] };
      return readFinanceAnalysis(client, analysisPeriod, today);
    }),
    readFinancialSettings(database, selected, actor),
    selected === "business" ? readFinancialDistribution(database, actor).catch(error => {
      if (error instanceof FinanceDistributionError) throw new FinanceError(error.message, error.status);
      throw error;
    }) : Promise.resolve(null),
    database.transaction(client => readFinanceDashboard(client, actor, selected, dashboardPeriodValue as FinanceDashboardPeriod, today, dashboardStartDateValue, dashboardEndDateValue)).catch(error => {
      if (error instanceof FinanceDashboardError) throw new FinanceError(error.message, error.status);
      throw error;
    }),
    readFinancialAlerts(database, selected, actor).catch(error => {
      if (error instanceof FinanceAlertsError) throw new FinanceError(error.message, error.status);
      throw error;
    }),
  ]);
  return {
    scope: selected,
    accounts: ledgerData.accounts,
    categories: ledgerData.categories,
    debts,
    obligations: obligationData.obligations,
    obligationChanges: obligationData.obligationChanges,
    occurrences: obligationData.occurrences,
    occurrencePage: { view: occurrenceView, offset: occurrenceOffset, limit: occurrenceLimit, total: obligationData.occurrenceTotal },
    movements: { items: ledgerMovements.items, total: ledgerMovements.total, offset, limit: 50 },
    planning: { ...planning, integrations, distribution },
    analysis,
    settings: settings.settings,
    dashboard,
    alerts: alertsData.alerts,
    alertThresholds: alertsData.thresholds,
  };
}

export async function runFinanceAction(database: Database, action: Action, actor: WorkshopActor) {
  if (action.action === "saveFinancialAlertThreshold") {
    try { return await runFinancialAlertsAction(database, action, actor); }
    catch (error) { if (error instanceof FinanceAlertsError) throw new FinanceError(error.message, error.status); throw error; }
  }
  if (action.action === "saveFinancialDistributionRules" || action.action === "applyFinancialDistribution") {
    try { return await runFinancialDistributionAction(database, action, actor); }
    catch (error) { if (error instanceof FinanceDistributionError) throw new FinanceError(error.message, error.status); throw error; }
  }
  if (action.action === "setFinancialSourceAccountMapping") {
    try { return await setFinancialSourceAccountMapping(database, action, actor); }
    catch (error) { if (error instanceof FinanceIntegrationError) throw new FinanceError(error.message, error.status); throw error; }
  }
  const planning = await runFinancialPlanningAction(database, action, actor);
  if (planning) return planning;
  if (action.action === "updateFinancialCategory" || action.action === "reorderFinancialCategories") {
    return runFinancialSettingsAction(database, action, actor);
  }
  switch (action.action) {
    case "createFinancialAccount": return createAccount(database, action, actor);
    case "createFinancialCategory": return createCategory(database, action, actor);
    case "createFinancialDebt": return createDebt(database, action, actor);
    case "configureFinancialDebtInterestMethod": return configureDebtInterestMethod(database, action, actor);
    case "configureFinancialDebtSecondMonthlyDay": return configureDebtSecondMonthlyDay(database, action, actor);
    case "configureFinancialDebtWeekInterval": return configureDebtWeekInterval(database, action, actor);
    case "configureFinancialDebtCustomIntervalDays": return configureDebtCustomIntervalDays(database, action, actor);
    case "createFinancialObligation": return createObligation(database, action, actor);
    case "updateFinancialObligation": return updateFinancialObligation(database, action, actor);
    case "rescheduleFinancialObligationOccurrence": return rescheduleFinancialObligationOccurrence(database, action, actor);
    case "cancelFinancialObligationOccurrence": return cancelFinancialObligationOccurrence(database, action, actor);
    case "recordFinancialMovement": return recordMovement(database, action, actor);
    case "recordFinancialDebtPayment": return recordDebtPayment(database, action, actor);
    case "settleFinancialDebt": return settleDebt(database, action, actor);
    case "changeFinancialDebtNextDueDate": return changeDebtNextDueDate(database, action, actor);
    case "payFinancialObligation": return payObligation(database, action, actor);
    case "reverseFinancialMovement": return reverseMovement(database, action, actor);
    default: throw new FinanceError("Operación financiera desconocida.", 400);
  }
}
