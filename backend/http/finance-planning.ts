import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import { readFinancialDebts } from "@/backend/http/finance-debts";

type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Currency = "MXN" | "USD";
type Action = Record<string, unknown>;
type PlanningCommitment = { kind: "obligation" | "debt"; id: number; name: string; due_on: string; amount_cents: number; unreserved_cents: number; weeks_remaining: number; weekly_cents: number };
type PlanningGoal = { fund_id: number; name: string; target_date: string | null; target_cents: number; balance_cents: number; remaining_cents: number; weeks_remaining: number; suggested_cents: number };

export class FinancePlanningError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "FinancePlanningError"; }
}

function requiredText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new FinancePlanningError(`${label} no es válido.`);
  return value.trim();
}

function selectedScope(value: unknown): Scope {
  if (value !== "business" && value !== "personal") throw new FinancePlanningError("Selecciona el área del negocio o personal.");
  return value;
}

function selectedCurrency(value: unknown): Currency {
  if (value !== "MXN" && value !== "USD") throw new FinancePlanningError("Selecciona MXN o USD.");
  return value;
}

function positiveId(value: unknown, label: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new FinancePlanningError(`${label} no es válido.`);
  return result;
}

function cents(value: unknown, label = "Importe"): number {
  const input = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(input)) throw new FinancePlanningError(`${label}: escribe un importe con hasta dos decimales.`);
  const result = Math.round(Number(input) * 100);
  if (!Number.isSafeInteger(result) || result < 1 || result > 2_000_000_000) throw new FinancePlanningError(`${label} fuera de rango.`);
  return result;
}

function validDate(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new FinancePlanningError(`${label} no es válida.`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new FinancePlanningError(`${label} no es válida.`);
  return value;
}

function key(value: unknown): string {
  const result = requiredText(value, "Clave de operación", 100);
  if (!/^[A-Za-z0-9-]{8,100}$/.test(result)) throw new FinancePlanningError("La clave de operación no es válida.");
  return result;
}

function dateTodayTijuana(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Tijuana", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function monthStart(date: string): string { return `${date.slice(0, 7)}-01`; }

function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function dateOnly(value: unknown): string | null {
  const date = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === "string" ? value.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function weeksUntil(dueOn: string, today: string): number {
  const days = Math.ceil((Date.parse(`${dueOn}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / 86_400_000);
  return Math.max(1, Math.ceil(Math.max(0, days) / 7));
}

function moneyDays(monthlyTargetCents: number, startsOn: string, asOf: string): number {
  let earned = 0;
  let cursor = new Date(`${startsOn.slice(0, 7)}-01T00:00:00Z`);
  const last = new Date(`${asOf.slice(0, 7)}-01T00:00:00Z`);
  while (cursor <= last) {
    const year = cursor.getUTCFullYear(), month = cursor.getUTCMonth();
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const firstDay = cursor.toISOString().slice(0, 7) === startsOn.slice(0, 7) ? Number(startsOn.slice(8, 10)) : 1;
    const lastDay = cursor.toISOString().slice(0, 7) === asOf.slice(0, 7) ? Number(asOf.slice(8, 10)) : daysInMonth;
    if (lastDay >= firstDay) earned += Math.round(monthlyTargetCents * (lastDay - firstDay + 1) / daysInMonth);
    cursor = new Date(Date.UTC(year, month + 1, 1));
  }
  return earned;
}

async function audit(client: PoolClient, actor: WorkshopActor, entity: string, id: number, action: string, detail: unknown, now: string) {
  await client.query("INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)",
    [`finance_${entity}`, id, action, JSON.stringify(detail), now, actor.id]);
}

function scopePermission(scope: Scope, write: boolean) {
  if (scope === "business") return write ? "finance.write" : "finance.read";
  return write ? "finance.personal.write" : "finance.personal.read";
}

function requirePermission(actor: WorkshopActor, scope: Scope, write = true) {
  const permission = scopePermission(scope, write);
  if (!actor.permissions.includes("*") && !actor.permissions.includes(permission)) throw new FinancePlanningError("Tu cuenta no tiene permiso para esta área financiera.", 403);
}

async function lockScopeAccounts(client: PoolClient, scope: Scope) {
  await client.query("SELECT id FROM financial_accounts WHERE scope=$1 AND active=1 ORDER BY id FOR UPDATE", [scope]);
}

export async function readFinancialPlanning(database: Database, selected: Scope, actor: WorkshopActor) {
  requirePermission(actor, selected, false);
  const today = dateTodayTijuana();
  const start = monthStart(today);
  const personalDebts = selected === "personal" ? await readFinancialDebts(database, selected) : [];
  const personalDebtCommitments = new Map<Currency, PlanningCommitment[]>();
  const personalDebtReasons = new Map<Currency, string[]>();
  if (selected === "personal") {
    const horizonEnd = addDays(today, 30);
    const debtRows = personalDebts as unknown as Array<{ id: number; name: string; status: string; currency: Currency; next_due_on: string | Date | null; projection: { available: boolean; reasons: string[]; installments: Array<{ due_on: string; amount_cents: number }> } }>;
    for (const debt of debtRows) {
      if (debt.status !== "active" || (debt.currency !== "MXN" && debt.currency !== "USD")) continue;
      const nextDueOn = dateOnly(debt.next_due_on);
      if (!nextDueOn || debt.projection?.available !== true || !Array.isArray(debt.projection?.installments)) {
        const reasons = personalDebtReasons.get(debt.currency) ?? [];
        reasons.push(`La deuda “${debt.name}” no tiene fecha o proyección confiable para evaluar sus vencimientos.${debt.projection?.reasons?.[0] ? ` ${debt.projection.reasons[0]}` : ""}`);
        personalDebtReasons.set(debt.currency, reasons);
        continue;
      }
      if (nextDueOn > horizonEnd) continue;
      const items = personalDebtCommitments.get(debt.currency) ?? [];
      for (const installment of debt.projection.installments) {
        const dueOn = dateOnly(installment.due_on);
        if (!dueOn || dueOn > horizonEnd) continue;
        items.push({ kind: "debt", id: Number(debt.id), name: String(debt.name), due_on: dueOn, amount_cents: Number(installment.amount_cents), unreserved_cents: 0, weeks_remaining: 0, weekly_cents: 0 });
      }
      personalDebtCommitments.set(debt.currency, items);
    }
  }
  const personalHorizonEnd = selected === "personal" ? addDays(today, 30) : today;
  const canReadPersonal=actor.permissions.includes("*")||actor.permissions.includes("finance.personal.read")||actor.permissions.includes("finance.personal.write");
  const { budgets, funds, salaryRows, salaryPayments, cash, reserves, obligations, transferAccounts, transfers } = await database.transaction(async client => {
    const budgets = await client.query(`SELECT b.id,b.name,b.scope,b.category_id,c.name AS category_name,b.currency,b.period_start,b.limit_cents,b.active,b.notes,
        COALESCE(SUM(CASE WHEN m.kind='expense' THEN -m.signed_amount_cents ELSE 0 END),0)::integer AS spent_cents
      FROM financial_budgets b LEFT JOIN financial_categories c ON c.id=b.category_id
      LEFT JOIN financial_movements m ON m.scope=b.scope AND (b.category_id IS NULL OR m.category_id=b.category_id) AND m.currency=b.currency AND m.business_date>=b.period_start AND m.business_date<(b.period_start+interval '1 month')
      WHERE b.scope=$1 AND b.period_start=$2 AND b.active=1 GROUP BY b.id,c.name ORDER BY b.name,b.id`, [selected,start]);
    const funds = await client.query(`SELECT f.id,f.name,f.scope,f.currency,f.target_cents,f.target_date,f.active,f.notes,
        COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents
      FROM financial_funds f LEFT JOIN financial_fund_movements m ON m.fund_id=f.id
      WHERE f.scope=$1 AND (f.active=1 OR m.id IS NOT NULL) GROUP BY f.id ORDER BY f.active DESC,f.name,f.id`, [selected]);
    const salaryRows = await client.query(`SELECT id,monthly_target_cents,starts_on::text AS starts_on,accrual_method,revision FROM financial_salary_settings WHERE active=1 AND $1='business' ORDER BY id DESC LIMIT 1`, [selected]);
    const salaryPayments = await client.query(`SELECT COALESCE(SUM(sp.amount_cents),0)::integer AS paid_cents FROM financial_salary_payments sp JOIN financial_salary_settings ss ON ss.id=sp.salary_setting_id WHERE sp.paid_at<=$1 AND ss.active=1 AND $2='business'`, [today,selected]);
    const cash = await client.query(`SELECT a.currency,COALESCE(SUM(m.signed_amount_cents),0)::integer AS cash_cents FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.scope=$1 AND a.active=1 GROUP BY a.currency`, [selected]);
    const reserves = await client.query(`SELECT f.currency,COALESCE(SUM(m.signed_amount_cents),0)::integer AS reserved_cents FROM financial_funds f LEFT JOIN financial_fund_movements m ON m.fund_id=f.id WHERE f.scope=$1 GROUP BY f.currency`, [selected]);
    const obligations = await client.query<{id:number;name:string;currency:Currency;due_on:string;amount_cents:number}>(`SELECT x.id,o.name,x.currency,x.due_on::text AS due_on,GREATEST(x.amount_cents-COALESCE(p.paid_cents,0),0)::integer AS amount_cents
      FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id
      LEFT JOIN (SELECT occurrence_id,SUM(amount_cents)::integer AS paid_cents FROM financial_obligation_payments GROUP BY occurrence_id) p ON p.occurrence_id=x.id
      WHERE o.scope=$1 AND o.active=1 AND x.status IN ('pending','partially_paid') AND x.due_on<=$2 ORDER BY x.due_on,x.id`, [selected,personalHorizonEnd]);
    const transferAccounts = await client.query(`SELECT a.id,a.name,a.scope,a.currency,COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.active=1 AND (a.scope=$1 OR ($1='business' AND $2)) GROUP BY a.id ORDER BY a.scope,a.name,a.id`,[selected,canReadPersonal]);
    const transfers = await client.query(`SELECT t.id,t.from_scope,t.to_scope,t.amount_cents,t.currency,t.transfer_date,t.purpose,t.description,fa.name AS from_account_name,ta.name AS to_account_name FROM financial_transfers t JOIN financial_accounts fa ON fa.id=t.from_account_id JOIN financial_accounts ta ON ta.id=t.to_account_id WHERE (t.from_scope=$1 OR t.to_scope=$1) AND (t.from_scope=t.to_scope OR $2) ORDER BY t.transfer_date DESC,t.id DESC LIMIT 30`,[selected,canReadPersonal]);
    return { budgets, funds, salaryRows, salaryPayments, cash, reserves, obligations, transferAccounts, transfers };
  });
  const salarySetting = salaryRows.rows[0];
  const accrued = selected === "business" && salarySetting ? moneyDays(Number(salarySetting.monthly_target_cents), String(salarySetting.starts_on).slice(0,10), today) : 0;
  const paid = selected === "business" ? Number(salaryPayments.rows[0]?.paid_cents ?? 0) : 0;
  const obligationRows = obligations.rows;
  const goalRows = selected === "personal" ? funds.rows as Array<{id:number;name:string;currency:Currency;target_cents:number|null;target_date:string|Date|null;active:number;balance_cents:number}> : [];
  const goalCurrencies = goalRows.filter(fund=>fund.active===1&&fund.target_cents!==null&&Number(fund.target_cents)>Number(fund.balance_cents)).map(fund=>fund.currency);
  const availabilityCurrencies = new Set([...cash.rows.map(row=>row.currency),...reserves.rows.map(row=>row.currency),...obligationRows.map(row=>row.currency),...personalDebtCommitments.keys(),...personalDebtReasons.keys(),...goalCurrencies]);
  const availabilityByCurrency=[...availabilityCurrencies].map(code=>{
    const cashBalance=Number(cash.rows.find(row=>row.currency===code)?.cash_cents??0),reserved=Number(reserves.rows.find(row=>row.currency===code)?.reserved_cents??0),currentObligations=obligationRows.filter(row=>row.currency===code).map(row=>({kind:"obligation" as const,id:Number(row.id),name:String(row.name),due_on:dateOnly(row.due_on)??today,amount_cents:Number(row.amount_cents),unreserved_cents:0,weeks_remaining:0,weekly_cents:0})),debtItems=selected === "personal" && (code === "MXN" || code === "USD") ? personalDebtCommitments.get(code) ?? [] : [];
    const commitments=[...currentObligations,...debtItems].sort((left,right)=>left.due_on.localeCompare(right.due_on)||left.kind.localeCompare(right.kind)||left.id-right.id);
    const obligationDue=currentObligations.reduce((sum,item)=>sum+item.amount_cents,0),committed=commitments.reduce((sum,item)=>sum+item.amount_cents,0),reasons=selected === "personal" && (code === "MXN" || code === "USD") ? personalDebtReasons.get(code) ?? [] : [];
    const commitmentReserve=selected === "personal" ? goalRows.filter(fund=>fund.currency===code&&fund.target_cents===null).reduce((sum,fund)=>sum+Number(fund.balance_cents),0) : reserved;
    let reserveRemaining=Math.max(0,commitmentReserve),weeklyNeed=0;
    const recommendationItems=commitments.map(item=>{
      const reserveApplied=Math.min(item.amount_cents,reserveRemaining);reserveRemaining-=reserveApplied;
      const unreserved=Math.max(0,item.amount_cents-reserveApplied),weeks=weeksUntil(item.due_on,today),weekly=Math.ceil(unreserved/weeks);
      weeklyNeed+=weekly;
      return{...item,unreserved_cents:unreserved,weeks_remaining:weeks,weekly_cents:weekly};
    });
    const unreservedCommitment=recommendationItems.reduce((sum,item)=>sum+item.unreserved_cents,0),ready=selected !== "personal" || reasons.length===0;
    const goalAvailable=selected === "personal" && ready ? Math.max(0,cashBalance-reserved-unreservedCommitment) : 0;
    let goalBudget=goalAvailable;
    const goals:PlanningGoal[]=selected === "personal" ? goalRows
      .filter(fund=>fund.active===1&&fund.currency===code&&fund.target_cents!==null&&Number(fund.target_cents)>Number(fund.balance_cents))
      .map(fund=>({fund,targetDate:dateOnly(fund.target_date)}))
      .sort((left,right)=>{
        if(left.targetDate===null&&right.targetDate!==null)return 1;
        if(left.targetDate!==null&&right.targetDate===null)return -1;
        return (left.targetDate??"").localeCompare(right.targetDate??"")||String(left.fund.name).localeCompare(String(right.fund.name))||Number(left.fund.id)-Number(right.fund.id);
      })
      .map(({fund,targetDate})=>{
        const target=Number(fund.target_cents),balance=Number(fund.balance_cents),remaining=Math.max(0,target-balance),weeks=weeksUntil(targetDate??personalHorizonEnd,today),weeklyNeed=Math.ceil(remaining/weeks),suggested=ready?Math.min(weeklyNeed,goalBudget):0;
        goalBudget-=suggested;
        return{fund_id:Number(fund.id),name:String(fund.name),target_date:targetDate,target_cents:target,balance_cents:balance,remaining_cents:remaining,weeks_remaining:weeks,suggested_cents:suggested};
      }) : [];
    const recommendation=selected === "personal"?{horizon_end:personalHorizonEnd,ready,reasons,items:recommendationItems,committed_cents:committed,unreserved_cents:unreservedCommitment,weekly_cents:ready?weeklyNeed:0,goals,goal_available_cents:goalAvailable}:null;
    return{currency:code,cash_cents:cashBalance,reserved_cents:reserved,obligation_due_cents:obligationDue,free_now_cents:cashBalance-reserved,recommended_free_cents:selected === "personal"?Math.max(0,cashBalance-reserved-unreservedCommitment):cashBalance-reserved-committed,recommendation};
  });
  return {
    today,
    budgets: budgets.rows.map((budget) => ({ ...budget, remaining_cents: Math.max(0,Number(budget.limit_cents)-Number(budget.spent_cents)), percent_used: Math.round(Number(budget.spent_cents)*100/Number(budget.limit_cents)) })),
    funds: funds.rows,
    transferAccounts: transferAccounts.rows,
    transfers: transfers.rows,
    salary: salarySetting ? { ...salarySetting, accrued_cents: accrued, paid_cents: paid, pending_cents: Math.max(0,accrued-paid), enabled: true } : { enabled: false, accrued_cents: 0, paid_cents: 0, pending_cents: 0 },
    availability: { by_currency: availabilityByCurrency },
  };
}

async function createBudget(database: Database, action: Action, actor: WorkshopActor) {
  const selected = selectedScope(action.scope); requirePermission(actor,selected);
  const name = requiredText(action.name,"Nombre del presupuesto",120), code=selectedCurrency(action.currency);
  const limit=cents(action.limit,"Límite mensual"), period=validDate(action.periodStart,"Mes") ;
  if (!period.endsWith("-01")) throw new FinancePlanningError("El presupuesto debe comenzar el primer día del mes.");
  const categoryId=action.categoryId?positiveId(action.categoryId,"Categoría"):null;
  const notes=typeof action.notes==="string"?action.notes.trim().slice(0,1000):"",now=new Date().toISOString();
  return database.transaction(async client=>{
    if(categoryId){const category=await client.query("SELECT id FROM financial_categories WHERE id=$1 AND (scope=$2 OR scope='both') AND kind='expense' AND active=1",[categoryId,selected]);if(!category.rowCount)throw new FinancePlanningError("Elige una categoría de gasto activa para esta área.",409);}
    const result=await client.query<{id:number}>(`INSERT INTO financial_budgets(name,scope,category_id,currency,period_start,limit_cents,notes,created_at,updated_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9) RETURNING id`,[name,selected,categoryId,code,period,limit,notes,now,actor.id]);
    const id=Number(result.rows[0].id);await audit(client,actor,"budget",id,"created",{name,scope:selected,currency:code,periodStart:period,limitCents:limit,categoryId},now);return{id};
  });
}

async function createFund(database: Database, action: Action, actor: WorkshopActor) {
  const selected=selectedScope(action.scope);requirePermission(actor,selected);
  const name=requiredText(action.name,"Nombre del fondo",120),code=selectedCurrency(action.currency);
  const target=action.target===""||action.target===undefined?null:cents(action.target,"Meta del fondo");
  const targetDate=action.targetDate?validDate(action.targetDate,"Fecha objetivo"):null;
  const notes=typeof action.notes==="string"?action.notes.trim().slice(0,1000):"",now=new Date().toISOString();
  return database.transaction(async client=>{
    const result=await client.query<{id:number}>(`INSERT INTO financial_funds(name,scope,currency,target_cents,target_date,notes,created_at,updated_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8) RETURNING id`,[name,selected,code,target,targetDate,notes,now,actor.id]);
    const id=Number(result.rows[0].id);await audit(client,actor,"fund",id,"created",{name,scope:selected,currency:code,targetCents:target,targetDate},now);return{id};
  });
}

async function moveFund(database: Database, action: Action, actor: WorkshopActor) {
  const selected=selectedScope(action.scope);requirePermission(actor,selected);const operation=requiredText(action.operation,"Operación",30),requestKey=key(action.requestKey),fundId=positiveId(action.fundId,"Fondo"),amount=cents(action.amount),businessDate=validDate(action.businessDate,"Fecha"),description=requiredText(action.description,"Concepto",240),now=new Date().toISOString();
  if(!["contribute","release"].includes(operation))throw new FinancePlanningError("Elige agregar o liberar dinero del apartado.");
  return database.transaction(async client=>{
    const prior=await client.query<{id:number;fund_id:number;signed_amount_cents:number;business_date:string;description:string}>("SELECT id,fund_id,signed_amount_cents,business_date::text AS business_date,description FROM financial_fund_movements WHERE request_key=$1",[requestKey]);
    const signed=operation==="contribute"?amount:-amount;
    if(prior.rowCount){const row=prior.rows[0];if(Number(row.fund_id)!==fundId||Number(row.signed_amount_cents)!==signed||String(row.business_date).slice(0,10)!==businessDate||row.description!==description)throw new FinancePlanningError("La clave ya se usó con otros datos.",409);return{id:Number(row.id),repeated:true};}
    const fund=await client.query<{scope:Scope;currency:Currency;active:number}>("SELECT scope,currency,active FROM financial_funds WHERE id=$1 FOR UPDATE",[fundId]);
    if(!fund.rowCount||fund.rows[0].scope!==selected||!fund.rows[0].active)throw new FinancePlanningError("El fondo no está activo en esta área.",409);
    if(operation==="contribute"){
      await lockScopeAccounts(client,selected);
      const balances=await client.query<{cash:number;reserved:number}>(`SELECT COALESCE((SELECT SUM(m.signed_amount_cents) FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.scope=$1 AND a.active=1 AND a.currency=$2),0)::integer AS cash,COALESCE((SELECT SUM(fm.signed_amount_cents) FROM financial_funds f LEFT JOIN financial_fund_movements fm ON fm.fund_id=f.id WHERE f.scope=$1 AND f.currency=$2),0)::integer AS reserved`,[selected,fund.rows[0].currency]);
      if(amount>Number(balances.rows[0].cash)-Number(balances.rows[0].reserved))throw new FinancePlanningError("El apartado supera el efectivo disponible en esa moneda después de reservas.",409);
    }else{
      const current=await client.query<{balance:number}>("SELECT COALESCE(SUM(signed_amount_cents),0)::integer AS balance FROM financial_fund_movements WHERE fund_id=$1",[fundId]);
      if(amount>Number(current.rows[0].balance))throw new FinancePlanningError("No puedes liberar más de lo reservado en ese fondo.",409);
    }
    const result=await client.query<{id:number}>(`INSERT INTO financial_fund_movements(request_key,fund_id,kind,signed_amount_cents,business_date,description,created_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[requestKey,fundId,operation==="contribute"?"contribution":"release",signed,businessDate,description,now,actor.id]);
    const id=Number(result.rows[0].id);await audit(client,actor,"fund_movement",id,operation,{fundId,amountCents:amount,businessDate},now);return{id,repeated:false};
  });
}

async function transferFunds(database: Database, action: Action, actor: WorkshopActor) {
  const fromScope=selectedScope(action.scope),toScope=selectedScope(action.toScope),requestKey=key(action.requestKey),fromAccountId=positiveId(action.fromAccountId,"Cuenta de origen"),toAccountId=positiveId(action.toAccountId,"Cuenta de destino"),amount=cents(action.amount),transferDate=validDate(action.transferDate,"Fecha de transferencia"),purpose=requiredText(action.purpose,"Motivo",30),description=requiredText(action.description,"Concepto",240),now=new Date().toISOString();
  if(requestKey.length>96)throw new FinancePlanningError("La clave de transferencia es demasiado larga.");
  requirePermission(actor,fromScope);
  if(fromScope!==toScope){requirePermission(actor,toScope);if(fromScope!=="business"||toScope!=="personal"||!["salary","owner_withdrawal"].includes(purpose))throw new FinancePlanningError("Solo se permite transferir del negocio a finanzas personales con un motivo explícito.",409);}
  else if(!["internal","other"].includes(purpose))throw new FinancePlanningError("Elige transferencia interna u otro motivo.");
  if(fromAccountId===toAccountId)throw new FinancePlanningError("Elige cuentas distintas.");
  return database.transaction(async client=>{
    const prior=await client.query<{id:number;from_account_id:number;to_account_id:number;amount_cents:number;purpose:string;from_scope:Scope;to_scope:Scope;currency:Currency;transfer_date:string;description:string}>("SELECT id,from_account_id,to_account_id,amount_cents,purpose,from_scope,to_scope,currency,transfer_date::text AS transfer_date,description FROM financial_transfers WHERE request_key=$1",[requestKey]);
    if(prior.rowCount){const row=prior.rows[0];if(Number(row.from_account_id)!==fromAccountId||Number(row.to_account_id)!==toAccountId||Number(row.amount_cents)!==amount||row.purpose!==purpose||row.from_scope!==fromScope||row.to_scope!==toScope||row.transfer_date!==transferDate||row.description!==description)throw new FinancePlanningError("La clave ya se usó con otros datos.",409);return{id:Number(row.id),repeated:true};}
    await lockScopeAccounts(client,fromScope);if(toScope!==fromScope)await lockScopeAccounts(client,toScope);
    const result=await client.query<{id:number;currency:Currency}>("SELECT id,currency FROM financial_accounts WHERE id=ANY($1::integer[]) AND active=1 ORDER BY id FOR UPDATE",[[fromAccountId,toAccountId]]);
    const from=result.rows.find(row=>Number(row.id)===fromAccountId),to=result.rows.find(row=>Number(row.id)===toAccountId);
    if(!from||!to||from.currency!==to.currency)throw new FinancePlanningError("Las dos cuentas deben estar activas y usar la misma moneda.",409);
    const fromMeta=await client.query<{scope:Scope;balance_cents:number}>("SELECT a.scope,COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.id=$1 GROUP BY a.id",[fromAccountId]),toMeta=await client.query<{scope:Scope}>("SELECT scope FROM financial_accounts WHERE id=$1",[toAccountId]);
    if(fromMeta.rows[0]?.scope!==fromScope||toMeta.rows[0]?.scope!==toScope)throw new FinancePlanningError("Las cuentas no corresponden a las áreas seleccionadas.",409);
    if(Number(fromMeta.rows[0]?.balance_cents??0)<amount)throw new FinancePlanningError("La cuenta de origen no tiene saldo suficiente para esta transferencia.",409);
    if(fromScope==="business"&&toScope==="personal"){
      const totals=await client.query<{cash_cents:number;reserved_cents:number}>(`SELECT COALESCE((SELECT SUM(m.signed_amount_cents) FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id WHERE a.scope='business' AND a.active=1 AND a.currency=$1),0)::integer AS cash_cents,COALESCE((SELECT SUM(fm.signed_amount_cents) FROM financial_funds f LEFT JOIN financial_fund_movements fm ON fm.fund_id=f.id WHERE f.scope='business' AND f.currency=$1),0)::integer AS reserved_cents`,[from.currency]);
      if(Number(totals.rows[0].cash_cents)-amount<Number(totals.rows[0].reserved_cents))throw new FinancePlanningError("La transferencia dejaría sin respaldo dinero reservado en apartados.",409);
    }
    if(purpose==="salary"){
      const setting=await client.query<{id:number;monthly_target_cents:number;starts_on:string}>("SELECT id,monthly_target_cents,starts_on::text AS starts_on FROM financial_salary_settings WHERE active=1 FOR UPDATE");
      if(!setting.rowCount)throw new FinancePlanningError("Configura el sueldo acumulativo antes de registrar un pago.",409);
      const accrued=moneyDays(Number(setting.rows[0].monthly_target_cents),String(setting.rows[0].starts_on).slice(0,10),transferDate);
      const paid=await client.query<{paid:number}>("SELECT COALESCE(SUM(amount_cents),0)::integer AS paid FROM financial_salary_payments WHERE salary_setting_id=$1 AND paid_at<=$2",[setting.rows[0].id,transferDate]);
      if(amount>accrued-Number(paid.rows[0].paid))throw new FinancePlanningError("El pago supera el sueldo acumulado disponible a esa fecha.",409);
    }
    const outKind=purpose==="salary"?"salary_payment":purpose==="owner_withdrawal"?"owner_withdrawal":"transfer_out";
    const out=await client.query<{id:number}>(`INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,business_date,occurred_at,description,reference,created_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$8,$11) RETURNING id`,[`${requestKey}-out`,fromScope,fromAccountId,outKind,-amount,from.currency,transferDate,now,description,requestKey,actor.id]);
    const inKind=toScope==="personal"?"transfer_in":"transfer_in";
    const incoming=await client.query<{id:number}>(`INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,business_date,occurred_at,description,reference,created_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$8,$11) RETURNING id`,[`${requestKey}-in`,toScope,toAccountId,inKind,amount,to.currency,transferDate,now,description,requestKey,actor.id]);
    const transfer=await client.query<{id:number}>(`INSERT INTO financial_transfers(request_key,from_account_id,to_account_id,from_scope,to_scope,amount_cents,currency,transfer_date,purpose,description,out_movement_id,in_movement_id,created_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,[requestKey,fromAccountId,toAccountId,fromScope,toScope,amount,from.currency,transferDate,purpose,description,out.rows[0].id,incoming.rows[0].id,now,actor.id]);
    const transferId=Number(transfer.rows[0].id);
    if(purpose==="salary"){
      const setting=await client.query<{id:number}>("SELECT id FROM financial_salary_settings WHERE active=1 FOR UPDATE");
      if(!setting.rowCount)throw new FinancePlanningError("Configura el sueldo acumulativo antes de registrar un pago.",409);
      await client.query("INSERT INTO financial_salary_payments(request_key,transfer_id,salary_setting_id,amount_cents,paid_at,created_at,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7)",[requestKey,transferId,setting.rows[0].id,amount,transferDate,now,actor.id]);
    }
    await audit(client,actor,"transfer",transferId,"created",{fromScope,toScope,fromAccountId,toAccountId,amountCents:amount,currency:from.currency,purpose,transferDate},now);
    return{id:transferId,outMovementId:Number(out.rows[0].id),inMovementId:Number(incoming.rows[0].id),repeated:false};
  });
}

async function saveSalarySettings(database: Database, action: Action, actor: WorkshopActor) {
  requirePermission(actor,"business");
  const target=cents(action.monthlyTarget,"Meta mensual del sueldo"),startsOn=validDate(action.startsOn,"Fecha de inicio"),now=new Date().toISOString();
  return database.transaction(async client=>{
    const current=await client.query<{id:number;starts_on:string;monthly_target_cents:number}>("SELECT id,starts_on,monthly_target_cents FROM financial_salary_settings WHERE active=1 FOR UPDATE");
    if(current.rowCount&&String(current.rows[0].starts_on).slice(0,10)===startsOn&&Number(current.rows[0].monthly_target_cents)===target)return{id:Number(current.rows[0].id),repeated:true};
    if(current.rowCount){
      const priorPayments=await client.query<{count:number}>("SELECT COUNT(*)::integer AS count FROM financial_salary_payments WHERE salary_setting_id=$1",[current.rows[0].id]);
      if(Number(priorPayments.rows[0].count)>0)throw new FinancePlanningError("No se puede reemplazar esta meta después de haber registrado pagos. Conserva la configuración y solicita un ajuste de sueldo en una etapa posterior.",409);
      await client.query("UPDATE financial_salary_settings SET active=0,revision=revision+1,updated_at=$1 WHERE id=$2",[now,current.rows[0].id]);
    }
    const result=await client.query<{id:number}>(`INSERT INTO financial_salary_settings(monthly_target_cents,starts_on,accrual_method,created_at,updated_at,created_by_user_id) VALUES($1,$2,'calendar_days',$3,$3,$4) RETURNING id`,[target,startsOn,now,actor.id]);
    const id=Number(result.rows[0].id);await audit(client,actor,"salary_setting",id,"configured",{monthlyTargetCents:target,startsOn,method:"calendar_days"},now);return{id,repeated:false};
  });
}

export async function runFinancialPlanningAction(database: Database, action: Action, actor: WorkshopActor) {
  switch(action.action){
    case "createFinancialBudget": return createBudget(database,action,actor);
    case "createFinancialFund": return createFund(database,action,actor);
    case "moveFinancialFund": return moveFund(database,action,actor);
    case "transferFinancialFunds": return transferFunds(database,action,actor);
    case "saveFinancialSalarySettings": return saveSalarySettings(database,action,actor);
    default: return null;
  }
}
