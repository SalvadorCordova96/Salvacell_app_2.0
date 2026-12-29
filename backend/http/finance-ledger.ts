import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";
import {
  FinanceError, amountCents, audit, currency, date, existingRequest, nowString,
  positiveId, requestKey, scope, text,
} from "@/backend/http/finance-common";
import { businessDateFromTimestamp } from "@/backend/http/financial-date.js";

type Database = ReturnType<typeof getDatabase>;
type Scope = "business" | "personal";
type Currency = "MXN" | "USD";
type Row = Record<string, unknown>;
type Action = Record<string, unknown>;

const accountKinds = new Set(["cash", "bank", "card", "digital", "other"]);
const categoryKinds = new Set(["income", "expense", "debt", "obligation", "other"]);
const movementKinds = new Set(["income", "expense", "financing_received", "owner_withdrawal", "adjustment", "other"]);

export async function readFinancialAccountsAndCategories(database: Database, selected: Scope) {
  const accounts = await database.prepare(`SELECT a.id,a.name,a.scope,a.kind,a.currency,a.active,a.revision,a.created_at,a.updated_at,
      COALESCE(SUM(m.signed_amount_cents),0)::integer AS balance_cents
    FROM financial_accounts a LEFT JOIN financial_movements m ON m.account_id=a.id
    WHERE a.scope=? AND (a.active=1 OR m.id IS NOT NULL)
    GROUP BY a.id ORDER BY a.active DESC,a.name,a.id`).bind(selected).all();
  const categories = await database.prepare(`SELECT id,name,scope,kind,active,sort,revision FROM financial_categories
    WHERE scope IN (?, 'both') AND (active=1 OR id IN (SELECT category_id FROM financial_movements WHERE scope=?))
    ORDER BY active DESC,sort,name,id`).bind(selected, selected).all();
  return { accounts: accounts.results, categories: categories.results };
}

export async function readFinancialMovements(database: Database, selected: Scope, search: string, offset: number) {
  const movementSql = `SELECT m.id,m.request_key,m.scope,m.account_id,a.name AS account_name,m.kind,m.signed_amount_cents,m.currency,m.category_id,c.name AS category_name,m.business_date,m.occurred_at,m.description,m.reference,m.payment_method,pm.label AS payment_method_label,m.beneficiary,m.notes,m.source_type,m.source_id,m.debt_id,d.name AS debt_name,m.reverses_movement_id,m.created_at,m.created_by_user_id,
      e.id AS evidence_id,e.original_name AS evidence_original_name,e.content_type AS evidence_content_type,e.size_bytes AS evidence_size_bytes,e.created_at AS evidence_created_at,
      (SELECT r.id FROM financial_movements r WHERE r.reverses_movement_id=m.id LIMIT 1) AS reversed_by_id
    FROM financial_movements m JOIN financial_accounts a ON a.id=m.account_id LEFT JOIN financial_categories c ON c.id=m.category_id LEFT JOIN financial_debts d ON d.id=m.debt_id LEFT JOIN payment_methods pm ON pm.key=m.payment_method LEFT JOIN financial_movement_evidence e ON e.movement_id=m.id AND e.deleted_at IS NULL
    WHERE m.scope=? AND (?='' OR lower(m.description) LIKE '%'||?||'%' OR lower(m.reference) LIKE '%'||?||'%' OR lower(a.name) LIKE '%'||?||'%')
    ORDER BY m.business_date DESC,m.id DESC LIMIT 50 OFFSET ?`;
  const movements = await database.prepare(movementSql).bind(selected, search, search, search, search, offset).all();
  const count = await database.prepare(`SELECT COUNT(*)::integer AS total FROM financial_movements m JOIN financial_accounts a ON a.id=m.account_id
    WHERE m.scope=? AND (?='' OR lower(m.description) LIKE '%'||?||'%' OR lower(m.reference) LIKE '%'||?||'%' OR lower(a.name) LIKE '%'||?||'%')`)
    .bind(selected, search, search, search, search).first() as Row | null;
  const items = movements.results.map((row: Row) => ({
    ...row,
    evidence: row.evidence_id ? {
      id: Number(row.evidence_id), movementId: Number(row.id), originalName: String(row.evidence_original_name),
      contentType: String(row.evidence_content_type), sizeBytes: Number(row.evidence_size_bytes),
      createdAt: String(row.evidence_created_at), downloadUrl: `/api/finance/movements/${Number(row.id)}/evidence`,
    } : null,
  }));
  return { items, total: Number(count?.total ?? 0) };
}

export async function createAccount(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), name = text(action.name, "Nombre de cuenta", 100, true);
  const kind = text(action.kind, "Tipo de cuenta", 20, true), code = currency(action.currency);
  if (!accountKinds.has(kind)) throw new FinanceError("Tipo de cuenta no válido.");
  const now = nowString();
  return database.transaction(async (client) => {
    const result = await client.query<{ id: number }>(`INSERT INTO financial_accounts(name,scope,kind,currency,created_at,updated_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$5,$6) RETURNING id`, [name, selected, kind, code, now, actor.id]);
    const id = Number(result.rows[0].id);
    await audit(client, actor.id, "account", id, "created", { name, scope: selected, kind, currency: code }, now);
    return { id };
  });
}

export async function createCategory(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), name = text(action.name, "Nombre de categoría", 100, true);
  const kind = text(action.kind, "Tipo de categoría", 20, true);
  if (!categoryKinds.has(kind)) throw new FinanceError("Tipo de categoría no válido.");
  const now = nowString();
  return database.transaction(async (client) => {
    const result = await client.query<{ id: number }>(`INSERT INTO financial_categories(name,scope,kind,created_at,updated_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$4,$5) RETURNING id`, [name, selected, kind, now, actor.id]);
    const id = Number(result.rows[0].id);
    await audit(client, actor.id, "category", id, "created", { name, scope: selected, kind }, now);
    return { id };
  });
}


export async function recordMovement(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), key = requestKey(action.requestKey);
  const accountId = positiveId(action.accountId, "Cuenta"), kind = text(action.kind, "Tipo de movimiento", 40, true);
  if (kind === "reserve" || kind === "reserve_release") throw new FinanceError("Los apartados se registran desde Presupuestos y apartados para conservar el efectivo de la cuenta.", 409);
  if (!movementKinds.has(kind)) throw new FinanceError("Tipo de movimiento no válido para el registro manual.");
  const amount = amountCents(action.amount);
  const direction = action.direction === "out" ? -1 : action.direction === "in" ? 1 : 0;
  if (!direction) throw new FinanceError("Selecciona si el dinero entra o sale de la cuenta.");
  if (kind === "income" || kind === "financing_received") {
    if (direction < 0) throw new FinanceError("Este tipo de movimiento debe entrar a la cuenta.");
  } else if (kind === "expense" || kind === "owner_withdrawal") {
    if (direction > 0) throw new FinanceError("Este tipo de movimiento debe salir de la cuenta.");
  }
  const signed = direction * amount, description = text(action.description, "Concepto", 240, true);
  const reference = text(action.reference ?? "", "Referencia", 120), businessDate = date(action.businessDate, "Fecha");
  const paymentMethod = text(action.paymentMethod ?? "", "Forma de pago", 80);
  const beneficiary = text(action.beneficiary ?? "", "Proveedor o beneficiario", 160);
  const notes = text(action.notes ?? "", "Notas", 500);
  if (kind !== "income" && kind !== "expense" && (paymentMethod || beneficiary || notes)) throw new FinanceError("Forma de pago, proveedor y notas solo aplican a ingresos y gastos manuales.");
  const categoryId = action.categoryId ? positiveId(action.categoryId, "Categoría") : null;
  const now = nowString();
  return database.transaction(async (client) => {
    const existingMovement = async () => {
      const result = await client.query<{ id: number; scope: string; account_id: number; kind: string; signed_amount_cents: number; category_id: number | null; business_date: string; description: string; reference: string; payment_method: string; beneficiary: string; notes: string }>(
        "SELECT id,scope,account_id,kind,signed_amount_cents,category_id,business_date::text AS business_date,description,reference,payment_method,beneficiary,notes FROM financial_movements WHERE request_key=$1", [key]);
      const row = result.rows[0];
      if (!row) return null;
      if (row.scope !== selected || Number(row.account_id) !== accountId || row.kind !== kind || Number(row.signed_amount_cents) !== signed
        || (row.category_id === null ? null : Number(row.category_id)) !== categoryId || row.business_date !== businessDate
        || row.description !== description || row.reference !== reference || row.payment_method !== paymentMethod || row.beneficiary !== beneficiary || row.notes !== notes) {
        throw new FinanceError("La clave de operación ya se usó con otros datos.", 409);
      }
      return Number(row.id);
    };
    const duplicate = await existingMovement();
    if (duplicate) return { id: duplicate, repeated: true };
    const account = await client.query<{ currency: Currency }>("SELECT currency FROM financial_accounts WHERE id=$1 AND scope=$2 AND active=1 FOR UPDATE", [accountId, selected]);
    if (!account.rowCount) throw new FinanceError("La cuenta no existe o no está activa para esta área.", 409);
    if (categoryId) {
      const category = await client.query("SELECT id FROM financial_categories WHERE id=$1 AND (scope=$2 OR scope='both') AND active=1", [categoryId, selected]);
      if (!category.rowCount) throw new FinanceError("La categoría no corresponde a esta área o ya no está activa.", 409);
    }
    if (paymentMethod) {
      const method = await client.query("SELECT 1 FROM payment_methods WHERE key=$1 AND active=1", [paymentMethod]);
      if (!method.rowCount) throw new FinanceError("Selecciona una forma de pago activa del catálogo.");
    }
    const result = await client.query<{ id: number }>(`INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,category_id,business_date,occurred_at,description,reference,payment_method,beneficiary,notes,created_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$9,$15) ON CONFLICT(request_key) DO NOTHING RETURNING id`,
      [key, selected, accountId, kind, signed, account.rows[0].currency, categoryId, businessDate, now, description, reference, paymentMethod, beneficiary, notes, actor.id]);
    const id = result.rows[0]?.id;
    if (!id) {
      const priorId = await existingMovement();
      if (!priorId) throw new FinanceError("No se pudo confirmar el movimiento.", 409);
      return { id: priorId, repeated: true };
    }
    await audit(client, actor.id, "movement", Number(id), "created", { scope: selected, accountId, kind, amountCents: amount, currency: account.rows[0].currency }, now);
    return { id: Number(id), repeated: false };
  });
}


export async function reverseMovement(database: Database, action: Action, actor: WorkshopActor) {
  const selected = scope(action.scope), originalId = positiveId(action.id, "Movimiento"), key = requestKey(action.requestKey);
  const reason = text(action.reason, "Motivo de corrección", 500, true), now = nowString();
  return database.transaction(async (client) => {
    const old = await client.query<{ id: number; account_id: number; kind: string; signed_amount_cents: number; currency: Currency; category_id: number | null; business_date: string; description: string; source_type: string | null; debt_id: number | null; obligation_occurrence_id: number | null; reverses_movement_id: number | null }>(
      "SELECT * FROM financial_movements WHERE id=$1 AND scope=$2 FOR UPDATE", [originalId, selected]);
    if (!old.rowCount) throw new FinanceError("No se encontró el movimiento.", 404);
    const original = old.rows[0];
    if (original.source_type || original.debt_id || original.obligation_occurrence_id || original.reverses_movement_id) throw new FinanceError("Este movimiento ligado a otra operación requiere corregirse desde su operación original.", 409);
    const already = await client.query("SELECT id FROM financial_movements WHERE reverses_movement_id=$1", [originalId]);
    if (already.rowCount) throw new FinanceError("El movimiento ya tiene una corrección.", 409);
    const duplicate = await existingRequest(client, key, { accountId: Number(original.account_id), kind: "adjustment", signedAmountCents: -Number(original.signed_amount_cents) });
    if (duplicate) return { id: duplicate, repeated: true };
    const result = await client.query<{ id: number }>(`INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,category_id,business_date,occurred_at,description,reference,reverses_movement_id,created_at,created_by_user_id)
      VALUES($1,$2,$3,'adjustment',$4,$5,$6,$7,$8,$9,$10,$11,$8,$12) RETURNING id`,
      [key, selected, original.account_id, -Number(original.signed_amount_cents), original.currency, original.category_id, businessDateFromTimestamp(now), now, `Corrección: ${reason}`, `Movimiento ${originalId}`, originalId, actor.id]);
    await audit(client, actor.id, "movement", Number(result.rows[0].id), "reversed", { originalId, reason }, now);
    return { id: Number(result.rows[0].id), repeated: false };
  });
}


