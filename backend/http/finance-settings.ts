import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import { hasPermission } from "@/backend/http/auth";
import { FinanceError, audit, nowString, positiveId, requestKey, scope, text } from "@/backend/http/finance-common";

type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Row = Record<string, unknown>;
type Action = Record<string, unknown>;

function requirePermission(actor: WorkshopActor, selected: Scope, write = false) {
  const permission = `finance.${selected}.${write ? "write" : "read"}`;
  const legacyPermission = selected === "business" ? `finance.${write ? "write" : "read"}` : "";
  if (!hasPermission(actor, permission) && !(legacyPermission && hasPermission(actor, legacyPermission))) {
    throw new FinanceError("Tu cuenta no tiene permiso para esta operación.", 403);
  }
}

export async function readFinancialSettings(database: Database, selected: Scope, actor: WorkshopActor) {
  const area = scope(selected);
  requirePermission(actor, area);
  const [categories, history, allHistory, obligationHistory] = await Promise.all([
    database.prepare(`SELECT id,name,scope,kind,active,sort,revision FROM financial_categories
      WHERE scope IN (?, 'both') ORDER BY active DESC,sort,name,id`).bind(area).all(),
    database.prepare(`SELECT a.id,a.entity_id,a.action,a.detail,a.created_at,a.actor_user_id,u.display_name AS actor_name
      FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id
      WHERE a.entity='finance_category' AND a.detail::jsonb->>'scope'=$1
      ORDER BY a.created_at DESC,a.id DESC LIMIT 200`).bind(area).all(),
    database.prepare(`SELECT a.id,a.entity,a.entity_id,a.action,a.detail,a.created_at,a.actor_user_id,u.display_name AS actor_name
      FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id
      WHERE a.entity LIKE 'finance_%' AND (
        COALESCE(a.detail::jsonb->>'scope',
        CASE a.entity
          WHEN 'finance_debt_payment' THEN (SELECT d.scope FROM financial_debts d WHERE d.id=(a.detail::jsonb->>'debtId')::integer)
          WHEN 'finance_obligation' THEN (SELECT o.scope FROM financial_obligations o WHERE o.id=a.entity_id)
          WHEN 'finance_obligation_occurrence' THEN (SELECT o.scope FROM financial_obligation_occurrences x JOIN financial_obligations o ON o.id=x.obligation_id WHERE x.id=a.entity_id)
          WHEN 'finance_fund' THEN (SELECT f.scope FROM financial_funds f WHERE f.id=a.entity_id)
          WHEN 'finance_fund_movement' THEN (SELECT f.scope FROM financial_fund_movements m JOIN financial_funds f ON f.id=m.fund_id WHERE m.id=a.entity_id)
          WHEN 'finance_distribution' THEN CASE WHEN COALESCE(a.detail::jsonb->>'currency',a.detail::jsonb->'before'->>'currency',a.detail::jsonb->'after'->>'currency') IN ('MXN','USD') THEN 'business' END
          WHEN 'finance_transfer' THEN CASE WHEN a.detail::jsonb->>'fromScope'=a.detail::jsonb->>'toScope' THEN a.detail::jsonb->>'fromScope' END
          WHEN 'finance_salary_setting' THEN 'business'
        END)=$1 OR (a.entity='finance_transfer' AND $1 IN (a.detail::jsonb->>'fromScope',a.detail::jsonb->>'toScope')))
      ORDER BY a.created_at DESC,a.id DESC LIMIT 200`).bind(area).all(),
    database.prepare(`SELECT c.id,c.obligation_id,c.change_type,c.previous_snapshot,c.new_snapshot,c.reason,c.actor_name,c.changed_by_user_id,c.changed_at
      FROM financial_obligation_changes c JOIN financial_obligations o ON o.id=c.obligation_id
      WHERE o.scope=? ORDER BY c.changed_at DESC,c.id DESC LIMIT 200`).bind(area).all(),
  ]);
  const categoryHistory = history.results.map((row: Row) => ({
    id: Number(row.id), categoryId: Number(row.entity_id), action: String(row.action),
    detail: typeof row.detail === "string" ? JSON.parse(row.detail) : row.detail,
    createdAt: String(row.created_at), actorId: Number(row.actor_user_id ?? 0), actorName: String(row.actor_name || "Usuario desactivado"),
  }));
  const fundRows = area === "business"
    ? await database.prepare("SELECT id,name FROM financial_funds WHERE scope='business'").all()
    : { results: [] as Row[] };
  const fundNames = new Map<number, string>(fundRows.results.map((row: Row) => [Number(row.id), String(row.name)]));
  const snapshot = (value: unknown, currencyHint?: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Row;
    const fields: Record<string, string> = { name: "name", kind: "kind", scope: "scope", currency: "currency", amountCents: "amountCents", amount_cents: "amountCents", thresholdCents: "thresholdCents", threshold_cents: "thresholdCents", reserveCents: "reserveCents", reserve_cents: "reserveCents", principalCents: "principalCents", principal_cents: "principalCents", initialBalanceCents: "initialBalanceCents", initial_balance_cents: "initialBalanceCents", frequency: "frequency", nextDueOn: "nextDueOn", next_due_on: "nextDueOn", sort: "sort", active: "active", revision: "revision", targetCents: "targetCents", target_cents: "targetCents", monthlyTargetCents: "monthlyTargetCents", monthly_target_cents: "monthlyTargetCents", categoryId: "categoryId", category_id: "categoryId", applyTo: "applyTo", apply_to: "applyTo", changedFields: "changedFields", changed_fields: "changedFields", customIntervalDays: "customIntervalDays", custom_interval_days: "customIntervalDays", priority: "priority", previousNextDueOn: "nextDueOn", previous_next_due_on: "nextDueOn", newNextDueOn: "nextDueOn", new_next_due_on: "nextDueOn", horizonDays: "horizonDays", horizon_days: "horizonDays", remainderPolicy: "remainderPolicy", remainder_policy: "remainderPolicy", destinations: "destinations" };
    const normalized: Row = {};
    for (const [key, output] of Object.entries(fields)) if (record[key] !== undefined && normalized[output] === undefined) normalized[output] = record[key];
    const currency = record.currency ?? currencyHint;
    if (currency === "MXN" || currency === "USD") normalized.currency = currency;
    const remainderFundId = record.remainderFundId ?? record.remainder_fund_id;
    if (remainderFundId !== undefined) normalized.remainderFundName = remainderFundId === null ? null : fundNames.get(Number(remainderFundId)) ?? "Fondo no disponible";
    const destinations = record.destinations;
    if (Array.isArray(destinations)) normalized.destinations = destinations.map((destination: unknown) => {
      if (!destination || typeof destination !== "object" || Array.isArray(destination)) return null;
      const item = destination as Row;
      const condition = item.condition && typeof item.condition === "object" ? item.condition as Row : null;
      return {
        fundName: fundNames.get(Number(item.fundId ?? item.fund_id)) ?? "Fondo no disponible",
        percentBps: item.percentBps ?? item.percent_bps ?? null,
        priority: item.priority ?? null,
        targetCents: item.targetCents ?? item.target_cents ?? null,
        capCents: item.capCents ?? item.cap_cents ?? null,
        paused: item.paused === true,
        conditionMinimumCents: condition?.valueCents ?? condition?.value_cents ?? null,
      };
    }).filter(Boolean);
    return Object.keys(normalized).length ? normalized : null;
  };
  const financialHistory = allHistory.results.filter((row: Row) => !(row.entity === "finance_obligation" && row.action === "updated")
    && !(row.entity === "finance_obligation_occurrence" && ["updated", "rescheduled", "cancelled"].includes(String(row.action)))).map((row: Row) => {
    let parsed: Row = {};
    try { parsed = typeof row.detail === "string" ? JSON.parse(row.detail) as Row : row.detail as Row; } catch { parsed = {}; }
    return {
      id: Number(row.id), entity: String(row.entity).replace(/^finance_/, ""), entityId: row.entity_id === null ? null : Number(row.entity_id),
      operation: String(row.action), actor: String(row.actor_name || "Usuario desactivado"), actorId: row.actor_user_id === null ? null : Number(row.actor_user_id),
      date: String(row.created_at), before: snapshot(parsed.before ?? parsed.previous ?? parsed.previous_snapshot ?? (parsed.previousNextDueOn ? { previousNextDueOn: parsed.previousNextDueOn } : null), parsed.currency), after: snapshot(parsed.after ?? parsed.current ?? parsed.new_snapshot ?? (parsed.newNextDueOn ? { newNextDueOn: parsed.newNextDueOn } : null), parsed.currency),
      reason: typeof parsed.reason === "string" ? parsed.reason : null,
    };
  });
  const obligationEvents = obligationHistory.results.map((row: Row) => ({
    id: Number(row.id), entity: "obligation", entityId: Number(row.obligation_id), operation: String(row.change_type),
    actor: String(row.actor_name || "Usuario desactivado"), actorId: row.changed_by_user_id === null ? null : Number(row.changed_by_user_id),
    date: String(row.changed_at), before: snapshot(row.previous_snapshot), after: snapshot(row.new_snapshot),
    reason: String(row.reason || "") || null,
  }));
  const mergedFinancialHistory = [...financialHistory, ...obligationEvents].sort((left, right) => right.date.localeCompare(left.date) || right.id - left.id).slice(0, 200);
  return { settings: { categories: categories.results, categoryHistory, financialHistory: mergedFinancialHistory } };
}

async function priorAction(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }> }, key: string, payload: unknown) {
  const result = await client.query(`SELECT detail::jsonb AS detail FROM audit_log
    WHERE entity='finance_category' AND detail::jsonb->>'requestKey'=$1 LIMIT 1`, [key]);
  const detail = result.rows[0]?.detail as Row | undefined;
  if (!detail) return null;
  if (stableJson(detail.requestPayload) !== stableJson(payload)) throw new FinanceError("La clave de operación ya se usó con otros datos.", 409);
  return detail.result as Row;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Row;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function updateCategory(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope); requirePermission(actor, selected, true);
  const id = positiveId(action.id, "Categoría"), expectedRevision = positiveId(action.expectedRevision, "Revisión");
  const key = requestKey(action.requestKey);
  const reason = action.reason === undefined ? "" : text(action.reason, "Motivo", 500);
  const patch: Row = {};
  if (Object.hasOwn(action, "name")) patch.name = text(action.name, "Nombre de categoría", 100, true);
  if (Object.hasOwn(action, "active")) {
    if (action.active !== true && action.active !== false && action.active !== 0 && action.active !== 1) throw new FinanceError("Estado de categoría no válido.");
    patch.active = action.active === true || action.active === 1 ? 1 : 0;
  }
  if (Object.keys(patch).length === 0 || Object.keys(action).some((keyName) => !["action", "scope", "id", "expectedRevision", "requestKey", "name", "active", "reason"].includes(keyName))) {
    throw new FinanceError("Indica un nombre o estado válido para la categoría.");
  }
  const requestPayload = { scope: selected, id, expectedRevision, changes: patch, reason };
  const now = nowString();
  try { return await database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(74192, $1)", [selected === "business" ? 1 : 2]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    const repeated = await priorAction(client, key, requestPayload);
    if (repeated) return { ...repeated, repeated: true };
    const found = await client.query<Row>("SELECT id,name,scope,kind,active,sort,revision FROM financial_categories WHERE id=$1 FOR UPDATE", [id]);
    const before = found.rows[0];
    if (before?.scope === "both") throw new FinanceError("Las categorías compartidas son de solo lectura.", 403);
    if (!before || before.scope !== selected) throw new FinanceError("No se encontró una categoría editable en esta área.", 404);
    if (Number(before.revision) !== expectedRevision) throw new FinanceError("La categoría cambió; actualiza la vista antes de guardar.", 409);
    const name = (patch.name as string | undefined) ?? String(before.name);
    const active = (patch.active as number | undefined) ?? Number(before.active);
    const updated = await client.query<Row>(`UPDATE financial_categories SET name=$1,active=$2,revision=revision+1,updated_at=$3
      WHERE id=$4 AND scope=$5 AND revision=$6 RETURNING id,name,scope,kind,active,sort,revision`, [name, active, now, id, selected, expectedRevision]);
    if (!updated.rowCount) throw new FinanceError("La categoría cambió; actualiza la vista antes de guardar.", 409);
    const after = updated.rows[0];
    const result = { id, revision: Number(after.revision) };
    const detail = { scope: selected, requestKey: key, requestPayload, before, after, reason, actorId: actor.id, changedAt: now, result };
    await audit(client, actor.id, "category", id, active ? "updated" : "archived", detail, now);
    return { ...result, repeated: false };
  }); } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23505") throw new FinanceError("Ya existe una categoría con ese nombre y tipo en esta área.", 409);
    throw error;
  }
}

async function reorderCategories(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope); requirePermission(actor, selected, true);
  const key = requestKey(action.requestKey);
  if (!Array.isArray(action.categories) || action.categories.length > 500) throw new FinanceError("La lista de categorías no es válida.");
  const ordered = action.categories.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new FinanceError("La lista de categorías no es válida.");
    const row = item as Row;
    const id = positiveId(row.id, "Categoría"), expectedRevision = positiveId(row.expectedRevision, "Revisión");
    if (!Number.isSafeInteger(row.sort) || Number(row.sort) < 0 || Number(row.sort) > 100000) throw new FinanceError("La posición de categoría no es válida.");
    return { id, expectedRevision, sort: Number(row.sort) };
  });
  if (new Set(ordered.map((item) => item.id)).size !== ordered.length || new Set(ordered.map((item) => item.sort)).size !== ordered.length) throw new FinanceError("Las categorías y posiciones no se pueden repetir.");
  const requestPayload = { scope: selected, categories: ordered };
  const now = nowString();
  return database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(74192, $1)", [selected === "business" ? 1 : 2]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    const repeated = await priorAction(client, key, requestPayload);
    if (repeated) return { ...repeated, repeated: true };
    const currentResult = await client.query<Row>("SELECT id,name,scope,kind,active,sort,revision FROM financial_categories WHERE scope=$1 ORDER BY sort,id FOR UPDATE", [selected]);
    const current = currentResult.rows;
    const requestedIds = new Set(ordered.map((item) => item.id));
    if (current.length !== ordered.length || current.some((row) => !requestedIds.has(Number(row.id)))) throw new FinanceError("La lista de categorías cambió; actualiza antes de ordenar.", 409);
    for (const item of ordered) {
      const old = current.find((row) => Number(row.id) === item.id)!;
      if (Number(old.revision) !== item.expectedRevision) throw new FinanceError("Una categoría cambió; actualiza antes de ordenar.", 409);
    }
    const before = current;
    const after: Row[] = [];
    for (const item of ordered) {
      const result = await client.query<Row>("UPDATE financial_categories SET sort=$1,revision=revision+1,updated_at=$2 WHERE id=$3 RETURNING id,name,scope,kind,active,sort,revision", [item.sort, now, item.id]);
      after.push(result.rows[0]);
    }
    const result = { categories: after.map((row) => ({ id: Number(row.id), revision: Number(row.revision), sort: Number(row.sort) })) };
    await audit(client, actor.id, "category", 0, "reordered", { scope: selected, requestKey: key, requestPayload, before, after, actorId: actor.id, changedAt: now, result }, now);
    return { ...result, repeated: false };
  });
}

export async function runFinancialSettingsAction(database: Database, action: Action, actor: WorkshopActor) {
  if (action.action === "updateFinancialCategory") return updateCategory(database, action, actor);
  if (action.action === "reorderFinancialCategories") return reorderCategories(database, action, actor);
  throw new FinanceError("Acción de configuración financiera desconocida.", 400);
}
