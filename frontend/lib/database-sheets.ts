import { canReadData, type WorkshopDataScope } from './access';

export type SheetId = 'orders'|'quotes'|'products'|'sales'|'payments'|'parts'|'suppliers'|'partQuotes'|'priceRequests'|'brands'|'models'|'services'|'methods';
export type SheetRecord = Record<string, unknown> & { id: number };
export type SheetColumn = { key: string; label: string; kind?: 'money'|'date'|'boolean'|'number'|'suppliers'|'method'|'order'|'brand'; editable?: boolean; required?: boolean; max?: number; options?: { value: string; label: string }[] };
export type SheetDefinition = { id: SheetId; label: string; singular: string; scope?: WorkshopDataScope; columns: SheetColumn[] };
const text = (key: string, label: string, max = 120, required = false): SheetColumn => ({ key, label, editable: true, max, required });
const number = (key: string, label: string): SheetColumn => ({ key, label, kind: 'number', editable: true });
const money = (key: string, label: string, editable = false): SheetColumn => ({ key, label, kind: 'money', editable });
const active: SheetColumn = { key: 'active', label: 'Estado', kind: 'boolean', editable: true };
const order: SheetColumn = { key: 'orderId', label: 'Orden', kind: 'order' };
const date: SheetColumn = { key: 'createdAt', label: 'Fecha', kind: 'date' };
const person = [text('firstName','Nombre',100,true), text('lastName','Apellido',100,true), text('phone','Teléfono',40)];
const equipment = [text('brand','Marca',80,true), text('model','Modelo',100,true)];
const note = text('notes','Notas',1000);
export const databaseSheets: SheetDefinition[] = [
  {id:'orders',label:'Órdenes',singular:'orden',scope:'orders',columns:[{key:'id',label:'Folio',kind:'order'},...person,...equipment,{key:'status',label:'Estado'},text('problem','Problema',3000),text('repairType','Servicio',150,true),money('totalCents','Total'),money('paidCents','Cobrado'),money('dueCents','Adeudo'),text('technician','Técnico'),number('warrantyDays','Garantía (días)'),note,date]},
  {id:'quotes',label:'Presupuestos',singular:'presupuesto',scope:'quotes',columns:[{key:'id',label:'Folio'},...person,...equipment,text('repairType','Servicio',150,true),money('totalCents','Total'),{key:'convertedOrderId',label:'Orden creada',kind:'order'},note,date]},
  {id:'products',label:'Productos',singular:'producto',scope:'inventory',columns:[text('name','Producto',120,true),text('sku','Código',80),text('category','Categoría',80),{key:'supplierIds',label:'Proveedores',kind:'suppliers',editable:true},money('priceCents','Precio de venta',true),money('costCents','Costo de compra',true),{key:'currency',label:'Moneda'}, {key:'stock',label:'Existencia',kind:'number'},number('minimumStock','Mínimo'),active,text('glassCompatibility','Compatibilidad',1000)]},
  {id:'sales',label:'Ventas',singular:'venta',scope:'pos',columns:[{key:'id',label:'Folio'},date,{key:'itemsLabel',label:'Productos'},order,money('totalCents','Total'),{key:'method',label:'Método',kind:'method'},{key:'voidedAt',label:'Anulada',kind:'date'},note]},
  {id:'payments',label:'Pagos',singular:'pago',scope:'payments',columns:[{key:'id',label:'Pago'},order,{key:'customerName',label:'Cliente'},money('amountCents','Importe'),{key:'currency',label:'Moneda'},{key:'kind',label:'Concepto'},{key:'method',label:'Método',kind:'method'},{key:'voidedAt',label:'Anulado',kind:'date'},note,date]},
  {id:'parts',label:'Refacciones',singular:'refacción',scope:'parts',columns:[text('name','Refacción',150,true),order,{key:'supplier',label:'Proveedor'},{key:'status',label:'Estado'},money('internalCostCents','Costo'),text('quality','Calidad',100),text('note','Notas',1000)]},
  {id:'suppliers',label:'Proveedores',singular:'proveedor',scope:'suppliers',columns:[text('name','Proveedor',120,true),text('phone','Teléfono',40),{key:'suppliesAccessories',label:'Accesorios',kind:'boolean',editable:true},{key:'suppliesParts',label:'Refacciones',kind:'boolean',editable:true},active,note]},
  {id:'partQuotes',label:'Precios de piezas',singular:'precio de pieza',scope:'parts',columns:[text('partName','Pieza',150,true),{key:'supplierName',label:'Proveedor'},...equipment,text('quality','Calidad',100),{key:'availability',label:'Disponibilidad',editable:true,options:[{value:'por_confirmar',label:'Por confirmar'},{value:'disponible',label:'Disponible'},{value:'agotada',label:'Agotada'},{value:'bajo_pedido',label:'Bajo pedido'}]},money('costCents','Costo',true),money('clientPriceCents','Precio ofrecido',true),{key:'currency',label:'Moneda'},text('warranty','Garantía',120),note]},
  {id:'priceRequests',label:'Solicitudes',singular:'solicitud',scope:'parts',columns:[{key:'id',label:'Solicitud'},text('partName','Pieza',150,true),...equipment,{key:'status',label:'Estado'}, {key:'supplierNames',label:'Proveedores'},order,note,date]},
  {id:'brands',label:'Marcas',singular:'marca',columns:[text('name','Marca',80,true),active,number('sort','Orden')]},
  {id:'models',label:'Modelos',singular:'modelo',columns:[text('name','Modelo',100,true),{key:'brandId',label:'Marca',kind:'brand',editable:true},active,number('sort','Orden')]},
  {id:'services',label:'Servicios',singular:'servicio',columns:[text('name','Servicio',120,true),money('basePriceCents','Precio base',true),{key:'currency',label:'Moneda'},number('warrantyDays','Garantía (días)'),active,number('sort','Orden')]},
  {id:'methods',label:'Métodos de pago',singular:'método de pago',columns:[text('label','Método de pago',80,true),active,number('sort','Orden')]},
];
export const getSheet = (id: string) => databaseSheets.find(sheet => sheet.id === id);
export const canReadSheet = (sheet: SheetDefinition, permissions: readonly string[]) => (permissions.includes('*') || permissions.includes('admin.manage')) && (!sheet.scope || canReadData(sheet.scope, permissions));
