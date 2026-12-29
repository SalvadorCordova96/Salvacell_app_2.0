'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Image as ImageIcon, LoaderCircle, RefreshCw, ShieldCheck, Trash2, VideoOff } from 'lucide-react';
import { Field, Modal } from '@/lib/ui';
import styles from './photo-evidence.module.css';

type Photo = { id: number; original_name: string; content_type: string; size_bytes: number; sha256: string; created_at: string };
type CameraDevice = { deviceId: string; label: string };
type CaptureSession = { token: string; remaining: number; expiresAt: string };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'No se pudo completar la operación.');
  return result;
}

function localDate(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? value : new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed);
}

function formatBytes(value: number) { return `${(value / 1024 / 1024).toFixed(1)} MB`; }

export function PhotoEvidence({ orderId }: { orderId: number }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [photoToRemove, setPhotoToRemove] = useState<Photo | null>(null);
  const [removeReason, setRemoveReason] = useState('Foto retirada por personal autorizado.');
  const [removeError, setRemoveError] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureSessionRef = useRef<CaptureSession | null>(null);

  const refresh = useCallback(async () => {
    setError('');
    try {
      const result = await api<{ photos: Photo[] }>(`/api/photos?orderId=${orderId}`);
      setPhotos(result.photos);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudieron cargar las fotos.'); }
  }, [orderId]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOpen(false);
  }, []);

  const refreshCameras = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setCameras([]);
      setError('Este navegador no permite usar cámaras desde la aplicación.');
      return;
    }
    try {
      const available = (await navigator.mediaDevices.enumerateDevices())
        .filter(device => device.kind === 'videoinput')
        .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Cámara ${index + 1}` }));
      setCameras(available);
      setSelectedCameraId(current => available.some(camera => camera.deviceId === current) ? current : available[0]?.deviceId || '');
    } catch { setError('No se pudo consultar las cámaras conectadas.'); }
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => { void refresh(); void refreshCameras(); });
    const devicesChanged = () => { void refreshCameras(); };
    navigator.mediaDevices?.addEventListener?.('devicechange', devicesChanged);
    return () => {
      window.cancelAnimationFrame(frame);
      navigator.mediaDevices?.removeEventListener?.('devicechange', devicesChanged);
      streamRef.current?.getTracks().forEach(track => track.stop());
    };
  }, [refresh, refreshCameras]);

  useEffect(() => {
    const video = videoRef.current;
    if (!cameraOpen || !video || !streamRef.current) return;
    video.srcObject = streamRef.current;
    void video.play().catch(() => setError('No se pudo iniciar la vista previa de la cámara.'));
  }, [cameraOpen]);

  async function startCamera(deviceId = selectedCameraId) {
    setBusy(true); setError('');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador no permite acceder a las cámaras.');
      const constraints: MediaStreamConstraints = { audio: false, video: deviceId ? { deviceId: { exact: deviceId } } : true };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setCameraOpen(true);
      await refreshCameras();
    } catch (reason) {
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      const name = reason instanceof DOMException ? reason.name : '';
      setError(name === 'NotAllowedError'
        ? 'El navegador bloqueó el permiso de cámara. Permítelo en el icono junto a la dirección de Salvacel.'
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'No se encontró esa cámara. Conéctala y vuelve a actualizar la lista.'
          : reason instanceof Error ? reason.message : 'No se pudo iniciar la cámara.');
    } finally { setBusy(false); }
  }

  async function newCaptureSession(): Promise<CaptureSession> {
    const result = await api<{ session: string; expiresAt: string; maxUploads: number }>('/api/photos/staff-session', {
      method: 'POST', body: JSON.stringify({ orderId }),
    });
    const session = { token: result.session, remaining: result.maxUploads, expiresAt: result.expiresAt };
    captureSessionRef.current = session;
    return session;
  }

  async function capturePhoto() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) { setError('La cámara todavía no está lista.'); return; }
    setBusy(true); setError('');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('No se pudo preparar la foto.');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('No se pudo generar la foto.')), 'image/jpeg', 0.92));
      const filename = `orden-${orderId}-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
      const file = new File([blob], filename, { type: 'image/jpeg' });
      const session = captureSessionRef.current?.remaining ? captureSessionRef.current : await newCaptureSession();
      const form = new FormData();
      form.append('photo', file, filename);
      const response = await fetch('/api/photos/upload', { method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${session.token}` }, body: form });
      const result = await response.json().catch(() => ({})) as { error?: string; remaining?: number };
      if (!response.ok) {
        if (response.status === 409 || response.status === 410) captureSessionRef.current = null;
        throw new Error(result.error || 'No se pudo guardar la foto.');
      }
      captureSessionRef.current = result.remaining ? { ...session, remaining: result.remaining } : null;
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo guardar la foto.'); }
    finally { setBusy(false); }
  }

  async function removePhoto() {
    if (!photoToRemove) return;
    setBusy(true); setError(''); setRemoveError('');
    try {
      await api(`/api/photos/${photoToRemove.id}`, { method: 'DELETE', body: JSON.stringify({ reason: removeReason.trim() || undefined }) });
      setPhotoToRemove(null);
      setRemoveReason('Foto retirada por personal autorizado.');
      await refresh();
    }
    catch (issue) { setRemoveError(issue instanceof Error ? issue.message : 'No se pudo retirar la foto.'); }
    finally { setBusy(false); }
  }

  return <section className={styles.section} aria-labelledby={`photo-title-${orderId}`}>
    <div className={styles.heading}>
      <div><h3 id={`photo-title-${orderId}`}>Estado físico del equipo</h3><p>Elige una cámara conectada a esta computadora y las fotos quedarán guardadas en esta orden.</p></div>
      <button type="button" className="sc-button secondary small" onClick={() => { void refresh(); void refreshCameras(); }} disabled={busy} aria-label="Actualizar fotos y cámaras"><RefreshCw size={15} /></button>
    </div>
    <div className={styles.cameraControls}>
      <Field label="Cámara del dispositivo">
        <select aria-label="Cámara del dispositivo" value={selectedCameraId} disabled={busy || !cameras.length} onChange={event => { const id = event.target.value; setSelectedCameraId(id); if (cameraOpen) void startCamera(id); }}>
          {!cameras.length && <option value="">No se detectaron cámaras</option>}
          {cameras.map((camera, index) => <option key={camera.deviceId || index} value={camera.deviceId}>{camera.label}</option>)}
        </select>
      </Field>
      {!cameraOpen
        ? <button type="button" className="sc-button secondary" disabled={busy || !cameras.length} onClick={() => void startCamera()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Camera size={16} />}Activar cámara</button>
        : <><button type="button" className="sc-button primary" disabled={busy} onClick={() => void capturePhoto()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Camera size={16} />}Capturar y guardar foto</button><button type="button" className="sc-button secondary" disabled={busy} onClick={stopCamera}><VideoOff size={16} />Cerrar cámara</button></>}
      <span className={styles.security}><ShieldCheck size={15} />Solo personal con acceso a Órdenes puede guardar fotos.</span>
    </div>
    {cameraOpen && <div className={styles.cameraPreview}><video ref={videoRef} autoPlay muted playsInline aria-label="Vista previa de la cámara seleccionada" /><p>Revisa que se vea el daño antes de capturar.</p></div>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {photos.length ? <><div className={styles.grid}>{photos.map(photo => <article className={styles.photo} key={photo.id}>
      <a href={`/api/photos/${photo.id}`} target="_blank" rel="noreferrer" aria-label={`Abrir foto ${photo.original_name}`}><img src={`/api/photos/${photo.id}?variant=thumbnail`} alt={photo.original_name} loading="lazy" /><span><ImageIcon size={14} />{photo.original_name}</span></a>
      <small>{localDate(photo.created_at)} · {formatBytes(photo.size_bytes)}</small><small className={styles.hash}>SHA-256 {photo.sha256.slice(0, 16)}…</small>
      <button type="button" className="link-button" disabled={busy} onClick={() => { setRemoveReason('Foto retirada por personal autorizado.'); setRemoveError(''); setPhotoToRemove(photo); }}><Trash2 size={14} />Retirar</button>
    </article>)}</div><p className={styles.retention}>El límite local es de 5 GiB por defecto. Retirar una foto la oculta y deja bitácora; no libera espacio automáticamente.</p></> : <div className={styles.empty}><ImageIcon size={20} /><span>No hay fotos en esta orden.</span></div>}
    {photoToRemove && <Modal title="Retirar foto del expediente" eyebrow="EVIDENCIA FOTOGRÁFICA" close={() => { if (!busy) setPhotoToRemove(null); }}><form onSubmit={event => { event.preventDefault(); void removePhoto(); }}><div className="form-body"><p style={{ overflowWrap: 'anywhere' }}><strong>{photoToRemove.original_name}</strong></p><p>La foto dejará de mostrarse en esta orden y se registrará el motivo. Esta acción no libera espacio de almacenamiento.</p><Field label="Motivo para la bitácora (opcional)"><textarea rows={3} maxLength={500} value={removeReason} onChange={event => setRemoveReason(event.target.value)} /></Field>{removeError && <p className="form-error" role="alert">{removeError}</p>}</div><div className="dialog-actions"><button type="button" className="sc-button secondary" disabled={busy} onClick={() => setPhotoToRemove(null)}>Conservar foto</button><button type="submit" className="sc-button danger" disabled={busy}>{busy ? 'Retirando…' : 'Confirmar retiro'}</button></div></form></Modal>}
  </section>;
}
