import { authorize, auditActorAction, isSameOriginRequest } from '@/backend/http/auth';
import { getDatabase } from '@/db';
import { canReadSheet, getSheet } from '@/shared/database-sheets';
import { DatabaseSheetError, deleteDatabaseProducts, editDatabaseCell, readDatabaseSheet } from '@/backend/http/database-sheets';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function GET(request:Request){
  const {actor,response}=await authorize(request,'admin.manage');if(response||!actor)return response!;
  const params=new URL(request.url).searchParams,sheet=getSheet(params.get('sheet')||'');
  if(!sheet)return json({error:'Hoja desconocida.'},400);
  if(!canReadSheet(sheet,actor.permissions))return json({error:'Tu cuenta no tiene acceso a esta hoja.'},403);
  try{return json(await readDatabaseSheet(sheet.id,params));}catch(error){return json({error:error instanceof DatabaseSheetError?error.message:'No se pudo cargar la hoja.'},error instanceof DatabaseSheetError?error.status:503);}
}
export async function PATCH(request:Request){
  if(!isSameOriginRequest(request))return json({error:'Origen no permitido.'},403);
  const {actor,response}=await authorize(request,'admin.manage');if(response||!actor)return response!;
  if(Number(request.headers.get('content-length')||0)>20000)return json({error:'Solicitud demasiado grande.'},413);
  let body:Record<string,unknown>;try{body=await request.json();}catch{return json({error:'Datos inválidos.'},400);}
  if(!body||typeof body!=='object'||Array.isArray(body))return json({error:'Datos inválidos.'},400);
  const sheet=getSheet(String(body.sheet||''));if(!sheet)return json({error:'Hoja desconocida.'},400);
  if(!canReadSheet(sheet,actor.permissions))return json({error:'Tu cuenta no tiene acceso a esta hoja.'},403);
  const required:Partial<Record<typeof sheet.id,string>>={orders:'orders.write',quotes:'quotes.write',sales:'pos.write',payments:'payments.write',parts:'parts.write',partQuotes:'parts.write',priceRequests:'parts.write'};
  const permission=required[sheet.id];if(permission){const check=await authorize(request,permission);if(check.response)return check.response;}
  try{return await getDatabase().transaction(async()=>{const id=await editDatabaseCell(sheet.id,body);await auditActorAction(actor,`database:${sheet.id}:${String(body.field)}`,id);return json({ok:true,id});});}catch(error){return json({error:error instanceof DatabaseSheetError?error.message:'No se guardó el cambio. Vuelve a intentarlo.'},error instanceof DatabaseSheetError?error.status:503);}
}
export async function DELETE(request:Request){
  if(!isSameOriginRequest(request))return json({error:'Origen no permitido.'},403);
  const {actor,response}=await authorize(request,'inventory.write');if(response||!actor)return response!;
  if(Number(request.headers.get('content-length')||0)>20000)return json({error:'Solicitud demasiado grande.'},413);
  let body:Record<string,unknown>;try{body=await request.json();}catch{return json({error:'Datos inválidos.'},400);}
  if(!body||typeof body!=='object'||Array.isArray(body)||body.sheet!=='products')return json({error:'Solo puedes eliminar productos desde esta acción.'},400);
  const sheet=getSheet('products');if(!sheet||!canReadSheet(sheet,actor.permissions))return json({error:'Tu cuenta no tiene acceso al inventario.'},403);
  try{return json(await deleteDatabaseProducts(body.ids,actor.id));}
  catch(error){return json({error:error instanceof DatabaseSheetError?error.message:'No se pudieron eliminar los productos. No se aplicaron cambios.'},error instanceof DatabaseSheetError?error.status:503);}
}
