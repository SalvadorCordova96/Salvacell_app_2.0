import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import type { PoolClient } from "pg";
import {
  FinanceError, amountCents, audit, currency, date, frequencies, nowString,
  positiveId, requestKey, scope, text,
} from "@/backend/http/finance-common";

type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Currency = "MXN" | "USD";
type Row = Record<string, unknown>;
type Action = Record<string, unknown>;

export async function readFinancialObligations(database: Database, selected: Scope, today: string, occurrenceOffset: number, occurrenceView: "all" | "open" | "history", occurrenceLimit: number) {
  const obligations = await database.prepare(`SELECT o.id,o.name,o.scope,o.category_id,o.amount_cents,o.currency,o.frequency,o.custom_interval_days,o.second_monthly_day,o.next_due_on::text AS next_due_on,o.active,o.notes,o.revision,o.priority,c.name AS category_name
    FROM financial_obligations o LEFT JOIN financial_categories c ON c.id=o.category_id
    WHERE o.scope=? ORDER BY o.active DESC,o.priority ASC,o.next_due_on,o.id DESC`).bind(selected).all();
  const occurrenceFilter = occurrenceView === "open" ? "x.status IN ('pending','partially_paid')"
    : occurrenceView === "history" ? "x.status IN ('paid','cancelled','rescheduled')" : "TRUE";
  const occurrences = await database.prepare(`SELECT x.id,x.obligation_id,x.due_on::text AS due_on,x.amount_cents,x.currency,x.status,o.name AS obligation_name,
      COALESCE(p.paid_cents,0)::integer AS paid_cents,GREATEST(x.amount_cents-COALESCE(p.paid_cents,0),0)::integer AS outstanding_cents,
      (SELECT c.related_occurrence_id FROM financial_obligation_changes c WHERE c.occurrence_id=x.id AND c.change_type='rescheduled' ORDER BY c.id DESC LIMIT 1) AS rescheduled_to
    FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id
    LEFT JOIN (SELECT occurrence_id,SUM(amount_cents)::integer AS paid_cents FROM financial_obligation_payments GROUP BY occurrence_id) p ON p.occurrence_id=x.id
    WHERE o.scope=? AND ${occurrenceFilter}
    ORDER BY CASE WHEN ?='open' AND x.due_on >= ? THEN 0 ELSE 1 END,
      CASE WHEN ?='open' AND x.due_on >= ? THEN x.due_on END ASC NULLS LAST,
      x.due_on DESC,x.id DESC LIMIT ? OFFSET ?`).bind(selected, occurrenceView, today, occurrenceView, today, occurrenceLimit, occurrenceOffset).all();
  const occurrenceCount = await database.prepare(`SELECT COUNT(*)::integer AS total FROM financial_obligation_occurrences x
    JOIN financial_obligations o ON o.id=x.obligation_id WHERE o.scope=? AND ${occurrenceFilter}`).bind(selected).first() as Row | null;
  const obligationChanges = await database.prepare(`SELECT c.id,c.obligation_id,c.occurrence_id,c.related_occurrence_id,c.change_type,c.apply_to,c.previous_snapshot,c.new_snapshot,c.reason,c.actor_name,c.changed_at
    FROM financial_obligation_changes c JOIN financial_obligations o ON o.id=c.obligation_id
    WHERE o.scope=? ORDER BY c.id DESC LIMIT 200`).bind(selected).all();
  return { obligations: obligations.results, occurrences: occurrences.results, occurrenceTotal: Number(occurrenceCount?.total ?? 0), obligationChanges: obligationChanges.results };
}

function nextOccurrenceDate(current: string, frequency: string, intervalDays: number | null, secondMonthlyDay: number | null, firstMonthlyDay: number): string | null {
  const dateValue = new Date(`${current}T00:00:00.000Z`);
  if (frequency === "once") return null;
  if (frequency === "daily") dateValue.setUTCDate(dateValue.getUTCDate() + 1);
  else if (frequency === "weekly") dateValue.setUTCDate(dateValue.getUTCDate() + 7);
  else if (frequency === "every_n_weeks" || frequency === "custom") dateValue.setUTCDate(dateValue.getUTCDate() + Number(intervalDays));
  else if (frequency === "every_15_days") dateValue.setUTCDate(dateValue.getUTCDate() + 15);
  else if (frequency === "twice_monthly") {
    const secondDay = Number(secondMonthlyDay);
    for (let monthOffset = 0; monthOffset <= 1; monthOffset += 1) {
      const year = dateValue.getUTCFullYear(), month = dateValue.getUTCMonth() + monthOffset;
      const targetYear = year + Math.floor(month / 12), targetMonth = month % 12;
      const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
      const candidates = [...new Set([Math.min(firstMonthlyDay, lastDay), Math.min(secondDay, lastDay)])].sort((left, right) => left - right);
      const nextDay = candidates.find((candidate) => Date.UTC(targetYear, targetMonth, candidate) > Date.UTC(dateValue.getUTCFullYear(), dateValue.getUTCMonth(), dateValue.getUTCDate()));
      if (nextDay !== undefined) {
        dateValue.setUTCDate(1);
        dateValue.setUTCFullYear(targetYear, targetMonth, 1);
        dateValue.setUTCDate(nextDay);
        break;
      }
    }
  } else {
    const months = frequency === "monthly" ? 1 : frequency === "bimonthly" ? 2 : frequency === "quarterly" ? 3 : frequency === "annual" ? 12 : 0;
    if (!months) return null;
    const day = firstMonthlyDay, year = dateValue.getUTCFullYear(), month = dateValue.getUTCMonth() + months;
    const targetYear = year + Math.floor(month / 12), targetMonth = month % 12;
    dateValue.setUTCDate(1);
    dateValue.setUTCFullYear(targetYear, targetMonth, 1);
    dateValue.setUTCDate(Math.min(day, new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()));
  }
  return dateValue.toISOString().slice(0, 10);
}

function obligationSchedule(start: string, frequency: string, intervalDays: number | null, secondMonthlyDay: number | null): string[] {
  const dueDates = [start];
  const firstMonthlyDay = Number(start.slice(8, 10));
  const lastDay = new Date(`${start}T00:00:00.000Z`);
  lastDay.setUTCFullYear(lastDay.getUTCFullYear() + 1);
  const limit = lastDay.toISOString().slice(0, 10);
  for (let index = 0; index < 20_000; index += 1) {
    const next = nextOccurrenceDate(dueDates.at(-1)!, frequency, intervalDays, secondMonthlyDay, firstMonthlyDay);
    if (!next || next <= dueDates.at(-1)! || next > limit) break;
    dueDates.push(next);
  }
  return dueDates;
}

export async function materializeRecurringObligations(database: Database, selected: Scope, today: string): Promise<void> {
  const limitDate = new Date(`${today}T00:00:00.000Z`);
  limitDate.setUTCFullYear(limitDate.getUTCFullYear() + 1);
  const limit = limitDate.toISOString().slice(0, 10);
  await database.transaction(async (client) => {
    const obligations = await client.query<{
      id: number; amount_cents: number; currency: Currency; frequency: string;
      custom_interval_days: number | null; second_monthly_day: number | null; next_due_on: string;
    }>(`SELECT id,amount_cents,currency,frequency,custom_interval_days,second_monthly_day,next_due_on::text AS next_due_on
      FROM financial_obligations WHERE scope=$1 AND active=1 AND frequency<>'once' ORDER BY id FOR UPDATE`, [selected]);
    const now = nowString();
    for (const obligation of obligations.rows) {
      const existing = await client.query<{ first_due_on: string | null; last_due_on: string | null }>(
        `SELECT MIN(due_on)::text AS first_due_on,MAX(due_on)::text AS last_due_on
         FROM financial_obligation_occurrences WHERE obligation_id=$1`, [obligation.id]);
      const anchor = existing.rows[0]?.first_due_on || obligation.next_due_on;
      let current = existing.rows[0]?.last_due_on || anchor;
      const anchorDay = Number(anchor.slice(8, 10));
      const futureDates: string[] = [];
      for (let index = 0; index < 20_000; index += 1) {
        const next = nextOccurrenceDate(current, obligation.frequency, obligation.custom_interval_days, obligation.second_monthly_day, anchorDay);
        if (!next || next <= current || next > limit) break;
        futureDates.push(next);
        current = next;
      }
      if (futureDates.length) {
        await client.query(`INSERT INTO financial_obligation_occurrences(obligation_id,due_on,amount_cents,currency,created_at,updated_at)
          SELECT $1,due_on,$2,$3,$4,$4 FROM unnest($5::date[]) AS dates(due_on)
          ON CONFLICT(obligation_id,due_on) DO NOTHING`, [obligation.id, obligation.amount_cents, obligation.currency, now, futureDates]);
      }
    }
  });
}

export async function createObligation(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), name = text(action.name, "Nombre de obligación", 160, true);
  const amount = amountCents(action.amount), code = currency(action.currency);
  const frequency = text(action.frequency, "Frecuencia", 30, true);
  if (!(new Set(["once", ...frequencies])).has(frequency)) throw new FinanceError("La frecuencia no es válida.");
  let customDays = action.customIntervalDays === undefined || action.customIntervalDays === "" ? null : Number(action.customIntervalDays);
  if (frequency === "every_n_weeks" && customDays !== null) {
    if (!Number.isSafeInteger(customDays) || customDays < 1 || customDays > 520) throw new FinanceError("Indica un intervalo de entre 1 y 520 semanas.");
    customDays *= 7;
  }
  if (customDays !== null && (!Number.isSafeInteger(customDays) || customDays < 1 || customDays > 3650)) throw new FinanceError("El intervalo personalizado no es válido.");
  if (["custom", "every_n_weeks"].includes(frequency) && customDays === null) throw new FinanceError(frequency === "every_n_weeks" ? "Indica cuántos días hay entre vencimientos." : "Indica cuántos días hay entre vencimientos.");
  const secondMonthlyDay = action.secondMonthlyDay === undefined || action.secondMonthlyDay === "" ? null : Number(action.secondMonthlyDay);
  if (frequency === "twice_monthly" && (secondMonthlyDay === null || !Number.isSafeInteger(secondMonthlyDay) || secondMonthlyDay < 1 || secondMonthlyDay > 31)) throw new FinanceError("Indica la segunda fecha del mes para esta obligación.");
  const dueOn = date(action.nextDueOn, "Próximo vencimiento"), notes = text(action.notes ?? "", "Notas", 1000);
  if (frequency === "twice_monthly" && Number(dueOn.slice(8, 10)) >= Number(secondMonthlyDay)) throw new FinanceError("La primera fecha debe ser anterior a la segunda fecha del mes.");
  const categoryId = action.categoryId ? positiveId(action.categoryId, "Categoría") : null;
  const now = nowString();
  return database.transaction(async (client) => {
    if (categoryId) {
      const category = await client.query("SELECT id FROM financial_categories WHERE id=$1 AND (scope=$2 OR scope='both') AND kind IN ('obligation','expense') AND active=1", [categoryId, selected]);
      if (!category.rowCount) throw new FinanceError("La categoría no corresponde a esta área o ya no está activa.", 409);
    }
    const result = await client.query<{ id: number }>(`INSERT INTO financial_obligations(name,scope,category_id,amount_cents,currency,frequency,custom_interval_days,second_monthly_day,next_due_on,notes,created_at,updated_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12) RETURNING id`, [name, selected, categoryId, amount, code, frequency, customDays, secondMonthlyDay, dueOn, notes, now, actor.id]);
    const id = Number(result.rows[0].id);
    for (const scheduledDate of obligationSchedule(dueOn, frequency, customDays, secondMonthlyDay)) {
      await client.query(`INSERT INTO financial_obligation_occurrences(obligation_id,due_on,amount_cents,currency,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5) ON CONFLICT(obligation_id,due_on) DO NOTHING`, [id, scheduledDate, amount, code, now]);
    }
    await audit(client, actor.id, "obligation", id, "created", { name, scope: selected, amountCents: amount, currency: code, nextDueOn: dueOn, frequency, scheduledOccurrences: obligationSchedule(dueOn, frequency, customDays, secondMonthlyDay).length }, now);
    return { id };
  });
}

type ObligationConfig = {
  id: number; name: string; scope: Scope; category_id: number | null; amount_cents: number; currency: Currency;
  frequency: string; custom_interval_days: number | null; second_monthly_day: number | null;
  next_due_on: string; notes: string; revision: number; priority: number;
};

function parsePriority(value: unknown): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1 || result > 5) throw new FinanceError("La prioridad debe estar entre 1 y 5.");
  return result;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function expectedRevision(value: unknown): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new FinanceError("La revisión de la obligación no es válida.");
  return result;
}

function hasOwn(value: object, key: string): boolean { return Object.prototype.hasOwnProperty.call(value, key); }

function normalizeUpdate(action: Action, selected: Scope) {
  const applyTo = action.applyTo;
  if (applyTo !== "occurrence" && applyTo !== "future") throw new FinanceError("Selecciona si deseas cambiar solo este vencimiento o los futuros.");
  const id = positiveId(action.id, "Obligación"), revision = expectedRevision(action.expectedRevision);
  const key = requestKey(action.requestKey), occurrenceId = positiveId(action.occurrenceId, "Vencimiento");
  const allowedFields = applyTo === "occurrence"
    ? ["amount", "currency", "nextDueOn"]
    : ["name", "amount", "currency", "categoryId", "frequency", "customIntervalDays", "secondMonthlyDay", "nextDueOn", "notes", "priority"];
  const allEditableFields = ["name", "amount", "currency", "categoryId", "frequency", "customIntervalDays", "secondMonthlyDay", "nextDueOn", "notes", "priority"];
  if (allEditableFields.some((field) => hasOwn(action, field) && !allowedFields.includes(field))) {
    throw new FinanceError("Ese campo no se puede cambiar para el alcance seleccionado.");
  }
  const fields: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (!hasOwn(action, field)) continue;
    if (field === "name") fields.name = text(action.name, "Nombre de obligación", 160, true);
    else if (field === "amount") fields.amount_cents = amountCents(action.amount);
    else if (field === "currency") fields.currency = currency(action.currency);
    else if (field === "categoryId") fields.category_id = action.categoryId === null || action.categoryId === "" ? null : positiveId(action.categoryId, "Categoría");
    else if (field === "frequency") {
      const frequency = text(action.frequency, "Frecuencia", 30, true);
      if (frequency !== "once" && !frequencies.has(frequency)) throw new FinanceError("La frecuencia no es válida.");
      fields.frequency = frequency;
    } else if (field === "customIntervalDays") fields.custom_interval_days = action.customIntervalDays === null || action.customIntervalDays === "" ? null : Number(action.customIntervalDays);
    else if (field === "secondMonthlyDay") fields.second_monthly_day = action.secondMonthlyDay === null || action.secondMonthlyDay === "" ? null : Number(action.secondMonthlyDay);
    else if (field === "nextDueOn") fields.next_due_on = date(action.nextDueOn, "Próximo vencimiento");
    else if (field === "notes") fields.notes = text(action.notes, "Notas", 1000);
    else if (field === "priority") fields.priority = parsePriority(action.priority);
  }
  if (!Object.keys(fields).length) throw new FinanceError("Indica al menos un cambio.");
  const payload = { action: "updateFinancialObligation", scope: selected, id, expectedRevision: revision, requestKey: key, applyTo, occurrenceId, fields };
  return { id, revision, key, occurrenceId, applyTo, fields, payload };
}

async function storedChange(client: PoolClient, key: string, payload: unknown) {
  const result = await client.query<{ request_payload: unknown; result: unknown }>(
    "SELECT request_payload,result FROM financial_obligation_changes WHERE request_key=$1", [key]);
  const row = result.rows[0];
  if (!row) return null;
  if (canonicalJson(row.request_payload) !== canonicalJson(payload)) throw new FinanceError("La clave de operación ya se usó con otros datos.", 409);
  return row.result as Record<string, unknown>;
}

async function insertChange(client: PoolClient, values: {
  obligationId: number; occurrenceId?: number | null; relatedOccurrenceId?: number | null; key: string;
  changeType: string; applyTo?: string | null; previous: unknown; next: unknown; payload: unknown;
  result: unknown; reason?: string; actor: WorkshopActor; now: string;
}) {
  await client.query(`INSERT INTO financial_obligation_changes(obligation_id,occurrence_id,related_occurrence_id,request_key,change_type,apply_to,previous_snapshot,new_snapshot,request_payload,result,reason,actor_name,changed_by_user_id,changed_at)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14)`, [
    values.obligationId, values.occurrenceId ?? null, values.relatedOccurrenceId ?? null, values.key, values.changeType,
    values.applyTo ?? null, JSON.stringify(values.previous), JSON.stringify(values.next), JSON.stringify(values.payload),
    JSON.stringify(values.result), values.reason ?? "", values.actor.displayName || values.actor.username, values.actor.id, values.now,
  ]);
}

function scheduleValues(config: {
  frequency: string; custom_interval_days: number | null; second_monthly_day: number | null;
}, anchor: string) {
  const dates = obligationSchedule(anchor, config.frequency, config.custom_interval_days, config.second_monthly_day);
  if (config.frequency === "twice_monthly" && Number(anchor.slice(8, 10)) >= Number(config.second_monthly_day)) {
    throw new FinanceError("La primera fecha debe ser anterior a la segunda fecha del mes.");
  }
  if (["custom", "every_n_weeks"].includes(config.frequency)
      && (!Number.isSafeInteger(config.custom_interval_days) || Number(config.custom_interval_days) < 1
        || Number(config.custom_interval_days) > (config.frequency === "every_n_weeks" ? 3640 : 3650))) {
    throw new FinanceError("El intervalo entre vencimientos no es válido.");
  }
  if (["custom", "every_n_weeks"].includes(config.frequency) && config.custom_interval_days === null) {
    throw new FinanceError("Indica el intervalo entre vencimientos.");
  }
  if (config.frequency === "twice_monthly" && (!Number.isSafeInteger(config.second_monthly_day) || Number(config.second_monthly_day) < 1 || Number(config.second_monthly_day) > 31)) {
    throw new FinanceError("Indica la segunda fecha del mes para esta obligación.");
  }
  return dates;
}

export async function updateFinancialObligation(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), normalized = normalizeUpdate(action, selected), now = nowString();
  return database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [normalized.key]);
    const repeated = await storedChange(client, normalized.key, normalized.payload);
    if (repeated) return { ...repeated, repeated: true };
    const result = await client.query<ObligationConfig>(`SELECT id,name,scope,category_id,amount_cents,currency,frequency,custom_interval_days,second_monthly_day,next_due_on::text AS next_due_on,notes,revision,priority
      FROM financial_obligations WHERE id=$1 AND scope=$2 FOR UPDATE`, [normalized.id, selected]);
    if (!result.rowCount) throw new FinanceError("La obligación no existe en esta área.", 404);
    const obligation = result.rows[0];
    if (Number(obligation.revision) !== normalized.revision) throw new FinanceError("La obligación cambió. Recarga la información antes de guardar.", 409);
    const occurrenceResult = await client.query<{ id: number; due_on: string; amount_cents: number; currency: Currency; status: string }>(
      `SELECT id,due_on::text AS due_on,amount_cents,currency,status FROM financial_obligation_occurrences WHERE id=$1 AND obligation_id=$2 FOR UPDATE`,
      [normalized.occurrenceId, normalized.id]);
    if (!occurrenceResult.rowCount) throw new FinanceError("El vencimiento no pertenece a esta obligación.", 404);
    const occurrence = occurrenceResult.rows[0];
    if (occurrence.status !== "pending") throw new FinanceError("Solo se pueden editar vencimientos pendientes sin pagos.", 409);
    const payment = await client.query<{ paid_cents: number }>("SELECT COALESCE(SUM(amount_cents),0)::integer AS paid_cents FROM financial_obligation_payments WHERE occurrence_id=$1", [normalized.occurrenceId]);
    if (Number(payment.rows[0].paid_cents) !== 0) throw new FinanceError("Este vencimiento ya tiene pagos y no se puede editar.", 409);

    const previous = { obligation, occurrence };
    if (normalized.applyTo === "occurrence") {
      const dueOn = String(normalized.fields.next_due_on ?? occurrence.due_on);
      const amount = Number(normalized.fields.amount_cents ?? occurrence.amount_cents);
      const code = (normalized.fields.currency ?? occurrence.currency) as Currency;
      const conflict = await client.query("SELECT id FROM financial_obligation_occurrences WHERE obligation_id=$1 AND due_on=$2 AND id<>$3", [normalized.id, dueOn, normalized.occurrenceId]);
      if (conflict.rowCount) throw new FinanceError("Ya existe un vencimiento en esa fecha.", 409);
      await client.query("UPDATE financial_obligation_occurrences SET due_on=$1,amount_cents=$2,currency=$3,updated_at=$4 WHERE id=$5", [dueOn, amount, code, now, normalized.occurrenceId]);
      await client.query(`UPDATE financial_obligations SET revision=revision+1,updated_at=$1,
        next_due_on=COALESCE((SELECT MIN(due_on) FROM financial_obligation_occurrences WHERE obligation_id=$2 AND status='pending'),next_due_on) WHERE id=$2`, [now, normalized.id]);
      const response = { id: normalized.id, occurrenceId: normalized.occurrenceId, revision: normalized.revision + 1 };
      await insertChange(client, { obligationId: normalized.id, occurrenceId: normalized.occurrenceId, key: normalized.key, changeType: "updated", applyTo: "occurrence", previous, next: { dueOn, amountCents: amount, currency: code }, payload: normalized.payload, result: response, actor, now });
      await audit(client, actor.id, "obligation_occurrence", normalized.occurrenceId, "updated", { applyTo: "occurrence", dueOn, amountCents: amount, currency: code }, now);
      return { ...response, repeated: false };
    }

    const fields = normalized.fields;
    const selectedFrequency = String(fields.frequency ?? obligation.frequency);
    let selectedInterval = fields.custom_interval_days === undefined ? obligation.custom_interval_days : fields.custom_interval_days as number | null;
    if (hasOwn(fields, "custom_interval_days") && selectedFrequency === "every_n_weeks" && selectedInterval !== null) {
      if (!Number.isSafeInteger(selectedInterval) || selectedInterval < 1 || selectedInterval > 520) throw new FinanceError("Indica un intervalo de entre 1 y 520 semanas.");
      selectedInterval *= 7;
    }
    const nextConfig = {
      ...obligation,
      ...fields,
      amount_cents: Number(fields.amount_cents ?? obligation.amount_cents),
      currency: (fields.currency ?? obligation.currency) as Currency,
      frequency: selectedFrequency,
      custom_interval_days: selectedInterval,
      second_monthly_day: fields.second_monthly_day === undefined ? obligation.second_monthly_day : fields.second_monthly_day as number | null,
      next_due_on: String(fields.next_due_on ?? occurrence.due_on),
      category_id: fields.category_id === undefined ? obligation.category_id : fields.category_id as number | null,
      priority: Number(fields.priority ?? obligation.priority),
    };
    if (nextConfig.next_due_on < occurrence.due_on) throw new FinanceError("La fecha inicial futura no puede anteceder al vencimiento seleccionado.", 409);
    if (nextConfig.category_id !== null) {
      const category = await client.query("SELECT id FROM financial_categories WHERE id=$1 AND (scope=$2 OR scope='both') AND kind IN ('obligation','expense') AND active=1", [nextConfig.category_id, selected]);
      if (!category.rowCount) throw new FinanceError("La categoría no corresponde a esta área o ya no está activa.", 409);
    }
    const dates = scheduleValues(nextConfig, nextConfig.next_due_on);
    const pending = await client.query<{ id: number; due_on: string }>(`SELECT id,due_on::text AS due_on FROM financial_obligation_occurrences WHERE obligation_id=$1 AND status='pending' AND due_on >= $2 ORDER BY due_on FOR UPDATE`, [normalized.id, occurrence.due_on]);
    if (pending.rowCount) {
      const paymentCheck = await client.query("SELECT 1 FROM financial_obligation_payments WHERE occurrence_id=ANY($1::int[]) LIMIT 1", [pending.rows.map((row) => row.id)]);
      if (paymentCheck.rowCount) throw new FinanceError("Un vencimiento pendiente ya tiene pagos; recarga la información.", 409);
    }
    const beforeFuture = pending.rows;
    await client.query(`UPDATE financial_obligations SET name=$1,category_id=$2,amount_cents=$3,currency=$4,frequency=$5,custom_interval_days=$6,second_monthly_day=$7,next_due_on=$8,notes=$9,priority=$10,revision=revision+1,updated_at=$11 WHERE id=$12`, [
      nextConfig.name, nextConfig.category_id, nextConfig.amount_cents, nextConfig.currency, nextConfig.frequency,
      nextConfig.custom_interval_days, nextConfig.second_monthly_day, nextConfig.next_due_on, nextConfig.notes, nextConfig.priority, now, normalized.id,
    ]);
    const terminal = await client.query<{ due_on: string }>(`SELECT due_on::text AS due_on FROM financial_obligation_occurrences WHERE obligation_id=$1 AND status<>'pending'`, [normalized.id]);
    const terminalDates = new Set(terminal.rows.map((row) => row.due_on));
    const targetDates = dates.filter((dueOn) => !terminalDates.has(dueOn));
    const pendingByDate = new Map(pending.rows.map((row) => [row.due_on, row]));
    const assigned = new Map<string, number>();
    const unusedRows = new Map(pending.rows.map((row) => [row.id, row]));
    for (const dueOn of targetDates) {
      const sameDate = pendingByDate.get(dueOn);
      if (sameDate) { assigned.set(dueOn, sameDate.id); unusedRows.delete(sameDate.id); }
    }
    const unassignedDates = targetDates.filter((dueOn) => !assigned.has(dueOn));
    const movableRows = [...unusedRows.values()].slice(0, unassignedDates.length);
    const cancelledRows = [...unusedRows.values()].slice(unassignedDates.length);
    if (movableRows.length) {
      const freeDays = await client.query<{ candidate: string }>(`SELECT (DATE '0001-01-01'+g.day)::text AS candidate FROM generate_series(0,100000) AS g(day)
        WHERE NOT EXISTS (SELECT 1 FROM financial_obligation_occurrences x WHERE x.obligation_id=$1 AND x.due_on=DATE '0001-01-01'+g.day)
        ORDER BY g.day LIMIT $2`, [normalized.id, movableRows.length]);
      if (freeDays.rowCount !== movableRows.length) throw new FinanceError("No se pudo reconciliar el calendario sin alterar su historial.", 409);
      for (let index = 0; index < movableRows.length; index += 1) {
        await client.query("UPDATE financial_obligation_occurrences SET due_on=$1 WHERE id=$2", [freeDays.rows[index].candidate, movableRows[index].id]);
      }
      for (let index = 0; index < movableRows.length; index += 1) assigned.set(unassignedDates[index], movableRows[index].id);
    }
    for (const row of cancelledRows) await client.query("UPDATE financial_obligation_occurrences SET status='cancelled',updated_at=$1 WHERE id=$2", [now, row.id]);
    const reconciledDates = new Set<string>();
    for (const dueOn of targetDates) {
      const existingId = assigned.get(dueOn);
      if (existingId) {
        await client.query("UPDATE financial_obligation_occurrences SET due_on=$1,amount_cents=$2,currency=$3,status='pending',updated_at=$4 WHERE id=$5", [dueOn, nextConfig.amount_cents, nextConfig.currency, now, existingId]);
      } else {
        const inserted = await client.query<{ id: number }>(`INSERT INTO financial_obligation_occurrences(obligation_id,due_on,amount_cents,currency,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5) RETURNING id`, [normalized.id, dueOn, nextConfig.amount_cents, nextConfig.currency, now]);
        assigned.set(dueOn, Number(inserted.rows[0].id));
      }
      reconciledDates.add(dueOn);
    }
    await client.query(`UPDATE financial_obligations SET next_due_on=COALESCE((SELECT MIN(due_on) FROM financial_obligation_occurrences WHERE obligation_id=$1 AND status='pending'),next_due_on),updated_at=$2 WHERE id=$1`, [normalized.id, now]);
    const response = { id: normalized.id, revision: normalized.revision + 1, updatedOccurrences: reconciledDates.size };
    await insertChange(client, { obligationId: normalized.id, occurrenceId: normalized.occurrenceId, key: normalized.key, changeType: "updated", applyTo: "future", previous: { obligation, occurrences: beforeFuture }, next: { obligation: nextConfig, dueDates: [...reconciledDates], cancelledOccurrenceIds: cancelledRows.map((row) => row.id) }, payload: normalized.payload, result: response, actor, now });
    await audit(client, actor.id, "obligation", normalized.id, "updated", { applyTo: "future", previousRevision: normalized.revision, revision: normalized.revision + 1, changedFields: Object.keys(fields), updatedOccurrences: reconciledDates.size, cancelledOccurrences: cancelledRows.length }, now);
    return { ...response, repeated: false };
  });
}

function normalizeOccurrenceAction(action: Action, selected: Scope, changeType: "rescheduled" | "cancelled") {
  const occurrenceId = positiveId(action.occurrenceId, "Vencimiento");
  const revision = expectedRevision(action.expectedRevision);
  const key = requestKey(action.requestKey);
  const reason = text(action.reason, "Motivo", 500, true);
  const newDueOn = changeType === "rescheduled" ? date(action.newDueOn, "Nueva fecha") : undefined;
  return { occurrenceId, revision, key, reason, newDueOn, payload: { action: changeType === "rescheduled" ? "rescheduleFinancialObligationOccurrence" : "cancelFinancialObligationOccurrence", scope: selected, occurrenceId, expectedRevision: revision, requestKey: key, reason, ...(newDueOn ? { newDueOn } : {}) } };
}

export async function rescheduleFinancialObligationOccurrence(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), normalized = normalizeOccurrenceAction(action, selected, "rescheduled"), now = nowString();
  return database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [normalized.key]);
    const repeated = await storedChange(client, normalized.key, normalized.payload);
    if (repeated) return { ...repeated, repeated: true };
    const result = await client.query<{ id: number; obligation_id: number; due_on: string; amount_cents: number; currency: Currency; status: string; name: string; revision: number }>(
      `SELECT x.id,x.obligation_id,x.due_on::text AS due_on,x.amount_cents,x.currency,x.status,o.name,o.revision FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id WHERE x.id=$1 AND o.scope=$2 FOR UPDATE OF x,o`, [normalized.occurrenceId, selected]);
    if (!result.rowCount) throw new FinanceError("El vencimiento no existe en esta área.", 404);
    const occurrence = result.rows[0];
    if (Number(occurrence.revision) !== normalized.revision) throw new FinanceError("La obligación cambió. Recarga la información antes de guardar.", 409);
    if (occurrence.status !== "pending") throw new FinanceError("Solo se pueden reprogramar vencimientos pendientes sin pagos.", 409);
    const payments = await client.query("SELECT 1 FROM financial_obligation_payments WHERE occurrence_id=$1 LIMIT 1", [normalized.occurrenceId]);
    if (payments.rowCount) throw new FinanceError("Este vencimiento ya tiene pagos y no se puede reprogramar.", 409);
    const occupied = await client.query("SELECT id FROM financial_obligation_occurrences WHERE obligation_id=$1 AND due_on=$2", [occurrence.obligation_id, normalized.newDueOn]);
    if (occupied.rowCount) throw new FinanceError("Ya existe un vencimiento en esa fecha.", 409);
    await client.query("UPDATE financial_obligation_occurrences SET status='rescheduled',updated_at=$1 WHERE id=$2", [now, normalized.occurrenceId]);
    const replacement = await client.query<{ id: number }>(`INSERT INTO financial_obligation_occurrences(obligation_id,due_on,amount_cents,currency,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5) RETURNING id`, [occurrence.obligation_id, normalized.newDueOn, occurrence.amount_cents, occurrence.currency, now]);
    const relatedOccurrenceId = Number(replacement.rows[0].id);
    await client.query("UPDATE financial_obligations SET revision=revision+1,next_due_on=COALESCE((SELECT MIN(due_on) FROM financial_obligation_occurrences WHERE obligation_id=$1 AND status='pending'),next_due_on),updated_at=$2 WHERE id=$1", [occurrence.obligation_id, now]);
    const response = { occurrenceId: normalized.occurrenceId, rescheduledTo: relatedOccurrenceId, revision: normalized.revision + 1 };
    await insertChange(client, { obligationId: occurrence.obligation_id, occurrenceId: normalized.occurrenceId, relatedOccurrenceId, key: normalized.key, changeType: "rescheduled", previous: { dueOn: occurrence.due_on, status: occurrence.status }, next: { dueOn: normalized.newDueOn, status: "pending" }, payload: normalized.payload, result: response, reason: normalized.reason, actor, now });
    await audit(client, actor.id, "obligation_occurrence", normalized.occurrenceId, "rescheduled", { rescheduledTo: relatedOccurrenceId, newDueOn: normalized.newDueOn, reason: normalized.reason }, now);
    return { ...response, repeated: false };
  });
}

export async function cancelFinancialObligationOccurrence(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), normalized = normalizeOccurrenceAction(action, selected, "cancelled"), now = nowString();
  return database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [normalized.key]);
    const repeated = await storedChange(client, normalized.key, normalized.payload);
    if (repeated) return { ...repeated, repeated: true };
    const result = await client.query<{ id: number; obligation_id: number; due_on: string; amount_cents: number; currency: Currency; status: string; revision: number }>(
      `SELECT x.id,x.obligation_id,x.due_on::text AS due_on,x.amount_cents,x.currency,x.status,o.revision FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id WHERE x.id=$1 AND o.scope=$2 FOR UPDATE OF x,o`, [normalized.occurrenceId, selected]);
    if (!result.rowCount) throw new FinanceError("El vencimiento no existe en esta área.", 404);
    const occurrence = result.rows[0];
    if (Number(occurrence.revision) !== normalized.revision) throw new FinanceError("La obligación cambió. Recarga la información antes de guardar.", 409);
    if (occurrence.status !== "pending") throw new FinanceError("Solo se pueden cancelar vencimientos pendientes sin pagos.", 409);
    const payments = await client.query("SELECT 1 FROM financial_obligation_payments WHERE occurrence_id=$1 LIMIT 1", [normalized.occurrenceId]);
    if (payments.rowCount) throw new FinanceError("Este vencimiento ya tiene pagos y no se puede cancelar.", 409);
    await client.query("UPDATE financial_obligation_occurrences SET status='cancelled',updated_at=$1 WHERE id=$2", [now, normalized.occurrenceId]);
    await client.query("UPDATE financial_obligations SET revision=revision+1,next_due_on=COALESCE((SELECT MIN(due_on) FROM financial_obligation_occurrences WHERE obligation_id=$1 AND status='pending'),next_due_on),updated_at=$2 WHERE id=$1", [occurrence.obligation_id, now]);
    const response = { occurrenceId: normalized.occurrenceId, status: "cancelled", revision: normalized.revision + 1 };
    await insertChange(client, { obligationId: occurrence.obligation_id, occurrenceId: normalized.occurrenceId, key: normalized.key, changeType: "cancelled", previous: { dueOn: occurrence.due_on, amountCents: occurrence.amount_cents, currency: occurrence.currency, status: occurrence.status }, next: { status: "cancelled" }, payload: normalized.payload, result: response, reason: normalized.reason, actor, now });
    await audit(client, actor.id, "obligation_occurrence", normalized.occurrenceId, "cancelled", { reason: normalized.reason }, now);
    return { ...response, repeated: false };
  });
}

export async function payObligation(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), key = requestKey(action.requestKey), occurrenceId = positiveId(action.occurrenceId, "Vencimiento");
  const accountId = positiveId(action.accountId, "Cuenta"), paidAt = date(action.paidAt, "Fecha de pago");
  const requestedAmount = action.amount === undefined || action.amount === "" ? null : amountCents(action.amount, "Importe del pago");
  const notes = text(action.notes ?? "", "Notas", 1000), now = nowString();
  return database.transaction(async (client) => {
    const priorPayment = await client.query<{ id: number; occurrence_id: number; amount_cents: number; movement_id: number; account_id:number; paid_at:string; notes:string }>(
      "SELECT p.id,p.occurrence_id,p.amount_cents,p.movement_id,m.account_id,p.paid_at::text AS paid_at,p.notes FROM financial_obligation_payments p JOIN financial_movements m ON m.id=p.movement_id WHERE p.request_key=$1", [key]);
    if (priorPayment.rowCount) {
      const row=priorPayment.rows[0];
      if (Number(row.occurrence_id)!==occurrenceId||Number(row.account_id)!==accountId||row.paid_at!==paidAt||row.notes!==notes||(requestedAmount!==null&&Number(row.amount_cents)!==requestedAmount)) throw new FinanceError("La clave de operación ya se usó con otros datos.",409);
      return { id: Number(row.movement_id), paymentId:Number(row.id), repeated: true };
    }
    const occurrence = await client.query<{ id: number; obligation_id: number; due_on: string; amount_cents: number; currency: Currency; category_id: number | null; name: string; status: string }>(
      `SELECT x.id,x.obligation_id,x.due_on,x.amount_cents,x.currency,o.category_id,o.name,x.status FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id WHERE x.id=$1 AND o.scope=$2 FOR UPDATE OF x,o`, [occurrenceId, selected]);
    if (!occurrence.rowCount) throw new FinanceError("El vencimiento no existe en esta área.", 404);
    if (["paid","cancelled","rescheduled"].includes(occurrence.rows[0].status)) throw new FinanceError("Este vencimiento ya no admite pagos.",409);
    const priorPaid=await client.query<{paid_cents:number}>("SELECT COALESCE(SUM(amount_cents),0)::integer AS paid_cents FROM financial_obligation_payments WHERE occurrence_id=$1",[occurrenceId]);
    const outstanding=Number(occurrence.rows[0].amount_cents)-Number(priorPaid.rows[0].paid_cents);
    const paidAmount=requestedAmount??outstanding;
    if(paidAmount>outstanding)throw new FinanceError("El pago supera el saldo pendiente del vencimiento.",409);
    const account = await client.query<{ currency: Currency }>("SELECT currency FROM financial_accounts WHERE id=$1 AND scope=$2 AND active=1 FOR UPDATE", [accountId, selected]);
    if (!account.rowCount || account.rows[0].currency !== occurrence.rows[0].currency) throw new FinanceError("Selecciona una cuenta activa con la misma moneda.", 409);
    const movement = await client.query<{ id: number }>(`INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,category_id,business_date,occurred_at,description,obligation_occurrence_id,created_at,created_by_user_id)
      VALUES($1,$2,$3,'expense',$4,$5,$6,$7,$8,$9,$10,$8,$11) RETURNING id`,
      [key, selected, accountId, -paidAmount, occurrence.rows[0].currency, occurrence.rows[0].category_id, paidAt, now, occurrence.rows[0].name, occurrenceId, actor.id]);
    const payment=await client.query<{id:number}>(`INSERT INTO financial_obligation_payments(request_key,occurrence_id,movement_id,amount_cents,paid_at,notes,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[key,occurrenceId,movement.rows[0].id,paidAmount,paidAt,notes,actor.id]);
    const newStatus=paidAmount===outstanding?"paid":"partially_paid";
    await client.query("UPDATE financial_obligation_occurrences SET status=$1,updated_at=$2 WHERE id=$3", [newStatus,now,occurrenceId]);
    const next=await client.query<{due_on:string}>("SELECT due_on FROM financial_obligation_occurrences WHERE obligation_id=$1 AND status='pending' ORDER BY due_on LIMIT 1",[occurrence.rows[0].obligation_id]);
    if(next.rowCount)await client.query("UPDATE financial_obligations SET next_due_on=$1,revision=revision+1,updated_at=$2 WHERE id=$3",[next.rows[0].due_on,now,occurrence.rows[0].obligation_id]);
    await audit(client, actor.id, "obligation_occurrence", occurrenceId, newStatus==="paid"?"paid":"partially_paid", { movementId: Number(movement.rows[0].id), accountId, amountCents: paidAmount, remainingCents: outstanding-paidAmount }, now);
    return { id: Number(movement.rows[0].id), paymentId:Number(payment.rows[0].id),remainingCents:outstanding-paidAmount,repeated: false };
  });
}

