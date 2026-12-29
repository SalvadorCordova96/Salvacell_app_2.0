'use client';

import { useState } from 'react';
import { splitWorkshopPhone } from '@/lib/whatsapp-inspection.mjs';

export function ReceptionPhone({ label, value, change }: { label: string; value: string; change: (v: string) => void }) {
  const initial = splitWorkshopPhone(value);
  const [country, setCountry] = useState<'MX' | 'US'>(value.startsWith('+1') ? 'US' : (initial?.country || 'MX'));
  const national = country === 'US' && value.startsWith('+1') ? value.slice(2) : (initial?.national ?? value);
  const save = (input: string, selected: 'MX' | 'US') => {
    const digits = input.replace(/\D/g, '').slice(0, 10);
    change(digits && selected === 'US' ? '+1' + digits : digits);
  };
  return (
    <div>
      <label className="field">
        <span>País de {label.toLowerCase()}</span>
        <select value={country} onChange={(e) => {
          const next = e.target.value === 'US' ? 'US' : 'MX';
          setCountry(next);
          save(national, next);
        }}>
          <option value="MX">México (+52)</option>
          <option value="US">Estados Unidos (+1)</option>
        </select>
      </label>
      <label className="field guided-field">
        <span>{label}</span>
        <input type="tel" inputMode="numeric" autoFocus data-wizard-field value={national} placeholder="10 dígitos"
          onChange={(e) => {
            const parsed = splitWorkshopPhone(e.target.value);
            if (parsed && e.target.value.replace(/\D/g, '').length > 10) {
              setCountry(parsed.country);
              save(parsed.national, parsed.country);
            } else {
              save(e.target.value, country);
            }
          }} />
      </label>
    </div>
  );
}
