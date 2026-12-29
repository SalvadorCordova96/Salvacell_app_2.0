/** Mexico and USA intake only; never infer country from the area code. */
export function splitWorkshopPhone(raw) {
  if (!/^[+0-9\s().-]*$/.test(raw)) return null;
  const d = raw.replace(/\D/g, '');
  if (d.length === 10 && !raw.trim().startsWith('+')) return { country: 'MX', national: d };
  if (d.length === 13 && d.startsWith('521')) return { country: 'MX', national: d.slice(3) };
  if (d.length === 12 && d.startsWith('52')) return { country: 'MX', national: d.slice(2) };
  if (d.length === 11 && d.startsWith('1')) return { country: 'US', national: d.slice(1) };
  return null;
}

export function buildInspectionWhatsApp({ phone, name, device, folio, shop = 'SalvaCell' }) {
  const number = splitWorkshopPhone(phone);
  if (!number) return null;
  const recipient = (number.country === 'US' ? '1' : '521') + number.national;
  const greeting = name?.trim() ? 'Hola, ' + name.trim() + '.' : 'Hola.';
  const message = greeting + ' Le escribimos de ' + shop + '. Vamos a iniciar la revisión de ' +
    (device?.trim() || 'su equipo') + ' (folio ' + folio + '). Le avisaremos cuando tengamos novedades.';
  return 'https://wa.me/' + recipient + '?text=' + encodeURIComponent(message);
}
