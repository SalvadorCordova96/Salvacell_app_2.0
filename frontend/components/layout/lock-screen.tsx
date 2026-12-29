'use client';

import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';

export function LockScreen({ unlock }: { unlock: (pin: string) => Promise<void> }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await unlock(pin);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'PIN incorrecto.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="lock-screen">
      <div className="lock-card">
        <ShieldCheck size={34} />
        <p className="eyebrow">ACCESO PRIVADO</p>
        <h1>Desbloquear taller</h1>
        <p>Escribe el PIN para continuar.</p>
        <form onSubmit={submit}>
          <input
            autoFocus
            inputMode="numeric"
            pattern="[0-9]{4,6}"
            maxLength={6}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            aria-label="PIN de acceso"
          />
          <button className="sc-button primary" disabled={busy || pin.length < 4}>
            Desbloquear
          </button>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </div>
    </main>
  );
}
