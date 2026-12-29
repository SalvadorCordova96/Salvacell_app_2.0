import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThermalTicket } from '@/modules/pos/tickets';
import type { RecordData, Settings } from '@/lib/types';

const body = JSON.parse(fs.readFileSync(0, 'utf8'));
if (!Array.isArray(body.jobs) || body.jobs.length < 1 || body.jobs.length > 2) throw new Error('Invalid ticket selection');
const root = process.cwd();
const stylesheet = fs.readFileSync(path.join(root, 'app', 'globals.css'), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/^\s*@import\s+[^;]+;\s*$/gm, '');
const logo = 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'public', 'salvacel-logo.png')).toString('base64');
const settings = {timezone:'America/Tijuana',phone:'+52 686 226 2377',city:'Mexicali, B. C.',ticketPaperMm:80} as Settings;
const order = body.order as RecordData;
for (const key of ['totalCents','depositCents','paidCents','dueCents'] as const) if (!Number.isSafeInteger(order[key])) throw new Error('Invalid amounts');
if (typeof body.folio !== 'string' || !/^[A-Za-z0-9_-]{6,75}$/.test(body.folio)) throw new Error('Invalid folio');
const rendered = body.jobs.map((job: 'local'|'customer') => {
  if (job !== 'local' && job !== 'customer') throw new Error('Invalid ticket type');
  const article = renderToStaticMarkup(React.createElement(ThermalTicket, {
    item:{ type:'order', order, audience:job === 'customer' ? 'customer' : undefined },
    settings, logo, workshop:'SalvaCell', folioOverride:body.folio,
  }));
  return [job,'<!doctype html><html lang="es" data-paper="80"><head><meta charset="utf-8"><style>'+stylesheet+'</style></head><body><div class="app-shell"><div class="print-host">'+article+'</div></div></body></html>'];
});
process.stdout.write(JSON.stringify(Object.fromEntries(rendered)));
