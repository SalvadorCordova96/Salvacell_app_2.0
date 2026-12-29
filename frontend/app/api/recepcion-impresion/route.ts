import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Item = { id: number; folio: string; responsiva: boolean; tickets?: boolean };
const reply = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const dateKey = (s: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Tijuana', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(s));

function printLocal(record: object, simulate: boolean) {
  const root = join(homedir(), 'Documents', 'TecAssistant-Local');
  const argv = [join(root, 'imprimir_desde_salvacell.py'), ...(simulate ? ['--simular'] : [])];
  return new Promise<object>((resolve, reject) => {
    const child = spawn(join(root, '.venv', 'Scripts', 'python.exe'), argv, {
      cwd: root, windowsHide: true, stdio: ['pipe','pipe','ignore'],
    });
    let stdout = '';
    const alarm = setTimeout(() => { child.kill(); reject(new Error('No se confirmó el envío.')); }, 115000);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { if (stdout.length < 32000) stdout += chunk; });
    child.on('error', (error) => { clearTimeout(alarm); reject(error); });
    child.stdin.on('error', () => undefined);
    child.on('close', (code) => {
      clearTimeout(alarm);
      try { if (code !== 0) throw new Error(); resolve(JSON.parse(stdout)); }
      catch { reject(new Error('No se confirmó el envío.')); }
    });
    child.stdin.end(JSON.stringify(record), 'utf8');
  });
}

export async function POST(request: Request) {
  const mode = process.env.SALVACELL_RECEPTION_PRINT;
  if (mode !== '1' && mode !== 'simular') return reply({ error: 'La impresión automática no está activa en esta instalación.' }, 503);
  const origin = mode === '1' ? 'http://127.0.0.1:4530' : 'http://127.0.0.1:4536';
  const accepted = [origin, origin.replace('127.0.0.1','localhost')];
  if (!accepted.includes(request.headers.get('origin') || '') ||
      !accepted.some((o) => new URL(o).host === request.headers.get('host')) ||
      !request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: 'Origen de impresión no autorizado.' }, 403);
  const cookie = request.headers.get('cookie');
  if (!cookie) return reply({ error: 'Inicia sesión en Salvacel.' }, 401);

  try {
    const raw = await request.text();
    if (raw.length > 5000) return reply({ error: 'Solicitud demasiado grande.' }, 413);
    const { items } = JSON.parse(raw) as { items: Item[] };
    if (!Array.isArray(items) || items.length < 1 || items.length > 8 ||
        items.some(i => !i || !Number.isSafeInteger(i.id) || i.id < 1 || typeof i.folio !== 'string' ||
          !/^[A-Za-z0-9_-]{1,20}-[0-9]{6,14}$/.test(i.folio) ||
          !i.folio.endsWith('-' + String(i.id).padStart(6,'0')) || typeof i.responsiva !== 'boolean' ||
          (i.tickets !== undefined && typeof i.tickets !== 'boolean') || (i.tickets === false && !i.responsiva)) ||
        new Set(items.map(i=>i.id)).size !== items.length) return reply({ error: 'Folios de impresión inválidos.' },400);

    const orders = [];
    for (const i of items) {
      const res = await fetch('http://127.0.0.1:4531/api/orders/' + i.id, {
        headers: { cookie }, cache: 'no-store', signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return reply({ error: 'No se pudo confirmar la orden en Salvacel.' }, res.status);
      const order = await res.json();
      if (order.id !== i.id || order.status === 'cancelada') return reply({ error: 'La orden no está disponible para imprimir.' },409);
      const tickets = i.tickets !== false;
      if (tickets && (order.currency !== 'MXN' || order.dueCents < 0)) return reply({ error: 'Usa la impresión manual del ticket para esta moneda o saldo.' },422);
      orders.push({ date: dateKey(order.createdAt), createdAt:order.createdAt, notes: String(order.notes || '').slice(0,2000),
        customer: { firstName:order.firstName, lastName:order.lastName, contact:String(order.phone || '').slice(0,35), personal:'' },
        devices: [{ folio:i.folio, type:'Equipo', brand:order.brand, model:order.model,
          delivery:String(order.promisedDate || '').slice(0,10), serial:order.imei, accessories:order.accessoriesLeft, condition:order.physicalCondition, technician:order.technician, printResponsiva:i.responsiva, printTickets:tickets,
          total:tickets ? order.totalCents : 0, deposit:tickets ? order.paidCents : 0, advance:tickets ? order.depositCents : 0, balance:tickets ? order.dueCents : 0,
          repairs:[{ fault:String(order.problem || '').slice(0,600), job:String(order.repairType || '').slice(0,600) }] }],
      });
    }
    return reply(await printLocal({ orders }, mode === 'simular'));
  } catch {
    return reply({ error: 'La orden quedó guardada. No se confirmó el envío; revisa las colas antes de reimprimir.' },502);
  }
}
