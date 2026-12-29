import type { PoolClient } from "pg";
import type { getDatabase } from "@/db";
import type { WorkshopActor } from "@/backend/http/auth";

type Database = ReturnType<typeof getDatabase>;
type SourceType = "order_payment" | "sale" | "supplier_payment" | "refund" | "cash_outflow";
type Direction = "in" | "out";
type Currency = "MXN" | "USD";
type SourceEvent = { sourceType: SourceType; sourceId: number; method: string; currency: Currency; amountCents: number; direction: Direction; businessDate: string; description: string; movementKind?: string };

export class FinanceIntegrationError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "FinanceIntegrationError"; }
}

const sourceTypes = new Set<SourceType>(["order_payment", "sale", "supplier_payment", "refund", "cash_outflow"]);
const methodKey = (value: unknown) => {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw new FinanceIntegrationError("El método de pago no es válido.");
  return value;
};
const identifier = (value: unknown) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new FinanceIntegrationError("La cuenta o el movimiento no es válido.");
  return parsed;
};
const currencyCode = (value: unknown): Currency => {
  if (value !== "MXN" && value !== "USD") throw new FinanceIntegrationError("Selecciona MXN o USD.");
  return value;
};
const dateOnly = (value: unknown) => {
  const timestamp = String(value ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(timestamp)) return timestamp;
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.getTime())) throw new FinanceIntegrationError("La fecha del movimiento no es válida.");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Tijuana", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(parsed);
  const dateParts = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const date = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new FinanceIntegrationError("La fecha del movimiento no es válida.");
  return date;
};

async function appendSourceEvent(client: PoolClient, event: SourceEvent, actorId: number | null, now: string) {
  const priorEvent = await client.query<{ id: number; method: string; currency: Currency; amount_cents: number; direction: Direction; business_date: string; description: string; status: string; movement_id: number | null }>(
    "SELECT id,method,currency,amount_cents,direction,business_date::text AS business_date,description,status,movement_id FROM financial_source_events WHERE source_type=$1 AND source_id=$2 FOR UPDATE",
    [event.sourceType, event.sourceId],
  );
  if (priorEvent.rowCount) {
    const prior = priorEvent.rows[0];
    if (prior.method !== event.method || prior.currency !== event.currency || Number(prior.amount_cents) !== event.amountCents || prior.direction !== event.direction || prior.business_date !== event.businessDate || prior.description !== event.description) {
      throw new FinanceIntegrationError("La operación origen cambió después de ser vinculada al libro financiero.", 409);
    }
    if (prior.status !== "pending") return { linked: prior.status === "linked", pending: false, repeated: true };
  }
  const mapping = await client.query<{ account_id: number; account_currency: Currency }>(
    `SELECT m.account_id,a.currency AS account_currency FROM financial_source_account_mappings m
       JOIN financial_accounts a ON a.id=m.account_id
      WHERE m.source_type=$1 AND m.method=$2 AND m.currency=$3 AND m.active=1 AND a.scope='business' AND a.active=1 FOR UPDATE OF m,a`,
    [event.sourceType, event.method, event.currency],
  );
  const eventRow = priorEvent.rows[0];
  if (!mapping.rowCount) {
    if (!eventRow) await client.query(
      `INSERT INTO financial_source_events(source_type,source_id,method,currency,amount_cents,direction,business_date,description,status,created_at,updated_at,created_by_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$9,$10)`,
      [event.sourceType,event.sourceId,event.method,event.currency,event.amountCents,event.direction,event.businessDate,event.description,now,actorId],
    );
    return { linked: false, pending: true, repeated: false };
  }
  if (mapping.rows[0].account_currency !== event.currency) throw new FinanceIntegrationError("La cuenta vinculada usa una moneda diferente al movimiento.", 409);
  const signed = event.direction === "in" ? event.amountCents : -event.amountCents;
  const movement = await client.query<{ id: number }>(
    `INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,business_date,occurred_at,description,reference,source_type,source_id,created_at,created_by_user_id)
     VALUES($1,'business',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$7,$12)
     ON CONFLICT(source_type,source_id) WHERE source_type IS NOT NULL AND source_id IS NOT NULL DO NOTHING RETURNING id`,
    [`fin-${event.sourceType}-${event.sourceId}`,mapping.rows[0].account_id,event.movementKind ?? (event.sourceType === "refund" ? "refund" : event.direction === "in" ? "income" : "expense"),signed,event.currency,event.businessDate,now,event.description,`Origen: ${event.sourceType} ${event.sourceId}`,event.sourceType,event.sourceId,actorId],
  );
  let movementId = Number(movement.rows[0]?.id ?? 0);
  if (!movementId) {
    const existing = await client.query<{ id: number; account_id: number; signed_amount_cents: number; currency: Currency }>("SELECT id,account_id,signed_amount_cents,currency FROM financial_movements WHERE source_type=$1 AND source_id=$2",[event.sourceType,event.sourceId]);
    if (!existing.rowCount || Number(existing.rows[0].account_id) !== Number(mapping.rows[0].account_id) || Number(existing.rows[0].signed_amount_cents) !== signed || existing.rows[0].currency !== event.currency) throw new FinanceIntegrationError("El movimiento financiero vinculado no coincide con la operación origen.",409);
    movementId=Number(existing.rows[0].id);
  }
  if (eventRow) await client.query("UPDATE financial_source_events SET status='linked',movement_id=$1,updated_at=$2 WHERE id=$3",[movementId,now,eventRow.id]);
  else await client.query(
    `INSERT INTO financial_source_events(source_type,source_id,method,currency,amount_cents,direction,business_date,description,status,movement_id,created_at,updated_at,created_by_user_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,'linked',$9,$10,$10,$11) ON CONFLICT(source_type,source_id) DO UPDATE SET status='linked',movement_id=excluded.movement_id,updated_at=excluded.updated_at WHERE financial_source_events.status='pending'`,
    [event.sourceType,event.sourceId,event.method,event.currency,event.amountCents,event.direction,event.businessDate,event.description,movementId,now,actorId],
  );
  return { linked: true, pending: false, repeated: false, movementId };
}

async function reverseSourceEvent(client: PoolClient, sourceType: SourceType, sourceId: number, actorId: number | null, reason: string, now: string) {
  const event = await client.query<{ id:number; status:string; movement_id:number|null }>("SELECT id,status,movement_id FROM financial_source_events WHERE source_type=$1 AND source_id=$2 FOR UPDATE",[sourceType,sourceId]);
  if (!event.rowCount) return { reversed: false, pending: false };
  if (event.rows[0].status === "pending") {
    await client.query("UPDATE financial_source_events SET status='voided',updated_at=$1 WHERE id=$2",[now,event.rows[0].id]);
    return { reversed: false, pending: false };
  }
  if (event.rows[0].status === "voided") return { reversed: false, pending: false, repeated: true };
  const original = await client.query<{ id:number; scope:string; account_id:number; kind:string; signed_amount_cents:number; currency:Currency; business_date:string; description:string; source_type:string }>(
    "SELECT id,scope,account_id,kind,signed_amount_cents,currency,business_date::text AS business_date,description,source_type FROM financial_movements WHERE id=$1 FOR UPDATE",[event.rows[0].movement_id]);
  if (!original.rowCount) throw new FinanceIntegrationError("No se encontró el movimiento financiero de origen.",409);
  const reversalType = `${sourceType}_void`;
  const requestKey = `fin-${reversalType}-${sourceId}`;
  const already = await client.query<{id:number}>("SELECT id FROM financial_movements WHERE source_type=$1 AND source_id=$2",[reversalType,sourceId]);
  if (!already.rowCount) await client.query(
    `INSERT INTO financial_movements(request_key,scope,account_id,kind,signed_amount_cents,currency,business_date,occurred_at,description,reference,source_type,source_id,reverses_movement_id,created_at,created_by_user_id)
     VALUES($1,$2,$3,'adjustment',$4,$5,$6,$7,$8,$9,$10,$11,$12,$7,$13)`,
    [requestKey,original.rows[0].scope,original.rows[0].account_id,-Number(original.rows[0].signed_amount_cents),original.rows[0].currency,dateOnly(now),now,`Reversa automática: ${reason}`,`Movimiento financiero ${original.rows[0].id}`,reversalType,sourceId,original.rows[0].id,actorId],
  );
  await client.query("UPDATE financial_source_events SET status='voided',movement_id=NULL,updated_at=$1 WHERE id=$2",[now,event.rows[0].id]);
  return { reversed: true, pending: false };
}

async function loadSourceEvent(client: PoolClient, type: SourceType, id: number): Promise<SourceEvent | null> {
  if (type === "order_payment") {
    const row = await client.query<{id:number;method:string;currency:Currency;amount_cents:number;created_at:string;kind:string;voided_at:string|null}>("SELECT p.id,p.method,o.currency,p.amount_cents,p.created_at,p.kind,p.voided_at FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=$1",[id]);
    if (!row.rowCount || row.rows[0].voided_at || row.rows[0].kind === "ajuste_historico") return null;
    return {sourceType:type,sourceId:id,method:methodKey(row.rows[0].method),currency:currencyCode(row.rows[0].currency),amountCents:Number(row.rows[0].amount_cents),direction:"in",businessDate:dateOnly(row.rows[0].created_at),description:`Cobro de orden · ${row.rows[0].kind}`};
  }
  if (type === "sale") {
    const row = await client.query<{id:number;method:string;currency:Currency;total_cents:number;order_payment_cents:number;created_at:string;voided_at:string|null}>("SELECT id,method,currency,total_cents,order_payment_cents,created_at,voided_at FROM sales WHERE id=$1",[id]);
    if (!row.rowCount || row.rows[0].voided_at) return null;
    const amount=Number(row.rows[0].total_cents)-Number(row.rows[0].order_payment_cents);if(amount<=0)return null;
    return {sourceType:type,sourceId:id,method:methodKey(row.rows[0].method),currency:currencyCode(row.rows[0].currency),amountCents:amount,direction:"in",businessDate:dateOnly(row.rows[0].created_at),description:`Venta de accesorios · ${id}`};
  }
  if (type === "supplier_payment") {
    const row=await client.query<{id:number;method:string;currency:Currency;amount_cents:number;created_at:string;voided_at:string|null;purchase_order_id:number}>("SELECT sp.id,sp.method,po.currency,sp.amount_cents,sp.created_at,sp.voided_at,sp.purchase_order_id FROM supplier_payments sp JOIN purchase_orders po ON po.id=sp.purchase_order_id WHERE sp.id=$1",[id]);
    if(!row.rowCount||row.rows[0].voided_at)return null;
    return{sourceType:type,sourceId:id,method:methodKey(row.rows[0].method),currency:currencyCode(row.rows[0].currency),amountCents:Number(row.rows[0].amount_cents),direction:"out",businessDate:dateOnly(row.rows[0].created_at),description:`Pago a proveedor · compra ${row.rows[0].purchase_order_id}`};
  }
  if (type === "cash_outflow") {
    const row = await client.query<{id:number;method:string;currency:Currency;amount_cents:number;created_at:string;kind:string;label:string;voided_at:string|null}>(
      "SELECT id,method,currency,amount_cents,created_at,kind,label,voided_at FROM cash_outflows WHERE id=$1", [id],
    );
    if (!row.rowCount || row.rows[0].voided_at) return null;
    return {sourceType:type,sourceId:id,method:methodKey(row.rows[0].method),currency:currencyCode(row.rows[0].currency),amountCents:Number(row.rows[0].amount_cents),direction:"out",businessDate:dateOnly(row.rows[0].created_at),description:`${row.rows[0].kind === "retiro_propietario" ? "Retiro de propietario" : "Gasto de Caja"} · ${row.rows[0].label}`,movementKind:row.rows[0].kind === "retiro_propietario" ? "owner_withdrawal" : "expense"};
  }
  const row=await client.query<{id:number;method:string;currency:Currency;amount_cents:number;created_at:string;order_id:number}>("SELECT id,method,currency,amount_cents,created_at,order_id FROM order_resolutions WHERE id=$1 AND kind='refund'",[id]);
  if(!row.rowCount)return null;
  return{sourceType:type,sourceId:id,method:methodKey(row.rows[0].method),currency:currencyCode(row.rows[0].currency),amountCents:Number(row.rows[0].amount_cents),direction:"out",businessDate:dateOnly(row.rows[0].created_at),description:`Devolución de orden · ${row.rows[0].order_id}`};
}

async function scanAllSources(client: PoolClient, actorId: number | null, now: string) {
  const sources: Array<[SourceType,string]> = [
    ["order_payment",`SELECT p.id FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico' ORDER BY p.id`],
    ["sale",`SELECT id FROM sales WHERE voided_at IS NULL AND total_cents>order_payment_cents ORDER BY id`],
    ["supplier_payment",`SELECT sp.id FROM supplier_payments sp JOIN purchase_orders po ON po.id=sp.purchase_order_id WHERE sp.voided_at IS NULL ORDER BY sp.id`],
    ["refund",`SELECT id FROM order_resolutions WHERE kind='refund' ORDER BY id`],
    ["cash_outflow",`SELECT id FROM cash_outflows WHERE voided_at IS NULL ORDER BY id`],
  ];
  let linked=0,pending=0;
  for(const [type,sqlText] of sources){const ids=await client.query<{id:number}>(sqlText);for(const row of ids.rows){const event=await loadSourceEvent(client,type,Number(row.id));if(!event)continue;const result=await appendSourceEvent(client,event,actorId,now);if(result.linked)linked++;if(result.pending)pending++;}}
  return{linked,pending};
}

export async function readFinancialIntegrations(database: Database, selected: "business"|"personal") {
  if(selected!=="business")return{mappings:[],pending:[],paymentMethods:[]};
  const { mappings, pending, paymentMethods } = await database.transaction(async client => {
    const mappings = await client.query(`SELECT m.id,m.source_type,m.method,m.currency,m.account_id,a.name AS account_name,m.active FROM financial_source_account_mappings m JOIN financial_accounts a ON a.id=m.account_id WHERE m.active=1 ORDER BY m.source_type,m.currency,m.method`);
    const pending = await client.query(`SELECT source_type,method,currency,COUNT(*)::integer AS count,COALESCE(SUM(amount_cents),0) AS amount_cents FROM financial_source_events WHERE status='pending' GROUP BY source_type,method,currency ORDER BY source_type,currency,method`);
    const paymentMethods = await client.query(`SELECT key,label,active FROM payment_methods WHERE active=1 OR key IN (SELECT method FROM financial_source_account_mappings) ORDER BY active DESC,sort,label`);
    return { mappings, pending, paymentMethods };
  });
  return{mappings:mappings.rows,pending:pending.rows.map(row=>({...row,count:Number(row.count),amount_cents:Number(row.amount_cents)})),paymentMethods:paymentMethods.rows};
}

export async function setFinancialSourceAccountMapping(database: Database, action: Record<string,unknown>, actor: WorkshopActor) {
  if(!actor.permissions.includes("*")&&!actor.permissions.includes("finance.write"))throw new FinanceIntegrationError("Tu cuenta no puede configurar integraciones financieras.",403);
  const type=action.sourceType as SourceType;if(!sourceTypes.has(type))throw new FinanceIntegrationError("Elige el origen operativo que deseas vincular.");
  const method=methodKey(action.method),currency=currencyCode(action.currency),accountId=identifier(action.accountId),now=new Date().toISOString();
  return database.transaction(async client=>{
    const account=await client.query<{currency:Currency;scope:string;active:number}>("SELECT currency,scope,active FROM financial_accounts WHERE id=$1 FOR UPDATE",[accountId]);
    if(!account.rowCount||account.rows[0].scope!=="business"||!account.rows[0].active||account.rows[0].currency!==currency)throw new FinanceIntegrationError("Selecciona una cuenta empresarial activa con la misma moneda.",409);
    const saved=await client.query<{id:number}>(`INSERT INTO financial_source_account_mappings(source_type,method,currency,account_id,active,created_at,updated_at,created_by_user_id)
      VALUES($1,$2,$3,$4,1,$5,$5,$6) ON CONFLICT(source_type,method,currency) DO UPDATE SET account_id=excluded.account_id,active=1,updated_at=excluded.updated_at,created_by_user_id=excluded.created_by_user_id RETURNING id`,[type,method,currency,accountId,now,actor.id]);
    const result=await scanAllSources(client,actor.id,now);
    await client.query("INSERT INTO audit_log(entity,entity_id,action,detail,created_at,actor_user_id) VALUES('finance_source_mapping',$1,'configured',$2,$3,$4)",[Number(saved.rows[0].id),JSON.stringify({sourceType:type,method,currency,accountId,synchronized:result}),now,actor.id]);
    return{id:Number(saved.rows[0].id),...result};
  });
}

export async function syncFinancialSourceAfterWorkshopMutation(database: Database, action: Record<string,unknown>, resultBody: Record<string,unknown>, actorId: number) {
  const now=new Date().toISOString();
  return database.transaction(async client=>{
    const resultId=Number(resultBody.id);
    if(action.action==="payment"||action.action==="createOrder"){
      const key=String(action.requestKey??"")+(action.action==="createOrder"?"-deposit":"");const row=await client.query<{id:number}>("SELECT id FROM payments WHERE request_key=$1",[key]);if(row.rowCount){const event=await loadSourceEvent(client,"order_payment",Number(row.rows[0].id));if(event)return appendSourceEvent(client,event,actorId,now);}
    }
    if (action.action === "createReception" && Array.isArray(resultBody.orderIds)) {
      let linked = 0, pending = 0;
      for (const rawOrderId of resultBody.orderIds) {
        const orderId = Number(rawOrderId);
        if (!Number.isSafeInteger(orderId) || orderId < 1) continue;
        const payment = await client.query<{id:number}>(
          "SELECT p.id FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.id=$1 AND p.request_key=o.creation_key||'-deposit' AND p.voided_at IS NULL AND p.kind<>'ajuste_historico'",
          [orderId],
        );
        if (!payment.rowCount) continue;
        const event = await loadSourceEvent(client, "order_payment", Number(payment.rows[0].id));
        if (!event) continue;
        const result = await appendSourceEvent(client, event, actorId, now);
        if (result.linked) linked++;
        if (result.pending) pending++;
      }
      return { linked: linked > 0, pending: pending > 0, repeated: false };
    }
    if(action.action==="voidPayment"&&Number.isSafeInteger(resultId)&&resultId>0)return reverseSourceEvent(client,"order_payment",resultId,actorId,"Anulación del cobro",now);
    if(action.action==="createSale"&&Number.isSafeInteger(resultId)&&resultId>0){
      const event=await loadSourceEvent(client,"sale",resultId);
      const saleResult=event ? await appendSourceEvent(client,event,actorId,now) : {linked:false,pending:false,repeated:false};
      const payment=await client.query<{id:number}>("SELECT p.id FROM payments p JOIN sales s ON p.request_key=s.creation_key||'-order' WHERE s.id=$1 AND p.voided_at IS NULL",[resultId]);
      if(payment.rowCount){const paymentEvent=await loadSourceEvent(client,"order_payment",Number(payment.rows[0].id));if(paymentEvent)await appendSourceEvent(client,paymentEvent,actorId,now);}
      return saleResult;
    }
    if(action.action==="voidSale"&&Number.isSafeInteger(resultId)&&resultId>0){const reversed=await reverseSourceEvent(client,"sale",resultId,actorId,"Anulación de la venta",now);const payment=await client.query<{id:number}>(`SELECT p.id FROM payments p JOIN sales s ON p.request_key=s.creation_key||'-order' WHERE s.id=$1 AND p.voided_at IS NOT NULL`,[resultId]);if(payment.rowCount)await reverseSourceEvent(client,"order_payment",Number(payment.rows[0].id),actorId,"Anulación de venta con pago de orden",now);return reversed;}
    if(action.action==="recordSupplierPayment"&&Number.isSafeInteger(resultId)&&resultId>0){const event=await loadSourceEvent(client,"supplier_payment",resultId);if(event)return appendSourceEvent(client,event,actorId,now);}
    if(action.action==="resolveOrder"&&Number(resultBody.refundId)>0){const event=await loadSourceEvent(client,"refund",Number(resultBody.refundId));if(event)return appendSourceEvent(client,event,actorId,now);}
    if ((action.action === "recordCashOutflow" || action.action === "payRecurringOccurrence") && Number.isSafeInteger(resultId) && resultId > 0) {
      const event = await loadSourceEvent(client, "cash_outflow", resultId);
      if (event) return appendSourceEvent(client, event, actorId, now);
    }
    if (action.action === "voidCashOutflow" && Number.isSafeInteger(resultId) && resultId > 0) {
      return reverseSourceEvent(client, "cash_outflow", resultId, actorId, "Anulación del egreso de Caja", now);
    }
    return{linked:false,pending:false,repeated:false};
  });
}
