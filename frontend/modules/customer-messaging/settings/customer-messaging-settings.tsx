"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { Check, CircleAlert, LoaderCircle, QrCode, RefreshCw, RotateCcw, Save, ShieldCheck } from "lucide-react";
import type { AgentInstructionVersion, LearnedRule, MessagingConfigSnapshot, QrLinkSession } from "@/shared/customer-messaging/contracts";
import type { TeachRuleContext } from "../inbox/types";
import { customerMessagingSettingsApi, type RuleList } from "./api-client";
import { OpenClawModelsPanel } from "./openclaw-models-panel";
import styles from "./settings.module.css";

type DraftForm = Pick<AgentInstructionVersion,
  "baseInstructions" | "identityTone" | "workshopHours" | "publicKnowledge" |
  "clarificationRules" | "escalationRules" | "modelProfileId" | "groupingWindowSeconds" |
  "maxConcurrency" | "aiTimeoutMs" | "proposalsPaused" | "modelProfiles"
> & { changeReason: string };

const blankDraft: DraftForm = {
  baseInstructions: "", identityTone: "", workshopHours: "", publicKnowledge: "",
  clarificationRules: "", escalationRules: "", modelProfileId: null,
  groupingWindowSeconds: 5, maxConcurrency: 2, aiTimeoutMs: 30000,
  proposalsPaused: false, modelProfiles: [], changeReason: "",
};

function formFromVersion(version: AgentInstructionVersion | null): DraftForm {
  if (!version) return blankDraft;
  return {
    baseInstructions: version.baseInstructions,
    identityTone: version.identityTone,
    workshopHours: version.workshopHours,
    publicKnowledge: version.publicKnowledge,
    clarificationRules: version.clarificationRules,
    escalationRules: version.escalationRules,
    modelProfileId: version.modelProfileId,
    groupingWindowSeconds: version.groupingWindowSeconds,
    maxConcurrency: version.maxConcurrency,
    aiTimeoutMs: version.aiTimeoutMs,
    proposalsPaused: version.proposalsPaused,
    modelProfiles: version.modelProfiles,
    changeReason: version.changeReason,
  };
}

function stateLabel(state: string): string {
  const labels: Record<string, string> = {
    connected: "Conectado", linking: "Vinculando", disconnected: "Desconectado",
    degraded: "Con problemas", not_configured: "Sin configurar", plugin_missing: "Falta el canal WhatsApp",
    expired: "QR vencido", cancelled: "Vinculación cancelada", failed: "No se pudo vincular",
  };
  return labels[state] ?? state;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "Sin fecha";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function CustomerMessagingSettings({ teachContext, onClearTeachContext }: { teachContext?: TeachRuleContext | null; onClearTeachContext?: () => void }) {
  const [snapshot, setSnapshot] = useState<MessagingConfigSnapshot | null>(null);
  const [ruleList, setRuleList] = useState<RuleList | null>(null);
  const [form, setForm] = useState<DraftForm>(blankDraft);
  const [qr, setQr] = useState<QrLinkSession | null>(null);
  const [testText, setTestText] = useState("");
  const [testResult, setTestResult] = useState<Awaited<ReturnType<typeof customerMessagingSettingsApi.test>>["result"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ruleMode, setRuleMode] = useState<"single_case_correction" | "permanent_rule">("permanent_rule");
  const [ruleScope, setRuleScope] = useState<"global" | "repair_type" | "brand" | "customer_faq">("global");
  const [ruleScopeValue, setRuleScopeValue] = useState("");
  const [ruleText, setRuleText] = useState("");
  const [ruleReason, setRuleReason] = useState("");
  const [singleCaseGuidance, setSingleCaseGuidance] = useState("");
  const [editingRuleId, setEditingRuleId] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");
  const [editingRuleReason, setEditingRuleReason] = useState("");
  const [rollbackVersion, setRollbackVersion] = useState("");
  const [openClawReloadToken, setOpenClawReloadToken] = useState(0);

  const reload = useCallback(async () => {
    setError(null);
    setOpenClawReloadToken((count) => count + 1);
    try {
      const [nextSnapshot, nextRules] = await Promise.all([
        customerMessagingSettingsApi.snapshot(),
        customerMessagingSettingsApi.rules(),
      ]);
      setSnapshot(nextSnapshot);
      setRuleList(nextRules);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo cargar la configuración.");
    }
  }, []);

  useEffect(() => {
    let current = true;
    Promise.all([customerMessagingSettingsApi.snapshot(), customerMessagingSettingsApi.rules()])
      .then(([nextSnapshot, nextRules]) => {
        if (!current) return;
        setSnapshot(nextSnapshot);
        setRuleList(nextRules);
        setForm(formFromVersion(nextSnapshot.draftVersion ?? nextSnapshot.activeVersion));
      })
      .catch((caught: unknown) => {
        if (current) setError(caught instanceof Error ? caught.message : "No se pudo cargar la configuración.");
      });
    return () => { current = false; };
  }, []);

  const qrSessionId = qr?.linkSessionId;
  const qrAccountId = qr?.accountId;
  const qrStatus = qr?.status;
  useEffect(() => {
    if (!qrSessionId || !qrAccountId || qrStatus !== "linking") return;
    let isMounted = true;
    const timer = window.setInterval(() => {
      void customerMessagingSettingsApi.qrSession(qrSessionId, qrAccountId)
        .then((session) => {
          if (!isMounted) return;
          setQr(session);
          if (session.status === "connected") void reload();
        })
        .catch((caught: unknown) => { if (isMounted) setError(caught instanceof Error ? caught.message : "No se pudo actualizar el estado del QR."); });
    }, 2500);
    return () => { isMounted = false; window.clearInterval(timer); };
  }, [qrSessionId, qrAccountId, qrStatus, reload]);

  const canConfigure = Boolean(ruleList?.permissions.canConfigure);
  const canTeach = Boolean(ruleList?.permissions.canTeach);
  const selectedProfile = useMemo(() => form.modelProfiles.find((profile) => profile.id === form.modelProfileId), [form.modelProfiles, form.modelProfileId]);

  function update<K extends keyof DraftForm>(key: K, value: DraftForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function perform(action: string, callback: () => Promise<void>) {
    setBusy(action); setError(null); setNotice(null);
    try { await callback(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo completar la acción."); }
    finally { setBusy(null); }
  }

  async function saveDraft() {
    await perform("save", async () => {
      const result = await customerMessagingSettingsApi.saveDraft({
        ...form,
        modelProfiles: form.modelProfiles.length > 0 ? form.modelProfiles : undefined,
      });
      setSnapshot((current) => current ? { ...current, draftVersion: result.draftVersion } : current);
      setForm(formFromVersion(result.draftVersion));
      setNotice(`Borrador v${result.draftVersion.versionNumber} guardado en Salvacel.`);
    });
  }

  async function runTest() {
    await perform("test", async () => {
      if (!testText.trim()) throw new Error("Escribe un mensaje ficticio para probar las instrucciones.");
      const result = await customerMessagingSettingsApi.test({
        versionNumber: snapshot?.draftVersion?.versionNumber ?? null,
        sampleCustomerMessage: testText.trim(), sampleOrderStatus: "single_ready",
        modelProfileId: form.modelProfileId,
      });
      setTestResult(result.result);
      setNotice(result.sendPerformed ? "La prueba terminó." : "Prueba terminada sin enviar mensajes.");
    });
  }

  async function publish() {
    await perform("publish", async () => {
      const result = await customerMessagingSettingsApi.publish({
        versionNumber: snapshot?.draftVersion?.versionNumber,
        expectedUpdatedAt: snapshot?.draftVersion?.updatedAt,
        changeReason: form.changeReason,
      });
      await reload();
      setNotice(`Versión v${result.activeVersion.versionNumber} publicada. Runtime ${result.runtimeSync.matchesActiveDatabase ? "verificado" : "pendiente de verificar"}.`);
    });
  }

  async function rollback() {
    await perform("rollback", async () => {
      const targetVersionNumber = Number(rollbackVersion);
      if (!Number.isInteger(targetVersionNumber) || targetVersionNumber < 1) throw new Error("Selecciona una versión anterior válida.");
      const result = await customerMessagingSettingsApi.rollback({ targetVersionNumber, reason: "Reversión solicitada desde Ajustes por el operador." });
      await reload();
      setNotice(`Se activó de nuevo la versión v${result.activeVersion.versionNumber}.`);
    });
  }

  async function startQr(force = false) {
    await perform("qr", async () => {
      const session = await customerMessagingSettingsApi.startQr(force);
      setQr(session);
      setNotice(session.simulated ? "Esta sesión QR es una simulación de desarrollo." : "Escanea el QR desde WhatsApp > Dispositivos vinculados.");
      await reload();
    });
  }

  async function refreshChannel() {
    await perform("channel", async () => {
      const status = await customerMessagingSettingsApi.channelStatus();
      setSnapshot((current) => current ? { ...current, channelStatus: status } : current);
    });
  }

  async function savePanelPrefs(prefs: { panelOpen?: boolean; panelWidth?: number; muted?: boolean; defaultFilter?: "all" | "open" | "pending_reply" | "resolved" }) {
    await perform("prefs", async () => {
      const result = await customerMessagingSettingsApi.updatePrefs(prefs);
      setSnapshot((current) => current ? { ...current, operatorPrefs: result.operatorPrefs } : current);
      setNotice("Preferencias personales del panel guardadas.");
    });
  }

  async function submitRule() {
    await perform("rule", async () => {
      if (!ruleText.trim() || !ruleReason.trim()) throw new Error("Completa la instrucción y el motivo.");
      const result = await customerMessagingSettingsApi.createRule({
        mode: ruleMode, scope: ruleScope, scopeValue: ruleScopeValue,
        instructionText: ruleText.trim(), reason: ruleReason.trim(),
      });
      setRuleText(""); setRuleReason("");
      setSingleCaseGuidance(result.guidanceForRegeneration ?? "");
      setNotice(result.mode === "single_case_correction" ? result.note : "Regla guardada como borrador; todavía no afecta respuestas hasta activarla.");
      await reload();
    });
  }

  async function changeRule(rule: LearnedRule, action: "activate" | "disable") {
    await perform(`rule-${rule.id}`, async () => {
      const result = await customerMessagingSettingsApi.updateRule(rule.id, action === "activate"
        ? { action, expectedVersion: rule.version, confirmedSynthesizedRule: true }
        : { action, expectedVersion: rule.version, reason: "Desactivada desde Ajustes." });
      setNotice(result.runtimePublication.pendingRepublish ? `Regla guardada; falta sincronizar el runtime. ${result.runtimePublication.message}` : result.runtimePublication.message);
      await reload();
    });
  }

  async function saveRuleEdit(rule: LearnedRule) {
    await perform(`edit-rule-${rule.id}`, async () => {
      const result = await customerMessagingSettingsApi.updateRule(rule.id, {
        action: "edit", expectedVersion: rule.version,
        instructionText: editingRuleText.trim(), reason: editingRuleReason.trim(),
      });
      setEditingRuleId(null); setEditingRuleText(""); setEditingRuleReason("");
      setNotice(result.runtimePublication.pendingRepublish ? result.runtimePublication.message : "La regla quedó en borrador y necesita activarse de nuevo para aplicarse.");
      await reload();
    });
  }

  if (!snapshot || !ruleList) {
    return <section className={styles.loading} aria-live="polite"><LoaderCircle className={styles.spin} size={20} />{error ? <span>{error}</span> : <span>Cargando configuración de mensajería…</span>}<button type="button" onClick={() => void reload()}>Reintentar</button></section>;
  }

  const channel = snapshot.channelStatus;
  const active = snapshot.activeVersion;
  const draft = snapshot.draftVersion;
  const status = qr?.status ?? channel.state;

  return <main className={styles.root}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>Atención a clientes</p><h1>Configuración de mensajes</h1><p>Administra el canal, las instrucciones y las reglas con permisos del servidor.</p></div>
      <button className={styles.secondary} type="button" onClick={() => void reload()} disabled={Boolean(busy)}><RefreshCw size={16} />Actualizar</button>
    </header>
    {error && <div className={styles.alert} role="alert"><CircleAlert size={18} />{error}</div>}
    {notice && <div className={styles.success} role="status"><Check size={18} />{notice}</div>}

    <section className={styles.card} aria-labelledby="channel-title">
      <div className={styles.cardHeader}><div><p className={styles.eyebrow}>Canal</p><h2 id="channel-title">WhatsApp</h2></div><span className={`${styles.badge} ${status === "connected" ? styles.good : ""}`}>{stateLabel(status)}</span></div>
      <p className={styles.muted}>{channel.connectedPhone ? `Número conectado: ${channel.connectedPhone}` : channel.diagnostics}</p>
      <p className={styles.safety}><ShieldCheck size={16} /> Las respuestas automáticas permanecen bloqueadas. Vincular el canal no autoriza envíos.</p>
      {qr?.qrDataUrl && qr.status === "linking" && <div className={styles.qrBox}><Image src={qr.qrDataUrl} alt="Código QR temporal para vincular WhatsApp" width={190} height={190} unoptimized /><div><strong>Escanea este código en WhatsApp</strong><span>Caduca: {formatDate(qr.expiresAt)}</span><span>{qr.message || "Mantén abierto este panel para actualizar el estado."}</span></div></div>}
      {qr?.status === "linking" && <button className={styles.secondary} type="button" onClick={() => void perform("cancel-qr", async () => { const result = await customerMessagingSettingsApi.cancelQr(qr.linkSessionId, qr.accountId); setQr(result); })} disabled={Boolean(busy)}>Cancelar vinculación</button>}
      <div className={styles.actions}>
        {canConfigure && <button className={styles.primary} type="button" onClick={() => void startQr(channel.state === "connected")} disabled={Boolean(busy) || status === "linking"}><QrCode size={17} />{channel.state === "connected" ? "Renovar QR" : "Vincular WhatsApp"}</button>}
        <button className={styles.secondary} type="button" onClick={() => void refreshChannel()} disabled={Boolean(busy)}>Consultar estado</button>
      </div>
      {channel.missingCredentials.length > 0 && canConfigure && <details className={styles.details}><summary>Requisitos del servidor ({channel.missingCredentials.length})</summary><ul>{channel.missingCredentials.map((name) => <li key={name}><code>{name}</code></li>)}</ul><p>Los valores y rutas permanecen en el servidor; esta pantalla solo presenta diagnósticos.</p></details>}
      {snapshot.credentials.length > 0 && <details className={styles.details}><summary>Diagnóstico de referencias privadas</summary><ul>{snapshot.credentials.map((item) => <li key={item.envVar}><span><code>{item.envVar}</code> — {item.purpose}</span><b>{item.configured ? "Configurada" : item.requiredForRealOperation ? "Pendiente" : "Opcional"}</b></li>)}</ul></details>}
      <details className={styles.details}><summary>Preferencias personales del panel</summary><p className={styles.muted}>Se guardan por operador y solo controlan cómo aparece el panel en la bandeja.</p><div className={styles.gridCompact}>
        <label className={styles.field}>Ancho del panel<input type="number" min={300} max={600} value={snapshot.operatorPrefs.panelWidth} onChange={(e) => setSnapshot((current) => current ? { ...current, operatorPrefs: { ...current.operatorPrefs, panelWidth: Math.max(300, Math.min(600, Number(e.target.value) || 300)) } } : current)} onBlur={(e) => void savePanelPrefs({ panelWidth: Number(e.target.value) })} /></label>
        <label className={styles.field}>Filtro inicial<select value={snapshot.operatorPrefs.defaultFilter} onChange={(e) => void savePanelPrefs({ defaultFilter: e.target.value as "all" | "open" | "pending_reply" | "resolved" })}><option value="all">Todas</option><option value="open">Abiertas</option><option value="pending_reply">Pendientes de respuesta</option><option value="resolved">Resueltas</option></select></label>
        <label className={styles.toggle}><input type="checkbox" checked={snapshot.operatorPrefs.panelOpen} onChange={(e) => void savePanelPrefs({ panelOpen: e.target.checked })} />Abrir el panel al entrar</label>
        <label className={styles.toggle}><input type="checkbox" checked={snapshot.operatorPrefs.muted} onChange={(e) => void savePanelPrefs({ muted: e.target.checked })} />Silenciar sonidos del panel</label>
      </div></details>
    </section>

    <section className={styles.card} aria-labelledby="instructions-title">
      <div className={styles.cardHeader}><div><p className={styles.eyebrow}>Agente</p><h2 id="instructions-title">Instrucciones y versiones</h2></div><span className={styles.badge}>{active ? `Activa v${active.versionNumber}` : "Sin publicar"}</span></div>
      {snapshot.runtimeSync.error && <div className={styles.alert}><CircleAlert size={17} />No se pudo verificar la versión publicada: {snapshot.runtimeSync.error}</div>}
      {!snapshot.runtimeSync.matchesActiveDatabase && active && <p className={styles.warning}>La versión guardada en Salvacel no coincide todavía con la confirmación del runtime.</p>}
      {!canConfigure ? <p className={styles.muted}>Tu permiso permite consultar la configuración, pero solo alguien con permiso de configuración puede modificarla o publicarla.</p> : <>
        <div className={styles.grid}>
          <label className={styles.field}>Instrucciones base<textarea value={form.baseInstructions} onChange={(e) => update("baseInstructions", e.target.value)} rows={4} /></label>
          <label className={styles.field}>Tono e identidad<textarea value={form.identityTone} onChange={(e) => update("identityTone", e.target.value)} rows={3} /></label>
          <label className={styles.field}>Horario del taller<textarea value={form.workshopHours} onChange={(e) => update("workshopHours", e.target.value)} rows={2} /></label>
          <label className={styles.field}>Información pública<textarea value={form.publicKnowledge} onChange={(e) => update("publicKnowledge", e.target.value)} rows={3} /></label>
          <label className={styles.field}>Cuándo pedir aclaración<textarea value={form.clarificationRules} onChange={(e) => update("clarificationRules", e.target.value)} rows={3} /></label>
          <label className={styles.field}>Cuándo pasar el caso a una persona<textarea value={form.escalationRules} onChange={(e) => update("escalationRules", e.target.value)} rows={3} /></label>
        </div>
        <OpenClawModelsPanel canConfigure={canConfigure} reloadToken={openClawReloadToken} />
        <div className={styles.gridCompact}>
          <label className={styles.field}>Modelo para propuestas<select value={form.modelProfileId ?? ""} onChange={(e) => update("modelProfileId", e.target.value || null)}><option value="">Sin seleccionar</option>{form.modelProfiles.map((profile) => <option key={profile.id} value={profile.id} disabled={!profile.enabled}>{profile.label} · {profile.dataLocality === "local" ? "local" : "remoto"}</option>)}</select>{form.modelProfiles.length === 0 && <small>Guarda el primer borrador para cargar perfiles disponibles.</small>}</label>
          <label className={styles.field}>Agrupar mensajes (segundos)<input type="number" min={1} max={30} value={form.groupingWindowSeconds} onChange={(e) => update("groupingWindowSeconds", Number(e.target.value))} /></label>
          <label className={styles.field}>Propuestas simultáneas<input type="number" min={1} max={16} value={form.maxConcurrency} onChange={(e) => update("maxConcurrency", Number(e.target.value))} /></label>
          <label className={styles.field}>Tiempo máximo IA (ms)<input type="number" min={1000} max={120000} step={1000} value={form.aiTimeoutMs} onChange={(e) => update("aiTimeoutMs", Number(e.target.value))} /></label>
        </div>
        {selectedProfile && <p className={styles.info}>{selectedProfile.dataDestinationNotice}</p>}
        <label className={styles.toggle}><input type="checkbox" checked={form.proposalsPaused} onChange={(e) => update("proposalsPaused", e.target.checked)} />Pausar generación de propuestas (la atención manual sigue disponible)</label>
        <label className={styles.field}>Motivo del cambio<input value={form.changeReason} maxLength={500} onChange={(e) => update("changeReason", e.target.value)} placeholder="Ej. Aclarar cómo informar los tiempos de reparación" /></label>
        <div className={styles.actions}><button className={styles.primary} type="button" onClick={() => void saveDraft()} disabled={Boolean(busy)}><Save size={16} />Guardar borrador</button><span className={styles.muted}>{draft ? `Borrador actual v${draft.versionNumber}, actualizado ${formatDate(draft.updatedAt)}` : "No hay borrador guardado"}</span></div>

        <div className={styles.testBox}><h3>Probar sin enviar</h3><p>Usa un ejemplo ficticio. La prueba no envía mensajes a clientes.</p><label className={styles.field}>Mensaje de ejemplo<textarea value={testText} onChange={(e) => setTestText(e.target.value)} rows={2} placeholder="¿Me pueden decir si ya quedó mi teléfono?" /></label><button className={styles.secondary} type="button" onClick={() => void runTest()} disabled={Boolean(busy)}>{busy === "test" && <LoaderCircle className={styles.spin} size={16} />}Probar instrucciones</button>
          {testResult && <div className={styles.testResult}><b>{testResult.simulated ? "Resultado simulado" : "Resultado del runtime"} · {testResult.latencyMs} ms</b><p>{testResult.draftReply}</p><p>{testResult.explanation}</p>{testResult.doubts.length > 0 && <ul>{testResult.doubts.map((doubt) => <li key={doubt}>{doubt}</li>)}</ul>}{!testResult.safetyChecksPassed && <p className={styles.warning}>La prueba detectó una condición de seguridad que requiere revisión.</p>}</div>}
        </div>
        <div className={styles.actions}><button className={styles.primary} type="button" onClick={() => void publish()} disabled={Boolean(busy) || !draft}><Check size={16} />Publicar borrador</button></div>
      </>}
      <div className={styles.history}><h3>Historial de versiones</h3>{snapshot.history.length === 0 ? <p className={styles.muted}>Todavía no hay versiones guardadas.</p> : <ul>{snapshot.history.map((version) => <li key={version.id}><div><b>v{version.versionNumber} · {version.status === "active" ? "activa" : version.status === "draft" ? "borrador" : version.status === "failed_publish" ? "publicación fallida" : "anterior"}</b><span>{version.changeReason || "Sin motivo registrado"} · {formatDate(version.updatedAt)}</span>{version.publishError && <small className={styles.warning}>{version.publishError}</small>}</div>{canConfigure && version.status !== "active" && version.publishedAt && <button className={styles.secondarySmall} type="button" onClick={() => setRollbackVersion(String(version.versionNumber))}>Elegir para revertir</button>}</li>)}</ul>}
        {canConfigure && <div className={styles.inline}><label className={styles.field}>Versión publicada anterior<select value={rollbackVersion} onChange={(e) => setRollbackVersion(e.target.value)}><option value="">Selecciona versión</option>{snapshot.history.filter((version) => version.status !== "active" && version.publishedAt).map((version) => <option key={version.id} value={version.versionNumber}>v{version.versionNumber} · {version.changeReason || "Sin motivo"}</option>)}</select></label><button className={styles.secondary} type="button" onClick={() => void rollback()} disabled={Boolean(busy) || !rollbackVersion}><RotateCcw size={16} />Revertir</button></div>}
      </div>
    </section>

    <section className={styles.card} aria-labelledby="rules-title">
      <div className={styles.cardHeader}><div><p className={styles.eyebrow}>Enseñanza controlada</p><h2 id="rules-title">Reglas aprendidas</h2></div><span className={styles.badge}>{ruleList.rules.filter((rule) => rule.status === "active").length} activas</span></div>
      <p className={styles.muted}>Una corrección puntual solo sirve para ese caso. Una regla permanente queda como borrador y necesita activación explícita; esto no reentrena el modelo.</p>
      {teachContext && <div className={styles.testResult} role="status"><b>Caso seleccionado desde la bandeja</b><p><strong>Mensaje del cliente:</strong> {teachContext.lastCustomerMessage || "Sin texto"}</p><p><strong>Respuesta revisada:</strong> {teachContext.currentDraftText || "Aún no hay una respuesta redactada"}</p><p>Usa este contexto para redactar una corrección o una regla. No se guarda nada hasta que pulses “Guardar enseñanza”.</p>{onClearTeachContext && <button type="button" className={styles.secondarySmall} onClick={onClearTeachContext}>Quitar contexto</button>}</div>}
      {canTeach && <div className={styles.ruleForm}>
        <div className={styles.gridCompact}><label className={styles.field}>Alcance<select value={ruleMode} onChange={(e) => setRuleMode(e.target.value as typeof ruleMode)}><option value="single_case_correction">Corrección para este caso</option><option value="permanent_rule">Regla permanente</option></select></label><label className={styles.field}>Aplica a<select value={ruleScope} onChange={(e) => setRuleScope(e.target.value as typeof ruleScope)}><option value="global">Todo el taller</option><option value="repair_type">Tipo de reparación</option><option value="brand">Marca</option><option value="customer_faq">Pregunta frecuente</option></select></label>{(ruleScope === "repair_type" || ruleScope === "brand") && <label className={styles.field}>Valor del alcance<input value={ruleScopeValue} onChange={(e) => setRuleScopeValue(e.target.value)} placeholder={ruleScope === "brand" ? "Samsung" : "Cambio de pantalla"} /></label>}</div>
        <label className={styles.field}>Qué debe recordar<textarea value={ruleText} onChange={(e) => setRuleText(e.target.value)} rows={2} /></label><label className={styles.field}>Por qué<textarea value={ruleReason} onChange={(e) => setRuleReason(e.target.value)} rows={2} /></label><button className={styles.secondary} type="button" onClick={() => void submitRule()} disabled={Boolean(busy)}>Guardar enseñanza</button>
      </div>}
      {singleCaseGuidance && <div className={styles.testResult}><b>Corrección para el caso actual (no se guarda como regla permanente)</b><p>{singleCaseGuidance}</p><button type="button" className={styles.secondarySmall} onClick={() => setSingleCaseGuidance("")}>Cerrar</button></div>}
      {ruleList.rules.length === 0 ? <p className={styles.muted}>Aún no hay reglas registradas.</p> : <ul className={styles.ruleList}>{ruleList.rules.map((rule) => <li key={rule.id}>
        <div><div className={styles.cardHeader}><b>{rule.scopeValue ? `${rule.scope}: ${rule.scopeValue}` : rule.scope === "global" ? "Todo el taller" : rule.scope}</b><span className={styles.badge}>{rule.status === "active" ? "Activa" : rule.status === "draft" ? "Borrador" : "Desactivada"} · v{rule.version}</span></div><p>{rule.synthesizedRule}</p><small>{rule.reason} · creada por {rule.createdByName || "operador"} · {formatDate(rule.updatedAt)}</small></div>
        {canTeach && <div className={styles.actions}>
          {rule.status !== "active" && <button className={styles.secondarySmall} type="button" onClick={() => void changeRule(rule, "activate")} disabled={Boolean(busy)}>Activar</button>}
          {rule.status === "active" && <button className={styles.secondarySmall} type="button" onClick={() => void changeRule(rule, "disable")} disabled={Boolean(busy)}>Desactivar</button>}
          <button className={styles.secondarySmall} type="button" onClick={() => { setEditingRuleId(rule.id); setEditingRuleText(rule.instructionText); setEditingRuleReason(rule.reason); }} disabled={Boolean(busy)}>Editar</button>
        </div>}
        {editingRuleId === rule.id && canTeach && <div className={styles.ruleForm}>
          <label className={styles.field}>Instrucción actualizada<textarea rows={3} value={editingRuleText} onChange={(e) => setEditingRuleText(e.target.value)} /></label>
          <label className={styles.field}>Motivo del cambio<input value={editingRuleReason} onChange={(e) => setEditingRuleReason(e.target.value)} /></label>
          <div className={styles.actions}><button className={styles.primary} type="button" onClick={() => void saveRuleEdit(rule)} disabled={Boolean(busy)}>Guardar como nueva versión en borrador</button><button className={styles.secondary} type="button" onClick={() => setEditingRuleId(null)}>Cancelar</button></div>
        </div>}
      </li>)}</ul>}
    </section>

    <footer className={styles.footer}>Contrato {snapshot.contractVersion} · Runtime {snapshot.runtimeSync.matchesActiveDatabase ? "sincronizado con la versión activa" : "pendiente/no coincide"} · QR {qr?.simulated ? "simulado" : "real aún no solicitado"}</footer>
  </main>;
}

export default CustomerMessagingSettings;
