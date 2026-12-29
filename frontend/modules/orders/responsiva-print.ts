'use client';

import { folio, type RecordData } from '@/lib/types';

const consentSections = [
  ['Procedimiento y cuidados', 'Autorizo únicamente el servicio descrito en mi orden. Salvacel lo realizará con personal con experiencia, herramienta adecuada y cuidado técnico. Si el servicio requiere abrir el equipo, se me explicará el procedimiento y se solicitará mi autorización antes de abrirlo.'],
  ['Estado del equipo', 'Entiendo que el desgaste, golpes, humedad o intervenciones previas pueden afectar el equipo. Si durante el servicio se identifica un riesgo particular o una condición no visible al recibirlo, Salvacel me lo explicará antes de continuar con el procedimiento correspondiente.'],
  ['Funciones que no pudieron revisarse', 'Entiendo que, si la falla principal o el estado del equipo impiden comprobar alguna función, quedará anotado en la orden o en el registro de recepción. Una función no comprobada no se considera ni funcional ni dañada. Si aparece una falla adicional, Salvacel la documentará y revisará su posible causa. Detectarla después del servicio no demuestra, por sí solo, cuándo ni por qué se produjo.'],
  ['Hallazgos y trabajos adicionales', 'Entiendo que Salvacel no asume el costo de corregir fallas preexistentes o ajenas al servicio que no le sean atribuibles. Si se requiere un trabajo o cobro adicional, se me explicará y deberá contar con mi autorización previa. Si solo solicité diagnóstico, no autorizo reparaciones ni cambio de piezas. Esta firma no autoriza borrar datos.'],
  ['Responsabilidad y aceptación', 'Confirmo que recibí una explicación del procedimiento y de los riesgos descritos, y que pude hacer preguntas. Autorizo el servicio indicado en la orden vinculada. Mi aceptación no exime a Salvacel de los daños atribuibles a su intervención ni limita mis derechos o la garantía aplicable.'],
] as const;

const sheetStyle = `
  @page { size: letter; margin: 12mm; }
  * { box-sizing: border-box; }
  body { color: #18212c; background: #eef1f4; margin: 0; font: 10pt/1.35 Arial, sans-serif; }
  main { position: relative; isolation: isolate; margin: 16px auto; max-width: 192mm; background: white;
    padding: 8mm; border: 1px solid #aeb8c2; color: #18212c; }
  .mark { position: absolute; z-index: -1; opacity: .14; width: 68%; top: 47%; left: 16%; }
  header { display: flex; align-items: center; gap: 6mm; padding-bottom: 4mm; border-bottom: 1px solid #aeb8c2; }
  header img { width: 35mm; max-height: 16mm; object-fit: contain; }
  h1 { font: bold 20pt/1.06 Georgia, serif; margin: 0; color: #183650; }
  .actions { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; justify-content: center;
    padding: 10px; background: #fff; border-bottom: 1px solid #aeb8c2; font: 14px Arial, sans-serif; }
  button { padding: 8px 14px; font: inherit; }
  dl { display: grid; grid-template-columns: 2fr 1fr; gap: 2mm 6mm; padding-block: 3mm; margin: 0; overflow-wrap: anywhere; }
  dl div:last-child { grid-column: 1/-1; }
  dt { font-size: 8pt; font-weight: bold; color: #526170; text-transform: uppercase; }
  dd { margin: 0; font-weight: bold; }
  h2 { color: #183650; font-size: 10.5pt; margin: 3mm 0 0; break-after: avoid; }
  p { margin: 1mm 0; }
  section { break-inside: avoid; }
  footer { display: grid; grid-template-columns: 2fr 1fr; gap: 12mm; margin-top: 10mm; break-inside: avoid; }
  footer span { border-top: 1px solid #526170; padding-top: 1mm; }
  @media screen and (max-width: 520px) { main { margin-inline: 6px; padding: 14px; } header img { width: 26mm; } h1 { font-size: 16pt; } }
  @media print { html, body { background: #fff; } .actions { display: none; } main { max-width: none; margin: 0; } }
`;

export function openResponsiva(order: RecordData) {
  const popup = window.open('', '_blank');
  if (!popup) return false;
  popup.opener = null;
  const doc = popup.document;
  doc.documentElement.lang = 'es';
  const orderFolio = folio(order.id);
  doc.title = 'Responsiva ' + orderFolio;
  const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, copy = '') => {
    const node = doc.createElement(tag);
    node.textContent = copy;
    parent.append(node);
    return node;
  };
  add(doc.head, 'style', sheetStyle);
  const actions = add(doc.body, 'div');
  actions.className = 'actions';
  const button = add(actions, 'button', 'Imprimir en hoja carta');
  button.type = 'button';
  button.onclick = () => popup.print();
  add(actions, 'span', 'Selecciona la impresora HP para la responsiva.');
  const main = add(doc.body, 'main');
  const logoUrl = new URL('/salvacel-logo.png', location.origin).href;
  const watermark = add(main, 'img');
  watermark.className = 'mark'; watermark.alt = ''; watermark.src = logoUrl;
  const header = add(main, 'header');
  const logo = add(header, 'img');
  logo.alt = 'Salvacel'; logo.src = logoUrl;
  add(header, 'h1', 'Responsiva y consentimiento de servicio');
  const info = add(main, 'dl');
  const fields = [
    ['Cliente', [order.firstName, order.lastName].filter(Boolean).join(' ')],
    ['Folio de la orden', orderFolio],
    ['Equipo y servicio', [order.brand, order.model].filter(Boolean).join(' ') + (order.repairType ? ' · ' + order.repairType : '')],
  ];
  for (const [label, value] of fields) {
    const row = add(info, 'div');
    add(row, 'dt', label);
    add(row, 'dd', value || 'Sin dato');
  }
  add(main, 'p', 'Esta responsiva complementa la orden indicada. En esa orden constan el servicio, el precio, el estado de recepción del equipo y las condiciones acordadas.');
  for (const [heading, copy] of consentSections) {
    const section = add(main, 'section');
    add(section, 'h2', heading);
    add(section, 'p', copy);
  }
  const signature = add(main, 'footer');
  add(signature, 'span', 'Firma del cliente');
  add(signature, 'span', 'Fecha de firma');
  return true;
}
