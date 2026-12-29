import { getDatabase } from '@/db';
import { getSheet, type SheetId } from '@/shared/database-sheets';

const tables: Record<SheetId, string> = {orders:'orders',quotes:'quotes',products:'products',sales:'sales',payments:'payments',parts:'part_requests',suppliers:'suppliers',partQuotes:'part_quotes',priceRequests:'price_requests',brands:'brands',models:'device_models',services:'services',methods:'payment_methods'};
const queries: Record<SheetId,string> = {
  orders:`SELECT to_jsonb(o)-'unlock_code'-'creation_key' || jsonb_build_object('total_cents',COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents),'paid_cents',p.paid,'due_cents',COALESCE(o.customer_total_cents,o.service_cents+o.parts_cents+o.review_cents)-p.paid) AS record FROM orders o CROSS JOIN LATERAL (SELECT COALESCE(SUM(amount_cents),0) AS paid FROM payments WHERE order_id=o.id AND voided_at IS NULL) p`,
  quotes:`SELECT to_jsonb(q)-'creation_key' || jsonb_build_object('total_cents',q.service_cents+q.parts_cents+q.review_cents,'converted_order_id',o.id) AS record FROM quotes q LEFT JOIN orders o ON o.quote_id=q.id`,
  products:`SELECT to_jsonb(p) || jsonb_build_object('supplier_ids',COALESCE((SELECT jsonb_agg(ps.supplier_id ORDER BY ps.supplier_id) FROM product_suppliers ps WHERE ps.product_id=p.id),'[]'::jsonb),'supplier_names',COALESCE((SELECT string_agg(s.name,', ') FROM product_suppliers ps JOIN suppliers s ON s.id=ps.supplier_id WHERE ps.product_id=p.id),'')) AS record FROM products p`,
  sales:`SELECT to_jsonb(s)-'creation_key' || jsonb_build_object('items_label',COALESCE((SELECT string_agg(si.quantity||' × '||si.product_name,', ') FROM sale_items si WHERE si.sale_id=s.id),'')) AS record FROM sales s`,
  payments:`SELECT to_jsonb(p)-'request_key' || jsonb_build_object('currency',o.currency,'customer_name',o.first_name||' '||o.last_name) AS record FROM payments p JOIN orders o ON o.id=p.order_id`,
  parts:`SELECT to_jsonb(p) || jsonb_build_object('currency',o.currency) AS record FROM part_requests p JOIN orders o ON o.id=p.order_id`,
  suppliers:`SELECT to_jsonb(s) AS record FROM suppliers s`,
  partQuotes:`SELECT to_jsonb(q) || jsonb_build_object('supplier_name',s.name) AS record FROM part_quotes q JOIN suppliers s ON s.id=q.supplier_id`,
  priceRequests:`SELECT to_jsonb(r)-'request_key' || jsonb_build_object('order_id',p.order_id,'supplier_names',COALESCE((SELECT string_agg(s.name,', ') FROM price_request_suppliers ps JOIN suppliers s ON s.id=ps.supplier_id WHERE ps.price_request_id=r.id),'')) AS record FROM price_requests r LEFT JOIN part_requests p ON p.id=r.part_request_id`,
  brands:`SELECT to_jsonb(b) AS record FROM brands b`,
  models:`SELECT to_jsonb(m) || jsonb_build_object('brand_name',b.name) AS record FROM device_models m JOIN brands b ON b.id=m.brand_id`,
  services:`SELECT to_jsonb(s) AS record FROM services s`,
  methods:`SELECT to_jsonb(m) AS record FROM payment_methods m`,
};
export class DatabaseSheetError extends Error { constructor(message:string, readonly status=400){super(message);} }
const snake = (key:string) => key.replace(/[A-Z]/g,letter=>'_'+letter.toLowerCase());
const camel = (row:Record<string,unknown>) => Object.fromEntries(Object.entries(row).map(([key,value])=>[key.replace(/_([a-z])/g,(_,letter:string)=>letter.toUpperCase()),value]));

export async function readDatabaseSheet(id:SheetId, params:URLSearchParams){
  const offset=Number(params.get('offset')||0),limit=50,query=(params.get('q')||'').trim().slice(0,200),orderId=params.get('orderId');
  if(!Number.isSafeInteger(offset)||offset<0)throw new DatabaseSheetError('Página inválida.');
  if(orderId&&(!/^\d+$/.test(orderId)||Number(orderId)<1))throw new DatabaseSheetError('Orden inválida.');
  const filter=params.get('supplierType');
  const conditions=[`record::text ILIKE $1`];
  if(id==='suppliers'&&filter==='accessories')conditions.push(`(record->>'supplies_accessories')::integer=1`);
  if(id==='suppliers'&&filter==='parts')conditions.push(`(record->>'supplies_parts')::integer=1`);
  if(orderId&&(id==='payments'||id==='parts'))conditions.push(`(record->>'order_id')::bigint=$4`);
  const where=conditions.join(' AND '),search='%'+query.replace(/[\\%_]/g,'\\$&')+'%';
  return getDatabase().transaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const values:unknown[]=[search,limit,offset];if(conditions.length&&where.includes('$4'))values.push(Number(orderId));
    const result=await client.query(`WITH source AS (${queries[id]}), filtered AS (SELECT record FROM source WHERE ${where}) SELECT (SELECT count(*)::integer FROM filtered) AS total,COALESCE((SELECT jsonb_agg(record) FROM (SELECT record FROM filtered ORDER BY ${['products','suppliers','brands','models','services'].includes(id)?`record->>'name',`:''}(record->>'id')::bigint DESC LIMIT $2 OFFSET $3) page),'[]'::jsonb) AS items`,values);
    return {items:(result.rows[0].items as Record<string,unknown>[]).map(camel),total:Number(result.rows[0].total),offset,limit};
  });
}

export async function editDatabaseCell(id:SheetId, body:Record<string,unknown>){
  const sheet=getSheet(id)!,field=sheet.columns.find(column=>column.key===body.field&&column.editable);
  if(!field)throw new DatabaseSheetError('Este dato se calcula o requiere su acción específica.');
  const recordId=Number(body.id);if(!Number.isSafeInteger(recordId)||recordId<1)throw new DatabaseSheetError('Registro inválido.');
  const database=getDatabase(),table=tables[id],column=snake(field.key);
  return database.transaction(async client=>{
    const result=await client.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`,[recordId]),row=result.rows[0];
    if(!row)throw new DatabaseSheetError('El registro ya no existe.',404);
    let previous:unknown=row[column];
    if(field.key==='supplierIds')previous=(await client.query('SELECT supplier_id FROM product_suppliers WHERE product_id=$1 ORDER BY supplier_id',[recordId])).rows.map(r=>r.supplier_id);
    if(JSON.stringify(previous)!==JSON.stringify(body.expected))throw new DatabaseSheetError('Este dato cambió desde que comenzaste a editar. Conserva tu captura y vuelve a abrir la celda actualizada.',409);
    let value:unknown=body.value;
    if(field.kind==='money'||field.kind==='number'){
      const nullable=id==='products'&&['priceCents','costCents','minimumStock'].includes(field.key)||id==='partQuotes'&&field.key==='clientPriceCents';
      if(value===null&&nullable){/* Unknown values stay unknown. */}
      else if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>(field.key==='warrantyDays'?3650:field.kind==='money'?100000000:1000000)||(id==='products'&&field.key==='priceCents'&&value===0))throw new DatabaseSheetError('Escribe una cantidad válida; los precios de venta deben ser mayores que cero.');
    }else if(field.kind==='boolean'){
      if(value!==0&&value!==1)throw new DatabaseSheetError('Estado inválido.');
      if(id==='suppliers'&&field.key.startsWith('supplies')&&!value&&!row[field.key==='suppliesParts'?'supplies_accessories':'supplies_parts'])throw new DatabaseSheetError('El proveedor debe ofrecer accesorios, refacciones o ambos.');
    }else if(field.kind==='brand'){
      if(!Number.isSafeInteger(value)||!(await client.query('SELECT id FROM brands WHERE id=$1 AND active=1',[value])).rowCount)throw new DatabaseSheetError('Selecciona una marca activa.');
    }else if(field.kind==='suppliers'){
      if(!Array.isArray(value)||value.length>30||value.some(v=>typeof v!=='number'||!Number.isSafeInteger(v)||v<1)||new Set(value).size!==value.length)throw new DatabaseSheetError('Selecciona proveedores válidos.');
      const matched=await client.query('SELECT id FROM suppliers WHERE id=ANY($1::integer[]) AND ((active=1 AND supplies_accessories=1) OR id=ANY($2::integer[]))',[value,previous]);
      if(matched.rowCount!==value.length)throw new DatabaseSheetError('Un proveedor ya no está disponible para accesorios.',409);
      await client.query('DELETE FROM product_suppliers WHERE product_id=$1',[recordId]);
      for(const supplierId of value)await client.query('INSERT INTO product_suppliers(product_id,supplier_id,created_at) VALUES($1,$2,$3)',[recordId,supplierId,new Date().toISOString()]);
    }else{
      if(typeof value!=='string')throw new DatabaseSheetError('Escribe un valor válido.');value=value.trim();
      if((field.required&&!value)||(value as string).length>(field.max||120))throw new DatabaseSheetError(`${field.label}: revisa el texto y su longitud.`);
      if(field.options&&!field.options.some(option=>option.value===value))throw new DatabaseSheetError('Selecciona una opción válida.');
      if(field.key==='phone'&&value&&(!/^[+\d\s().-]+$/.test(value as string)||(value as string).replace(/\D/g,'').length<7))throw new DatabaseSheetError('Escribe un teléfono válido o déjalo vacío.');
      if(id==='products'&&field.key==='sku'&&value&&(await client.query('SELECT id FROM products WHERE lower(sku)=lower($1) AND id<>$2',[value,recordId])).rowCount)throw new DatabaseSheetError('Ya existe un producto con ese código.',409);
    }
    if(id==='quotes'&&(await client.query('SELECT id FROM orders WHERE quote_id=$1',[recordId])).rowCount)throw new DatabaseSheetError('Este presupuesto ya se convirtió en orden; conserva su historial.',409);
    const updates=field.kind==='suppliers'?[]:[`${column}=$1`],values:unknown[]=field.kind==='suppliers'?[]:[value];
    if('revision' in row)updates.push('revision=revision+1');
    if('updated_at' in row){values.push(new Date().toISOString());updates.push(`updated_at=$${values.length}`);}
    values.push(recordId);await client.query(`UPDATE ${table} SET ${updates.join(',')} WHERE id=$${values.length}`,values);
    return recordId;
  });
}

export async function deleteDatabaseProducts(ids:unknown, actorId:number){
  if(!Array.isArray(ids)||ids.length<1||ids.length>200||ids.some(id=>!Number.isSafeInteger(id)||Number(id)<1)||new Set(ids).size!==ids.length)
    throw new DatabaseSheetError('Selecciona entre 1 y 200 productos válidos.');
  const productIds=ids as number[],database=getDatabase(),now=new Date().toISOString();
  return database.transaction(async client=>{
    const locked=await client.query<{id:number}>(`SELECT id FROM products WHERE id=ANY($1::integer[]) ORDER BY id FOR UPDATE`,[productIds]);
    if(locked.rowCount!==productIds.length)throw new DatabaseSheetError('Algún producto ya no existe. Actualiza la lista antes de continuar.',409);
    let deleted=0,archived=0;
    for(const {id} of locked.rows){
      const history=await client.query<{used:boolean}>(`SELECT
        EXISTS(SELECT 1 FROM sale_items WHERE product_id=$1)
        OR EXISTS(SELECT 1 FROM purchase_order_items WHERE product_id=$1)
        OR EXISTS(SELECT 1 FROM stock_movements WHERE product_id=$1) AS used`,[id]);
      const used=history.rows[0]?.used===true;
      if(used){
        await client.query(`UPDATE products SET active=0,revision=revision+1,updated_at=$1 WHERE id=$2 AND active<>0`,[now,id]);
        archived+=1;
      }else{
        await client.query(`DELETE FROM products WHERE id=$1`,[id]);
        deleted+=1;
      }
      await client.query(`INSERT INTO audit_log (entity,entity_id,action,detail,created_at,actor_user_id) VALUES ('product',$1,$2,$3,$4,$5)`,[
        id,used?'archived_from_catalog':'deleted_from_catalog',used?'Se retiró del catálogo para conservar operaciones históricas.':'Eliminado del catálogo por solicitud del administrador.',now,actorId,
      ]);
    }
    return {selected:productIds.length,deleted,archived};
  });
}
