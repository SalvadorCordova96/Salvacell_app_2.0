'use client';

import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, ChevronDown, Clock3, FileText, MessageCircle, Mic, Pause, Play, Plus, Send, Sparkles, Trash2, X } from 'lucide-react';
import type { View } from '@/lib/ui';
import { startLocalAudioCapture, type LocalAudioCapture } from '@/lib/local-audio-capture';
import type { VoicePreview } from '@/lib/contracts/local-voice';

export type OperatorChatDraft = Record<string, string>;
export type OperatorChatAction =
  | { type: 'navigate'; view: View }
  | { type: 'open_order'; orderId: number }
  | { type: 'open_customer'; customerId: number }
  | { type: 'draft_order' | 'draft_customer' | 'draft_product'; draft: OperatorChatDraft };

type ChatMessage = { role: 'user' | 'assistant'; content: string; action?: OperatorChatAction };
type TranscriptionFields = Record<string, string>;
type TranscriptionCard = { id: number; status: string; createdAt: string; expiresAt: string; hasTranscript?: boolean; fields: TranscriptionFields | null; summary: string };
type CustomerCandidate = { id: number; firstName: string; lastName: string; phoneMasked: string; matchType: 'phone' | 'name' };
export type PreparedVoiceDraft = { customerId: number | null; customer: Record<string, string>; devices: VoicePreview['devices']; summary: string };

function normalizedWord(word: string) { return word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-MX').replace(/[^\p{L}\p{N}]/gu, ''); }
function appendTranscriptChunk(previous: string, next: string) {
  const before = previous.trim().split(/\s+/).filter(Boolean);
  const after = next.trim().split(/\s+/).filter(Boolean);
  if (!after.length) return previous;
  const maximum = Math.min(12, before.length, after.length);
  for (let length = maximum; length >= 2; length -= 1) {
    const left = before.slice(-length).map(normalizedWord);
    const right = after.slice(0, length).map(normalizedWord);
    if (left.every((word, index) => word && word === right[index])) return [...before, ...after.slice(length)].join(' ').slice(-12_000);
  }
  if (normalizedWord(before[before.length - 1] || '') === normalizedWord(after[0])) return [...before, ...after.slice(1)].join(' ').slice(-12_000);
  return [...before, ...after].join(' ').slice(-12_000);
}

export function OperatorChat({ launcherHost, onAction, onUseTranscription, onPreparedVoiceDraft, onDiscardPreparedVoiceDraft, canUseTranscriptions, canCreateOrder, canCreateQuote }: { launcherHost?: HTMLElement | null; onAction: (action: OperatorChatAction) => void; onUseTranscription: (id: number, fields: TranscriptionFields, quote: boolean) => void; onPreparedVoiceDraft?: (draft: PreparedVoiceDraft) => void; onDiscardPreparedVoiceDraft?: () => void; canUseTranscriptions: boolean; canCreateOrder: boolean; canCreateQuote: boolean }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'assistant' | 'transcription'>('assistant');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [transcriptionEnabled, setTranscriptionEnabled] = useState(false);
  const [speechReady, setSpeechReady] = useState(false);
  const [transcriptionCards, setTranscriptionCards] = useState<TranscriptionCard[]>([]);
  const [localDraft, setLocalDraft] = useState<TranscriptionFields | null>(null);
  const [stableText, setStableText] = useState('');
  const [corrections, setCorrections] = useState('');
  const [preview, setPreview] = useState<VoicePreview | null>(null);
  const [previewIsCurrent, setPreviewIsCurrent] = useState(false);
  const [previewStatus, setPreviewStatus] = useState('');
  const [speechTiming, setSpeechTiming] = useState<{ queueMs: number; recognitionMs: number } | null>(null);
  const [candidates, setCandidates] = useState<CustomerCandidate[]>([]);
  const [confirmedCustomer, setConfirmedCustomer] = useState<CustomerCandidate | null>(null);
  const [identityDecided, setIdentityDecided] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [finished, setFinished] = useState(false);
  const [revealedTranscripts, setRevealedTranscripts] = useState<Record<number, string>>({});
  const [customerInformed, setCustomerInformed] = useState(false);
  const [startAfterConsent, setStartAfterConsent] = useState(false);
  const [recording, setRecording] = useState(false);
  const [captureStarted, setCaptureStarted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [transcriptionBusy, setTranscriptionBusy] = useState(false);
  const [transcriptionError, setTranscriptionError] = useState('');
  const [previewRetry, setPreviewRetry] = useState(0);
  const [expandedTranscript, setExpandedTranscript] = useState<number | null>(null);
  const audioCaptureRef = useRef<LocalAudioCapture | null>(null);
  const captureIdRef = useRef('');
  const audioQueueRef = useRef<Promise<void>>(Promise.resolve());
  const audioQueueFailedRef = useRef(false);
  const transcriptRef = useRef('');
  const stableRef = useRef('');
  const previewVersionRef = useRef(0);
  const lastPreviewRef = useRef(0);
  const lastAppliedPreviewRef = useRef(0);
  const analyzedTranscriptRef = useRef('');
  const analyzedPreviewRef = useRef<VoicePreview | null>(null);
  const previewProcessingRef = useRef(false);
  const pendingPreviewRef = useRef<{ transcript: string; corrections: string; version: number; session: number; fullReview?: boolean; queuedAt?: number } | null>(null);
  const previewSessionRef = useRef(0);
  const skipFinalReviewEffectRef = useRef(false);
  const lookupKeyRef = useRef('');
  const durationRef = useRef(0);
  const captureStartedRef = useRef(false);
  const mountedRef = useRef(true);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages, busy, open]);

  const processPreview = useCallback(async (snapshot: { transcript: string; corrections: string; version: number; session: number; fullReview?: boolean; queuedAt?: number }) => {
    if (previewProcessingRef.current) {
      pendingPreviewRef.current = snapshot;
      return;
    }
    previewProcessingRef.current = true;
    let current: { transcript: string; corrections: string; version: number; session: number; fullReview?: boolean; queuedAt?: number } | null = snapshot;
    try {
      while (current && mountedRef.current) {
        if (current.session !== previewSessionRef.current) {
          current = pendingPreviewRef.current;
          pendingPreviewRef.current = null;
          continue;
        }
        pendingPreviewRef.current = null;
        lastPreviewRef.current = Date.now();
        setPreviewStatus(current.fullReview ? 'Revisando la conversación completa antes de preparar el borrador…' : 'Gemma está actualizando el resumen…');
        const requestStartedAt = performance.now();
        const previouslyAnalyzed = current.fullReview ? '' : analyzedTranscriptRef.current;
        const canContinuePrevious = !current.fullReview && current.transcript.startsWith(previouslyAnalyzed);
        const transcriptDelta = current.fullReview || !canContinuePrevious
          ? current.transcript
          : current.transcript.slice(previouslyAnalyzed.length).trim();
        try {
          const response = await fetch('/api/assistant/transcriptions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'preview',
              transcript: transcriptDelta,
              corrections: current.corrections,
              ...(canContinuePrevious && analyzedPreviewRef.current ? { previousPreview: analyzedPreviewRef.current } : {}),
              ...(current.fullReview ? { fullReview: true } : {}),
            }),
          });
          const result = await response.json() as { preview?: VoicePreview; error?: string };
          if (!response.ok || !result.preview) throw new Error(result.error || 'No se pudo actualizar el resumen.');
          if (mountedRef.current && current.session === previewSessionRef.current && current.version >= lastAppliedPreviewRef.current) {
            analyzedTranscriptRef.current = current.transcript;
            analyzedPreviewRef.current = result.preview;
            lastAppliedPreviewRef.current = current.version;
            const nextLookup = result.preview.lookup ? JSON.stringify(result.preview.lookup) : '';
            if (lookupKeyRef.current !== nextLookup) { lookupKeyRef.current = nextLookup; setCandidates([]); setConfirmedCustomer(null); setIdentityDecided(false); }
            setPreview(result.preview);
            const isCurrent = current.version >= previewVersionRef.current;
            setPreviewIsCurrent(isCurrent);
            const elapsedSeconds = ((performance.now() - requestStartedAt) / 1000).toFixed(1);
            const queueSeconds = current.queuedAt ? ((requestStartedAt - current.queuedAt) / 1000).toFixed(1) : '0.0';
            setPreviewStatus(isCurrent
              ? `Resumen actualizado: Gemma ${elapsedSeconds} s; espera en cola ${queueSeconds} s.`
              : `Resumen provisional: Gemma ${elapsedSeconds} s; cola ${queueSeconds} s. Analizo los fragmentos nuevos.`);
          }
        } catch {
          if (mountedRef.current && current.session === previewSessionRef.current && current.version >= previewVersionRef.current) setPreviewStatus('No pude actualizar el resumen. El anterior queda provisional; puedes reintentar o corregir el texto.');
        }
        current = pendingPreviewRef.current;
      }
    } finally {
      previewProcessingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!stableText.trim() || !transcriptionEnabled || !customerInformed || prepared) return;
    if (finished && skipFinalReviewEffectRef.current) { skipFinalReviewEffectRef.current = false; return; }
    const version = ++previewVersionRef.current;
    const snapshot = { transcript: stableText, corrections, version, session: previewSessionRef.current };
    const fullReview = finished;
    const delay = Math.max(600, 5_000 - (Date.now() - lastPreviewRef.current));
    const timer = window.setTimeout(() => {
      setPreviewStatus(fullReview ? 'Revisando toda la conversación…' : 'Enviando el fragmento nuevo al análisis local…');
      void processPreview({ ...snapshot, fullReview, queuedAt: performance.now() });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [stableText, corrections, transcriptionEnabled, customerInformed, prepared, finished, previewRetry, processPreview]);
  const lookupKey = previewIsCurrent && preview?.lookup ? JSON.stringify(preview.lookup) : '';
  const canPrepareVoiceDraft = canCreateOrder && previewIsCurrent && identityDecided && Boolean(preview?.devices.length);
  useEffect(() => {
    if (prepared) return;
    if (!lookupKey) return;
    const request = JSON.parse(lookupKey) as NonNullable<VoicePreview['lookup']>;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch('/api/customers/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(request.name ? { name: request.name } : {}), ...(request.phone ? { phone: request.phone } : {}) }), signal: controller.signal })
        .then(async response => { if (!response.ok) throw new Error(); return response.json() as Promise<{ candidates: CustomerCandidate[] }>; })
        .then(result => { if (!controller.signal.aborted) setCandidates(Array.isArray(result.candidates) ? result.candidates.slice(0, 10) : []); })
        .catch(() => { if (!controller.signal.aborted) setPreviewStatus('No se pudieron buscar perfiles; puedes continuar manualmente.'); });
    }, 800);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [lookupKey, prepared]);
  useEffect(() => {
    if (!localDraft && !stableText && !preview) return;
    const controller = new AbortController();
    const clearSession = () => {
      if (prepared) onDiscardPreparedVoiceDraft?.();
      void audioCaptureRef.current?.close(); audioCaptureRef.current = null; captureIdRef.current = '';
      transcriptRef.current = ''; stableRef.current = ''; analyzedTranscriptRef.current = ''; analyzedPreviewRef.current = null; previewVersionRef.current += 1; pendingPreviewRef.current = null;
      previewSessionRef.current += 1;
      setLocalDraft(null); setStableText(''); setPreview(null); setPreviewIsCurrent(false); setSpeechTiming(null); setCandidates([]); setConfirmedCustomer(null); setCorrections(''); setPrepared(false); setFinished(false); setRecording(false); setPaused(false); captureStartedRef.current = false; setCaptureStarted(false);
    };
    const checkSession = async () => {
      try {
        const response = await fetch('/api/auth', { cache: 'no-store', signal: controller.signal });
        const result = await response.json() as { user?: unknown };
        if (!response.ok || !result.user) clearSession();
      } catch { if (!controller.signal.aborted) clearSession(); }
    };
    const timer = window.setInterval(() => void checkSession(), 30_000);
    window.addEventListener('focus', checkSession);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', checkSession); };
  }, [localDraft, stableText, preview, prepared, onDiscardPreparedVoiceDraft]);
  useEffect(() => {
    if (!open || !canUseTranscriptions) return;
    const controller = new AbortController();
    void fetch('/api/assistant/transcriptions', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const result = await response.json() as { enabled?: boolean; speechReady?: boolean; items?: TranscriptionCard[]; error?: string };
        if (!response.ok) throw new Error(result.error || 'No se pudieron consultar las fichas de conversación.');
        setTranscriptionEnabled(!!result.enabled);
        setSpeechReady(!!result.speechReady);
        setTranscriptionCards(result.items || []);
      })
      .catch(cause => { if (!controller.signal.aborted) setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudieron consultar las fichas de conversación.'); });
    return () => controller.abort();
  }, [open, canUseTranscriptions]);

  async function refreshTranscriptions() {
    const response = await fetch('/api/assistant/transcriptions', { cache: 'no-store' });
    const result = await response.json() as { enabled?: boolean; speechReady?: boolean; items?: TranscriptionCard[]; error?: string };
    if (!response.ok) throw new Error(result.error || 'No se pudo actualizar el historial de fichas.');
    setTranscriptionEnabled(!!result.enabled);
    setSpeechReady(!!result.speechReady);
    setTranscriptionCards(result.items || []);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void audioCaptureRef.current?.close(); audioCaptureRef.current = null;
    };
  }, []);

  function queueAudioChunk(wav: Uint8Array) {
    const captureId = captureIdRef.current;
    if (!captureId || audioQueueFailedRef.current) return;
    const queuedAt = performance.now();
    audioQueueRef.current = audioQueueRef.current.then(async () => {
      if (!mountedRef.current || captureId !== captureIdRef.current || audioQueueFailedRef.current) return;
      const transcriptionStartedAt = performance.now();
      setPreviewStatus('Transcribiendo un fragmento local…');
      const audioBody = new ArrayBuffer(wav.byteLength);
      new Uint8Array(audioBody).set(wav);
      const response = await fetch('/api/assistant/transcriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav', 'X-Salvacel-Capture': captureId },
        body: audioBody,
        cache: 'no-store',
      });
      const result = await response.json() as { text?: string; error?: string };
      if (!response.ok) throw new Error(result.error || 'No se pudo transcribir el fragmento local.');
      setSpeechTiming({ queueMs: transcriptionStartedAt - queuedAt, recognitionMs: performance.now() - transcriptionStartedAt });
      const combined = appendTranscriptChunk(transcriptRef.current, result.text || '');
      if (combined === transcriptRef.current) return;
      transcriptRef.current = combined;
      stableRef.current = combined;
      setStableText(combined);
      previewVersionRef.current += 1;
      setPreviewIsCurrent(false);
      setPreviewStatus('Nuevo texto reconocido. El resumen anterior sigue visible mientras se actualiza…');
    }).catch(cause => {
      if (captureId !== captureIdRef.current || !mountedRef.current) return;
      audioQueueFailedRef.current = true;
      setRecording(false);
      setPaused(true);
      void audioCaptureRef.current?.pause().catch(() => undefined);
      setTranscriptionError(cause instanceof Error ? cause.message : 'La transcripción local se interrumpió. Puedes corregir el texto o continuar manualmente.');
    });
  }

  async function startTranscription(resume = false, customerWasInformed = customerInformed) {
    setTranscriptionError('');
    setTranscriptionBusy(true);
    try {
      if (!['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) throw new Error('Abre Salvacel en este equipo para usar la voz local.');
      if (!resume) {
        previewSessionRef.current += 1;
        analyzedTranscriptRef.current = '';
        analyzedPreviewRef.current = null;
        pendingPreviewRef.current = null;
        lastAppliedPreviewRef.current = 0;
        lastPreviewRef.current = 0;
        skipFinalReviewEffectRef.current = false;
        setPreviewRetry(0);
        setPreview(null);
        setPreviewIsCurrent(false);
        setSpeechTiming(null);
        const response = await fetch('/api/assistant/transcriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start', customerInformed: customerWasInformed }) });
        const result = await response.json() as { error?: string; captureId?: string };
        if (!response.ok) throw new Error(result.error || 'No se pudo iniciar la captura.');
        if (!result.captureId) throw new Error('No se pudo crear una sesión segura de captura.');
        captureIdRef.current = result.captureId;
        durationRef.current = 0;
        setDurationSeconds(0);
        captureStartedRef.current = true;
        setCaptureStarted(true);
        audioQueueFailedRef.current = false;
        audioQueueRef.current = Promise.resolve();
        try { audioCaptureRef.current = await startLocalAudioCapture(queueAudioChunk); }
        catch (cause) {
          await fetch('/api/assistant/transcriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'finishCapture', captureId: captureIdRef.current }) }).catch(() => undefined);
          captureIdRef.current = ''; captureStartedRef.current = false; setCaptureStarted(false);
          throw cause;
        }
      } else {
        if (!audioCaptureRef.current) throw new Error('La captura local ya no está activa. Inicia una sesión nueva o continúa manualmente.');
        audioQueueFailedRef.current = false;
        await audioCaptureRef.current.resume();
      }
      if (!mountedRef.current) return;
      setPaused(false);
      setRecording(true);
    } catch (cause) {
      setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudo iniciar la captura.');
    } finally {
      setTranscriptionBusy(false);
    }
  }

  async function stopAudioCapture(flush: boolean) {
    const capture = audioCaptureRef.current;
    if (!capture) return;
    if (flush) await capture.flush();
    await audioQueueRef.current;
    await capture.close();
    audioCaptureRef.current = null;
    setRecording(false);
  }

  async function pauseTranscription() {
    await audioCaptureRef.current?.pause();
    await audioQueueRef.current;
    setRecording(false);
    setPaused(true);
  }

  function resumeTranscription() {
    if (paused) void startTranscription(true);
  }

  useEffect(() => {
    if (!recording || paused) return;
    const timer = window.setInterval(() => {
      const next = Math.min(600, durationRef.current + 1);
      durationRef.current = next;
      setDurationSeconds(next);
      if (next >= 600) {
        setTranscriptionError('Se alcanzó el límite de 10 minutos; finaliza la captura o continúa con notas manuales.');
        void audioCaptureRef.current?.pause();
        setRecording(false);
        setPaused(true);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recording, paused]);

  async function finishTranscription() {
    setTranscriptionBusy(true);
    setTranscriptionError('');
    try {
      await stopAudioCapture(true);
      if (captureIdRef.current) {
        const response = await fetch('/api/assistant/transcriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'finishCapture', captureId: captureIdRef.current }) });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error || 'La sesión local de captura ya no está disponible.');
        captureIdRef.current = '';
      }
      captureStartedRef.current = false;
      setCaptureStarted(false);
      if (!stableRef.current.trim()) throw new Error('No hay texto confirmado. Escribe o pega notas antes de finalizar.');
      setPaused(false);
      captureStartedRef.current = false;
      setCaptureStarted(false);
      skipFinalReviewEffectRef.current = true;
      setFinished(true);
      const version = ++previewVersionRef.current;
      setPreviewIsCurrent(false);
      setPreviewStatus('Revisando toda la conversación antes de preparar el borrador…');
      void processPreview({ transcript: stableRef.current, corrections, version, session: previewSessionRef.current, fullReview: true, queuedAt: performance.now() });
    } catch (cause) {
      setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudo finalizar la transcripción.');
    } finally {
      setTranscriptionBusy(false);
    }
  }

  async function discardTranscription() {
    if (prepared) onDiscardPreparedVoiceDraft?.();
    previewSessionRef.current += 1;
    previewVersionRef.current += 1;
    pendingPreviewRef.current = null;
    await stopAudioCapture(false).catch(() => undefined);
    if (captureStartedRef.current) {
      try {
        const response = await fetch('/api/assistant/transcriptions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'discardCapture', captureId: captureIdRef.current }),
        });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error || 'No se pudo registrar el descarte.');
      } catch (cause) {
        setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudo registrar el descarte.');
      }
    }
    captureStartedRef.current = false;
    captureIdRef.current = '';
    setCaptureStarted(false);
    transcriptRef.current = '';
    stableRef.current = '';
    analyzedTranscriptRef.current = '';
    analyzedPreviewRef.current = null;
    previewVersionRef.current += 1;
    pendingPreviewRef.current = null;
    setStableText('');
    setPreview(null);
    setPreviewIsCurrent(false);
    setSpeechTiming(null);
    setCorrections('');
    setCandidates([]);
    setConfirmedCustomer(null);
    setIdentityDecided(false);
    setPrepared(false);
    setFinished(false);
    skipFinalReviewEffectRef.current = false;
    setRecording(false);
    setPaused(false);
    setDurationSeconds(0);
    setCustomerInformed(false);
    setTranscriptionError('Captura descartada.');
  }

  async function retryTranscription(id: number) {
    setTranscriptionBusy(true);
    setTranscriptionError('');
    try {
      const response = await fetch('/api/assistant/transcriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry', id }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || 'No se pudo reintentar la interpretación.');
      await refreshTranscriptions();
    } catch (cause) {
      setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudo reintentar la interpretación.');
      await refreshTranscriptions().catch(() => undefined);
    } finally {
      setTranscriptionBusy(false);
    }
  }

  async function handleLocalDraft(quote: boolean) {
    if (!localDraft) return;
    try {
      const response = await fetch('/api/auth', { cache: 'no-store' });
      const result = await response.json() as { user?: unknown };
      if (!response.ok || !result.user) throw new Error('La sesión ya no está disponible.');
      onUseTranscription(0, localDraft, quote);
    } catch {
      setTranscriptionError('La sesión ya no está disponible; se descartaron las sugerencias.');
    }
    setLocalDraft(null);
  }

  async function discardFicha(id: number) {
    try {
      const response = await fetch('/api/assistant/transcriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'discard', id }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || 'No se pudo descartar la ficha.');
      await refreshTranscriptions();
    } catch (cause) {
      setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudo descartar la ficha.');
    }
  }

  async function revealTranscription(id: number) {
    try {
      const response = await fetch(`/api/assistant/transcriptions?id=${id}`, { cache: 'no-store' });
      const result = await response.json() as { transcript?: string; error?: string };
      if (!response.ok) throw new Error(result.error || 'No se pudo consultar el detalle.');
      setExpandedTranscript(current => current === id ? null : id);
      const transcript = result.transcript || '';
      setRevealedTranscripts(current => ({ ...current, [id]: transcript }));
    } catch (cause) {
      setTranscriptionError(cause instanceof Error ? cause.message : 'No se pudo consultar el detalle.');
    }
  }

  function toggleChat() {
    setOpen(value => !value);
  }

  function handleTranscriptionMic() {
    setMode('transcription');
    setToolsOpen(false);
    setTranscriptionError('');
    if (recording || transcriptionBusy || finished || prepared || !transcriptionEnabled || !speechReady) return;
    if (paused) { resumeTranscription(); return; }
    if (!customerInformed) { setStartAfterConsent(true); return; }
    void startTranscription();
  }

  function confirmCustomerInformed(checked: boolean) {
    setCustomerInformed(checked);
    if (!checked) { setStartAfterConsent(false); return; }
    if (startAfterConsent && transcriptionEnabled && speechReady) {
      setStartAfterConsent(false);
      void startTranscription(false, true);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    if (mode === 'transcription') {
      if (!customerInformed) {
        setTranscriptionError('Antes de interpretar la conversación, confirma que informaste al cliente.');
        return;
      }
      setMessages(current => [...current, { role: 'user', content: message }]);
      setText('');
      setTranscriptionError('');
      if (captureStartedRef.current || stableRef.current.trim()) {
        setCorrections(current => [current, message].filter(Boolean).join('\n').slice(-3000));
        previewVersionRef.current += 1;
        setPreviewIsCurrent(false);
        setIdentityDecided(false);
        setPreviewStatus('Corrección recibida. Actualizando lo entendido…');
      } else {
        const combined = appendTranscriptChunk(transcriptRef.current, message);
        transcriptRef.current = combined;
        stableRef.current = combined;
        setStableText(combined);
        previewVersionRef.current += 1;
        setPreviewIsCurrent(false);
        setPreviewStatus('Notas recibidas. Preparando el resumen local…');
      }
      return;
    }
    const history = messages.map(({ role, content }) => ({ role, content }));
    setMessages(current => [...current, { role: 'user', content: message }]);
    setText('');
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ message, history }),
      });
      const result = await response.json() as { reply?: string; action?: OperatorChatAction; error?: string };
      if (!response.ok) throw new Error(result.error || 'No se pudo consultar al asistente.');
      if (!result.reply) throw new Error('El asistente no devolvió una respuesta.');
      setMessages(current => [...current, { role: 'assistant', content: result.reply!, action: result.action }]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo consultar al asistente.');
    } finally {
      setBusy(false);
    }
  }

  function executeAction(index: number, action: OperatorChatAction) {
    onAction(action);
    setMessages(current => current.map((message, currentIndex) => currentIndex === index ? { ...message, action: undefined } : message));
    setOpen(false);
  }

  const durationLabel = `${Math.floor(durationSeconds / 60)}:${String(durationSeconds % 60).padStart(2, '0')}`;
  const voiceSummaryVisible = captureStarted || finished || Boolean(preview) || Boolean(stableText.trim());
  const launcher = <button type="button" className={`operator-chat-launcher${open ? ' is-open' : ''}${recording ? ' is-recording' : paused ? ' is-paused' : ''}`} onClick={toggleChat} aria-expanded={open} aria-label={open ? 'Minimizar asistente' : recording ? `Abrir asistente, transcripción activa ${durationLabel}` : paused ? 'Abrir asistente, transcripción pausada' : 'Abrir asistente de Salvacel'}>
    {open ? <X size={20} /> : recording ? <><span className="operator-chat-rec-dot" aria-hidden="true" /><span>REC · {durationLabel}</span></> : paused ? <><Pause size={16} /><span>Pausado</span></> : <><MessageCircle size={19} /><span>Asistente</span></>}
  </button>;
  return <>
    {open && <section className="operator-chat" aria-label="Asistente de Salvacel">
      <header className="operator-chat-head">
        <div className="operator-chat-brand"><span className={`operator-chat-icon${recording ? ' is-recording' : ''}`}>{recording ? <Mic size={18} /> : <Bot size={18} />}</span><span><strong>Asistente Salvacel</strong><small>{recording ? `REC · ${durationLabel} · la captura sigue al minimizar` : 'Consulta información o usa transcripción local'}</small></span></div>
        <div className="operator-chat-head-actions">
          <label className="operator-chat-mode"><span className="sr-only">Modo de trabajo</span><select aria-label="Modo de trabajo" value={mode} onChange={event => setMode(event.target.value as 'assistant' | 'transcription')}><option value="assistant">Control de Salvacel</option><option value="transcription" disabled={!canUseTranscriptions}>Transcripción local</option></select></label>
          <button type="button" className="operator-chat-icon-button" aria-label="Minimizar chat" onClick={toggleChat}><ChevronDown size={18} /></button>
        </div>
      </header>
      <div className="operator-chat-messages" aria-live="polite">
        {!messages.length && !voiceSummaryVisible && <div className="operator-chat-welcome"><Sparkles size={20} /><strong>{mode === 'transcription' ? 'Transcripción local' : '¿Qué necesitas hacer?'}</strong><p>{mode === 'transcription' ? (startAfterConsent ? 'Confirma que el cliente fue informado y el micrófono empezará a capturar.' : 'Pulsa el micrófono para empezar. El resumen de lo entendido aparecerá aquí.') : 'Puedes consultar información autorizada o cambiar a transcripción local para capturar una conversación.'}</p></div>}
        {messages.map((message, index) => <article key={`${index}-${message.role}`} className={`operator-chat-message ${message.role}`}>
          <p>{message.content}</p>
          {message.action && <button type="button" className="sc-button secondary small operator-chat-action" onClick={() => executeAction(index, message.action!)}>{message.action.type === 'navigate' ? `Abrir ${message.action.view}` : message.action.type === 'open_order' ? 'Abrir orden' : message.action.type === 'open_customer' ? 'Abrir perfil del cliente' : message.action.type === 'draft_product' ? 'Preparar accesorio' : message.action.type === 'draft_customer' ? 'Preparar cliente' : 'Abrir formulario de recepción'}<ChevronDown size={14} /></button>}
        </article>)}
        {busy && <div className="operator-chat-thinking" role="status"><span />Consultando información autorizada…</div>}
        {error && <p className="operator-chat-error" role="alert">{error}</p>}
        {voiceSummaryVisible && <article className="operator-chat-message assistant operator-chat-voice-summary" aria-label="Resumen de transcripción local">
          <strong>Esto voy entendiendo</strong>
          <p>{previewStatus || (stableText ? 'Preparando el resumen local…' : 'Escuchando; el resumen aparecerá al procesar el primer fragmento.')}</p>
          {speechTiming && <small>Último fragmento: {speechTiming.queueMs.toFixed(1)} s en cola y {speechTiming.recognitionMs.toFixed(1)} s para transcribir en este equipo.</small>}
          {preview?.summary && <p>{preview.summary}</p>}
          {preview?.uncertainties.map((doubt, index) => <p key={index}>Por confirmar: {doubt}</p>)}
          {finished && !previewIsCurrent && previewStatus.startsWith('No pude') && <button type="button" className="sc-button secondary small" onClick={() => setPreviewRetry(value => value + 1)}>Reintentar análisis completo</button>}
          {preview?.lookup && !prepared && <div className="operator-chat-inline-actions"><strong>Perfiles posibles</strong>{candidates.map(candidate => <button key={candidate.id} type="button" className="sc-button secondary small" aria-pressed={confirmedCustomer?.id === candidate.id} onClick={() => { setConfirmedCustomer(candidate); setIdentityDecided(true); }}>{candidate.firstName} {candidate.lastName} · {candidate.phoneMasked}</button>)}{!identityDecided && <button type="button" className="sc-button secondary small" onClick={() => { setConfirmedCustomer(null); setIdentityDecided(true); }}>Continuar sin vincular perfil</button>}</div>}
          {finished && !prepared && <div className="operator-chat-inline-actions"><strong>¿El cliente dejó los equipos ahora?</strong><button type="button" className="sc-button primary small" disabled={!canPrepareVoiceDraft} onClick={() => { if (!preview || !previewIsCurrent) return; setPrepared(true); onPreparedVoiceDraft?.({ customerId: confirmedCustomer?.id ?? null, customer: preview.customer, devices: preview.devices, summary: preview.summary }); }}>Sí, preparar borrador</button><button type="button" className="sc-button secondary small" onClick={() => void discardTranscription()}>No, descartar</button>{!previewIsCurrent && <small>Espera a que termine la revisión antes de preparar el borrador.</small>}{previewIsCurrent && preview && !preview.devices.length && <small>No se detectó un equipo con claridad; corrige las notas y vuelve a revisar.</small>}{previewIsCurrent && preview?.devices.length && !identityDecided && <small>Confirma un perfil posible o continúa sin vincularlo.</small>}{!canCreateOrder && <small>Tu cuenta no tiene permiso para preparar una orden.</small>}</div>}
          {prepared && <div className="operator-chat-inline-actions"><span role="status">Borrador preparado para esta sesión. {onPreparedVoiceDraft ? 'Continúa en Nueva orden para revisarlo.' : 'La conexión con Nueva orden está pendiente.'}</span><button type="button" className="sc-button secondary small" onClick={() => void discardTranscription()}>Descartar borrador</button></div>}
        </article>}
        <div ref={endRef} />
      </div>
      {canUseTranscriptions && mode === 'transcription' && <div className="operator-chat-consent" aria-label="Confirmación previa de captura">
        {!customerInformed && <label><input type="checkbox" checked={customerInformed} disabled={recording || paused} onChange={event => confirmCustomerInformed(event.target.checked)} /><span>Confirmo que informé al cliente sobre la captura.</span></label>}
        {!transcriptionEnabled && <small>El análisis local no está disponible ahora.</small>}
        {transcriptionEnabled && !speechReady && <small>Whisper local no está listo; puedes escribir notas abajo.</small>}
        {startAfterConsent && !customerInformed && <small>Al confirmar, el micrófono empezará a capturar.</small>}
        {transcriptionError && <p className="operator-chat-error" role="alert">{transcriptionError}</p>}
      </div>}
        {historyOpen && canUseTranscriptions && <section className="operator-transcription-history" aria-label="Historial de fichas de conversación">
          <strong><Clock3 size={15} /> Historial de conversación</strong>
          {localDraft && <article className="operator-transcription-card">
            <strong>Datos sugeridos en esta sesión</strong>
            <dl>{Object.entries(localDraft).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
            <div className="operator-transcription-controls">
              {canCreateOrder && <button type="button" className="sc-button secondary small" onClick={() => void handleLocalDraft(false)}>Usar en nueva orden</button>}
              {canCreateQuote && <button type="button" className="sc-button secondary small" onClick={() => void handleLocalDraft(true)}>Usar en nuevo presupuesto</button>}
              <button type="button" className="sc-button secondary small" onClick={() => setLocalDraft(null)}>Descartar sugerencias</button>
            </div>
          </article>}
          {!transcriptionCards.length && <small>No hay fichas en el historial de este operador.</small>}
          {transcriptionCards.map(card => <article className="operator-transcription-card" key={card.id}>
            <div><strong>{card.status === 'pendiente' ? 'Pendiente' : card.status === 'usada' ? 'Usada' : card.status === 'caducada' ? 'Caducada' : 'Descartada'}</strong><small>{new Date(card.createdAt).toLocaleString('es-MX')}</small></div>
            {card.status === 'pendiente' && <p>{card.summary}</p>}
            {card.status === 'pendiente' && card.fields && <dl>{Object.entries(card.fields).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
            {card.status === 'pendiente' && !card.fields && <p>Transcripción conservada sin interpretar; puedes reintentarla.</p>}
            {card.status === 'pendiente' && <div className="operator-transcription-controls">
              {card.fields && canCreateOrder && <button type="button" className="sc-button secondary small" onClick={() => onUseTranscription(card.id, card.fields!, false)}>Usar en nueva orden</button>}
              {card.fields && canCreateQuote && <button type="button" className="sc-button secondary small" onClick={() => onUseTranscription(card.id, card.fields!, true)}>Usar en nuevo presupuesto</button>}
              {!card.fields && <button type="button" className="sc-button secondary small" disabled={transcriptionBusy} onClick={() => void retryTranscription(card.id)}>Reintentar interpretación</button>}
              {card.hasTranscript && <button type="button" className="sc-button secondary small" onClick={() => void revealTranscription(card.id)}>{expandedTranscript === card.id ? 'Actualizar texto' : 'Ver transcripción'}</button>}
              <button type="button" className="sc-button secondary small" onClick={() => void discardFicha(card.id)}>Descartar ficha</button>
            </div>}
            {expandedTranscript === card.id && revealedTranscripts[card.id] && <details open><summary>Transcripción completa</summary><p>{revealedTranscripts[card.id]}</p></details>}
          </article>)}
        </section>}
      {recording && <div className="operator-chat-recording-bar" role="status" aria-live="polite"><span className="operator-chat-rec-label"><span className="operator-chat-rec-dot" aria-hidden="true" />REC · {durationLabel}</span><button type="button" className="sc-button secondary small" onClick={() => void pauseTranscription()}><Pause size={14} />Pausar</button><button type="button" className="sc-button primary small" disabled={transcriptionBusy} onClick={() => void finishTranscription()}><FileText size={14} />Finalizar</button><button type="button" className="sc-button secondary small" onClick={() => void discardTranscription()}><Trash2 size={14} />Descartar</button></div>}
      {paused && <div className="operator-chat-recording-bar" role="status" aria-live="polite"><span className="operator-chat-paused-label">Pausado · {durationLabel}</span><button type="button" className="sc-button secondary small" disabled={!customerInformed || transcriptionBusy || durationSeconds >= 600} onClick={resumeTranscription}><Play size={14} />Reanudar</button><button type="button" className="sc-button primary small" disabled={transcriptionBusy} onClick={() => void finishTranscription()}><FileText size={14} />Finalizar</button><button type="button" className="sc-button secondary small" disabled={transcriptionBusy} onClick={() => void discardTranscription()}><Trash2 size={14} />Descartar</button></div>}
      <form className="operator-chat-compose" onSubmit={submit}>
        <button type="button" className="operator-chat-tool-button" aria-label="Más herramientas" aria-expanded={toolsOpen} onClick={() => setToolsOpen(value => !value)}><Plus size={20} /></button>
        {toolsOpen && <div className="operator-chat-tools-menu" aria-label="Más herramientas"><button type="button" onClick={() => { setHistoryOpen(value => !value); setToolsOpen(false); }}>Historial de conversación</button><button type="button" disabled={voiceSummaryVisible || prepared || captureStarted || recording || paused} onClick={() => { setMessages([]); setError(''); setHistoryOpen(false); setToolsOpen(false); }}>Nueva conversación</button></div>}
        <textarea aria-label={mode === 'transcription' ? 'Corrección o notas para la transcripción' : 'Mensaje para el asistente'} placeholder={mode === 'transcription' ? (stableText.trim() ? 'Corrige lo que voy entendiendo…' : 'Escribe notas de la conversación…') : 'Escribe una pregunta o instrucción…'} rows={2} maxLength={mode === 'transcription' ? 3000 : 2000} value={text} disabled={busy} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
        {canUseTranscriptions && <button type="button" className={`operator-chat-mic-button${recording ? ' is-recording' : ''}`} aria-label={recording ? 'Transcripción local activa' : 'Iniciar transcripción local'} disabled={recording || transcriptionBusy || finished || prepared} onClick={handleTranscriptionMic}><Mic size={19} /></button>}
        <button type="submit" className="operator-chat-send" aria-label="Enviar mensaje" disabled={busy || !text.trim()}><Send size={17} /></button>
      </form>
      <footer className="operator-chat-foot">La captura sigue al minimizar; se detiene al finalizar o descartar.</footer>
    </section>}
    {launcherHost ? createPortal(launcher, launcherHost) : launcher}

  </>;
}

