import { folio, money, type Currency, type Status } from '@/frontend/types';

export type WhatsAppOrderContext = {
  id: number;
  firstName: string;
  lastName?: string;
  phone: string;
  brand: string;
  model: string;
  repairType?: string;
  problem?: string;
  status?: Status;
  dueCents: number;
  totalCents: number;
  currency: Currency;
  quote?: boolean;
  workshopName?: string;
};

export function normalizeWhatsAppPhone(rawPhone: string): string | null {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  if (digits.length === 10) return `52${digits}`;
  return digits;
}

export function buildWhatsAppMessage(ctx: WhatsAppOrderContext): string {
  const shop = ctx.workshopName?.trim() || 'Salvacel';
  const orderFolio = folio(ctx.id, !!ctx.quote);
  const device = `${ctx.brand} ${ctx.model}`.trim() || 'tu equipo';
  const name = ctx.firstName.trim() || 'cliente';

  if (ctx.quote) {
    const total = money(ctx.totalCents, ctx.currency);
    const work = ctx.repairType || ctx.problem || 'reparación';
    return `Hola ${name}, te escribimos de *${shop}*. Te compartimos el presupuesto *${orderFolio}* para tu *${device}* (${work}) por un total de *${total}*. Quedamos atentos por si deseas autorizarlo.`;
  }

  switch (ctx.status) {
    case 'terminada': {
      if (ctx.dueCents > 0) {
        const due = money(ctx.dueCents, ctx.currency);
        return `Hola ${name}, te escribimos de *${shop}*. ¡Tu *${device}* (Orden *${orderFolio}*) ya está listo para entregar! El saldo pendiente es de *${due}*.`;
      }
      return `Hola ${name}, te escribimos de *${shop}*. ¡Tu *${device}* (Orden *${orderFolio}*) ya está listo para pasar a recogerlo y se encuentra liquidado!`;
    }
    case 'proceso':
    case 'esperando_refaccion': {
      const work = ctx.repairType || ctx.problem;
      return `Hola ${name}, te escribimos de *${shop}* sobre tu *${device}* (Orden *${orderFolio}*). Te informamos que tu equipo se encuentra en proceso${work ? ` (${work})` : ''}. Te avisaremos en cuanto quede listo.`;
    }
    case 'entregada': {
      return `Hola ${name}, gracias por confiar en *${shop}* para la reparación de tu *${device}* (Orden *${orderFolio}*). Seguimos a tu disposición.`;
    }
    case 'nueva':
    default: {
      return `Hola ${name}, te escribimos de *${shop}*. Confirmamos la recepción de tu *${device}* con el folio *${orderFolio}*. Te mantendremos al tanto por este medio.`;
    }
  }
}

export function buildWhatsAppUrl(ctx: WhatsAppOrderContext): string | null {
  const normalizedPhone = normalizeWhatsAppPhone(ctx.phone);
  if (!normalizedPhone) return null;
  const text = encodeURIComponent(buildWhatsAppMessage(ctx));
  return `https://wa.me/${normalizedPhone}?text=${text}`;
}
