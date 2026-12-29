"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  LogOut,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  buildOpenClawProviderGroups,
  type OpenClawAgentSelectionResult,
  type OpenClawAuthStatusResult,
  type OpenClawMethodKind,
  type OpenClawModelsListResult,
  type OpenClawProbeResult,
  type OpenClawProviderMethodView,
  type OpenClawSetupDetectResult,
  type OpenClawWizardStep,
} from "@/shared/customer-messaging/openclaw-models";
import { customerMessagingSettingsApi } from "./api-client";
import styles from "./settings.module.css";

interface WizardSessionState {
  sessionId: string;
  label: string;
  authKind: string;
  phase: "starting" | "step" | "done" | "cancelled" | "expired" | "error";
  status: string;
  openUrl?: string;
  message?: string;
  error?: string;
  step?: OpenClawWizardStep;
  modelRef?: string;
  gatewayRestartRequired?: boolean;
  polling?: boolean;
}

interface PendingApiKeyForm {
  mode: "direct" | "manual";
  label: string;
  providerId?: string;
  authChoice?: string;
  hint?: string;
}

function methodKindLabel(kind: OpenClawMethodKind): string {
  switch (kind) {
    case "oauth":
      return "Navegador / OAuth";
    case "device-code":
      return "Código de dispositivo";
    case "api-key":
      return "Clave de API / token";
    case "saved-candidate":
      return "Cuenta o modelo detectado";
    case "prepare":
      return "Preparación local";
    case "external-cli":
      return "Solo desde CLI o sesión del equipo";
    case "custom":
      return "Endpoint compatible";
    default:
      return "Asistente OpenClaw";
  }
}

function isExpiredWizardMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("wizard not found") || lower.includes("expired") || lower.includes("expir") || lower.includes("venc");
}

function formatDate(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function OpenClawModelsPanel({
  canConfigure,
  reloadToken = 0,
}: {
  canConfigure: boolean;
  reloadToken?: number;
}) {
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const [detectResult, setDetectResult] = useState<OpenClawSetupDetectResult | null>(null);
  const [authStatus, setAuthStatus] = useState<OpenClawAuthStatusResult | null>(null);
  const [modelsList, setModelsList] = useState<OpenClawModelsListResult | null>(null);
  const [confirmedSelection, setConfirmedSelection] = useState<OpenClawAgentSelectionResult | null>(null);

  const [providerSearch, setProviderSearch] = useState("");
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");

  const [apiKeyForm, setApiKeyForm] = useState<PendingApiKeyForm | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");

  const [wizard, setWizard] = useState<WizardSessionState | null>(null);
  const [wizardTextAnswer, setWizardTextAnswer] = useState("");
  const [wizardMultiAnswer, setWizardMultiAnswer] = useState<string[]>([]);

  const [draftPrimary, setDraftPrimary] = useState<string>("");
  const [draftFallbacks, setDraftFallbacks] = useState<string[]>([]);
  const [fallbackToAdd, setFallbackToAdd] = useState<string>("");
  const [selectionSavedConfirmed, setSelectionSavedConfirmed] = useState(false);

  const [probeResult, setProbeResult] = useState<OpenClawProbeResult | null>(null);
  const [verifyResult, setVerifyResult] = useState<{ ok: boolean; modelRef?: string; latencyMs?: number; status?: string; error?: string } | null>(null);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeWizardIdRef = useRef<string | null>(null);
  const openedUrlsRef = useRef<Set<string>>(new Set());
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchGatewayState = useCallback(async (options?: { refresh?: boolean; ensureAgent?: boolean }) => {
    const shouldRefresh = options?.refresh === true;
    let createdNotice: string | null = null;
    if (options?.ensureAgent !== false) {
      const ensured = await customerMessagingSettingsApi.ensureOpenClawAgent();
      if (ensured.result.created) {
        createdNotice = `OpenClaw preparó el agente dedicado ${ensured.result.agentId}.`;
      }
    }

    const [detectRes, authRes, modelsRes, selectionRes] = await Promise.all([
      customerMessagingSettingsApi.detectOpenClawSetup(),
      customerMessagingSettingsApi.getOpenClawAuthStatus(shouldRefresh),
      customerMessagingSettingsApi.listOpenClawModels(shouldRefresh),
      customerMessagingSettingsApi.getOpenClawSelection(),
    ]);

    return {
      createdNotice,
      detect: detectRes.result,
      auth: authRes.result,
      models: modelsRes.result,
      selection: selectionRes.result,
    };
  }, []);

  const syncFromGateway = useCallback(async (options?: { refresh?: boolean; ensureAgent?: boolean }) => {
    if (!canConfigure) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchGatewayState(options);
      if (!mountedRef.current) return;
      setDetectResult(data.detect);
      setAuthStatus(data.auth);
      setModelsList(data.models);
      setConfirmedSelection(data.selection);
      setDraftPrimary(data.selection.primary ?? "");
      setDraftFallbacks(data.selection.fallbacks ?? []);
      setSelectionSavedConfirmed(false);
      if (data.createdNotice) setPanelNotice(data.createdNotice);
    } catch (caught) {
      if (!mountedRef.current) return;
      setLoadError(caught instanceof Error ? caught.message : "No se pudo consultar el estado real del Gateway de OpenClaw.");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [canConfigure, fetchGatewayState]);

  useEffect(() => {
    if (!canConfigure) return;
    let current = true;
    fetchGatewayState({ refresh: reloadToken > 0, ensureAgent: true })
      .then((data) => {
        if (!current) return;
        setLoadError(null);
        setDetectResult(data.detect);
        setAuthStatus(data.auth);
        setModelsList(data.models);
        setConfirmedSelection(data.selection);
        setDraftPrimary(data.selection.primary ?? "");
        setDraftFallbacks(data.selection.fallbacks ?? []);
        setSelectionSavedConfirmed(false);
        if (data.createdNotice) setPanelNotice(data.createdNotice);
      })
      .catch((caught: unknown) => {
        if (!current) return;
        setLoadError(caught instanceof Error ? caught.message : "No se pudo consultar el estado real del Gateway de OpenClaw.");
      });
    return () => {
      current = false;
    };
  }, [canConfigure, reloadToken, fetchGatewayState]);

  const providerGroups = useMemo(
    () => buildOpenClawProviderGroups({ detect: detectResult, authStatus, modelsList }),
    [detectResult, authStatus, modelsList],
  );

  const filteredProviders = useMemo(() => {
    const query = providerSearch.trim().toLowerCase();
    if (!query) return providerGroups;
    return providerGroups.filter((group) =>
      group.label.toLowerCase().includes(query)
      || group.id.toLowerCase().includes(query)
      || group.methods.some((method) =>
        method.label.toLowerCase().includes(query)
        || (method.hint ?? "").toLowerCase().includes(query)),
    );
  }, [providerGroups, providerSearch]);

  const effectiveSelectedProvider = useMemo(() => {
    if (selectedProviderId) {
      const exact = providerGroups.find((group) => group.id === selectedProviderId);
      if (exact) return exact;
    }
    return filteredProviders[0] ?? providerGroups[0] ?? null;
  }, [providerGroups, filteredProviders, selectedProviderId]);

  const availableModels = useMemo(
    () => (modelsList?.models ?? []).filter((model) => model.available !== false),
    [modelsList],
  );

  const unavailableModels = useMemo(
    () => (modelsList?.models ?? []).filter((model) => model.available === false),
    [modelsList],
  );

  const fallbackCandidates = useMemo(
    () => availableModels.filter((model) => model.modelRef !== draftPrimary && !draftFallbacks.includes(model.modelRef)),
    [availableModels, draftPrimary, draftFallbacks],
  );

  const hasUnsavedSelectionChanges = useMemo(() => {
    const currentPrimary = confirmedSelection?.inheritedFromDefaults ? "" : (confirmedSelection?.primary ?? "");
    const currentFallbacks = confirmedSelection?.inheritedFromDefaults ? [] : (confirmedSelection?.fallbacks ?? []);
    if (draftPrimary !== currentPrimary) return true;
    if (draftFallbacks.length !== currentFallbacks.length) return true;
    return draftFallbacks.some((item, index) => item !== currentFallbacks[index]);
  }, [confirmedSelection, draftPrimary, draftFallbacks]);

  const openAuthUrlOnce = useCallback((url: string | undefined) => {
    if (!url || openedUrlsRef.current.has(url)) return;
    openedUrlsRef.current.add(url);
    window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const runWizardNext = useCallback(async (
    sessionId: string,
    label: string,
    authKind: string,
    initialAnswer?: { stepId: string; value?: unknown },
  ) => {
    if (!mountedRef.current || activeWizardIdRef.current !== sessionId) return;
    clearPollTimer();

    let nextAnswer = initialAnswer;
    let autoLoopDepth = 0;

    while (mountedRef.current && activeWizardIdRef.current === sessionId) {
      try {
        const response = await customerMessagingSettingsApi.wizardOperation({
          operation: "wizard.next",
          sessionId,
          ...(nextAnswer ? { answer: nextAnswer } : {}),
        });
        if (!mountedRef.current || activeWizardIdRef.current !== sessionId) return;

        const result = response.result;
        const step = result.step;
        const openUrl = result.openUrl ?? step?.externalUrl;
        if (openUrl) openAuthUrlOnce(openUrl);

        if (result.done === true || result.status === "done" || result.status === "cancelled" || result.status === "error") {
          activeWizardIdRef.current = null;
          const status = result.status ?? (result.done ? "done" : "error");
          if (status === "done") {
            setWizard({
              sessionId,
              label,
              authKind,
              phase: "done",
              status: "done",
              message: result.message || "OpenClaw completó la autenticación y actualizó las credenciales.",
              modelRef: result.modelActivation?.modelRef ?? result.modelRef ?? result.preparedModelRef,
              gatewayRestartRequired: result.modelActivation?.gatewayRestartRequired === true,
            });
            setPanelNotice("Autenticación confirmada por OpenClaw. Actualizando catálogo de modelos…");
            await syncFromGateway({ refresh: true, ensureAgent: false });
            return;
          }
          if (status === "cancelled") {
            setWizard({
              sessionId,
              label,
              authKind,
              phase: "cancelled",
              status: "cancelled",
              message: result.error || result.message || "La sesión de autenticación fue cancelada en OpenClaw.",
            });
            return;
          }
          const errText = result.error || result.message || "OpenClaw informó un error durante la autenticación.";
          setWizard({
            sessionId,
            label,
            authKind,
            phase: isExpiredWizardMessage(errText) ? "expired" : "error",
            status: "error",
            error: errText,
          });
          return;
        }

        // Auto-acknowledge intermediate note steps for OAuth / device-code flows (matching OpenClaw Control UI).
        if (
          step
          && step.type === "note"
          && step.id
          && (authKind === "oauth" || authKind === "device-code")
          && autoLoopDepth < 4
        ) {
          setWizard({
            sessionId,
            label,
            authKind,
            phase: "step",
            status: result.status ?? "running",
            openUrl,
            message: step.message ?? result.message,
            step,
            polling: true,
          });
          nextAnswer = { stepId: step.id };
          autoLoopDepth += 1;
          continue;
        }

        if (step) {
          const defaultText = typeof step.initialValue === "string" && !step.sensitive ? step.initialValue : "";
          const defaultMulti = Array.isArray(step.initialValue)
            ? step.initialValue.filter((item): item is string => typeof item === "string")
            : [];
          setWizardTextAnswer(defaultText);
          setWizardMultiAnswer(defaultMulti);
        }

        const shouldPollGateway = Boolean(
          step
          && (step.executor === "gateway" || step.type === "progress" || Boolean(step.deviceCode)),
        );

        setWizard({
          sessionId,
          label,
          authKind,
          phase: "step",
          status: result.status ?? "running",
          openUrl,
          message: step?.message ?? result.message,
          error: result.error,
          step,
          polling: shouldPollGateway,
        });

        if (shouldPollGateway) {
          await new Promise<void>((resolveDelay) => {
            pollTimerRef.current = window.setTimeout(() => {
              pollTimerRef.current = null;
              resolveDelay();
            }, 1200);
          });
          nextAnswer = undefined;
          autoLoopDepth = 0;
          continue;
        }

        return;
      } catch (caught) {
        if (!mountedRef.current || activeWizardIdRef.current !== sessionId) return;
        const errText = caught instanceof Error ? caught.message : "No se pudo consultar el avance en OpenClaw.";
        activeWizardIdRef.current = null;
        setWizard({
          sessionId,
          label,
          authKind,
          phase: isExpiredWizardMessage(errText) ? "expired" : "error",
          status: "error",
          error: isExpiredWizardMessage(errText)
            ? "La sesión de autenticación venció o ya no existe en OpenClaw. Inicia una nueva sesión para reintentar sin duplicar perfiles."
            : errText,
        });
        return;
      }
    }
  }, [clearPollTimer, openAuthUrlOnce, syncFromGateway]);

  async function startWizardSession(params: {
    label: string;
    authKind: string;
    request: (sessionId: string) => Promise<{ result: { sessionId?: string; done?: boolean; status?: string; error?: string; message?: string; openUrl?: string; step?: OpenClawWizardStep; modelActivation?: { modelRef: string; gatewayRestartRequired?: boolean }; modelRef?: string; preparedModelRef?: string } }>;
  }) {
    clearPollTimer();
    openedUrlsRef.current.clear();
    const sessionId = window.crypto.randomUUID();
    activeWizardIdRef.current = sessionId;
    setLoadError(null);
    setPanelNotice(null);
    setWizardTextAnswer("");
    setWizardMultiAnswer([]);
    setWizard({
      sessionId,
      label: params.label,
      authKind: params.authKind,
      phase: "starting",
      status: "starting",
      message: "Iniciando flujo nativo en OpenClaw…",
    });

    setBusyAction(`wizard:${sessionId}`);
    try {
      const started = await params.request(sessionId);
      if (!mountedRef.current || activeWizardIdRef.current !== sessionId) return;
      const res = started.result;
      const effectiveSessionId = res.sessionId || sessionId;
      activeWizardIdRef.current = effectiveSessionId;

      if (res.openUrl) openAuthUrlOnce(res.openUrl);
      if (res.done === true || res.status === "done" || res.status === "cancelled" || res.status === "error") {
        activeWizardIdRef.current = null;
        if (res.status === "done" || res.done === true) {
          setWizard({
            sessionId: effectiveSessionId,
            label: params.label,
            authKind: params.authKind,
            phase: "done",
            status: "done",
            message: res.message || "OpenClaw completó la configuración.",
            modelRef: res.modelActivation?.modelRef ?? res.modelRef ?? res.preparedModelRef,
            gatewayRestartRequired: res.modelActivation?.gatewayRestartRequired === true,
          });
          await syncFromGateway({ refresh: true, ensureAgent: false });
          return;
        }
        setWizard({
          sessionId: effectiveSessionId,
          label: params.label,
          authKind: params.authKind,
          phase: res.status === "cancelled" ? "cancelled" : "error",
          status: res.status ?? "error",
          error: res.error || res.message || "OpenClaw no pudo iniciar la sesión.",
        });
        return;
      }

      // Immediately fetch the first step (OpenClaw start RPC returns { done: false, status: "running" }).
      if (res.step) {
        if (res.step.externalUrl) openAuthUrlOnce(res.step.externalUrl);
        setWizard({
          sessionId: effectiveSessionId,
          label: params.label,
          authKind: params.authKind,
          phase: "step",
          status: res.status ?? "running",
          openUrl: res.openUrl ?? res.step.externalUrl,
          message: res.step.message ?? res.message,
          step: res.step,
        });
      } else {
        await runWizardNext(effectiveSessionId, params.label, params.authKind);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      activeWizardIdRef.current = null;
      const message = caught instanceof Error ? caught.message : "No se pudo iniciar la autenticación en OpenClaw.";
      setWizard({
        sessionId,
        label: params.label,
        authKind: params.authKind,
        phase: "error",
        status: "error",
        error: message,
      });
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function handleMethodAction(method: OpenClawProviderMethodView) {
    if (method.action.type === "unavailable") return;
    setLoadError(null);
    setPanelNotice(null);

    if (method.action.type === "direct_api_key") {
      setApiKeyForm({
        mode: "direct",
        label: `${effectiveSelectedProvider?.label ?? method.action.providerId} · Clave de API`,
        providerId: method.action.providerId,
        hint: method.hint,
      });
      setApiKeyInput("");
      return;
    }

    if (method.action.type === "manual_api_key") {
      setApiKeyForm({
        mode: "manual",
        label: method.label,
        authChoice: method.action.authChoice,
        providerId: method.action.providerId,
        hint: method.hint,
      });
      setApiKeyInput("");
      return;
    }

    if (method.action.type === "auth_wizard") {
      const { authChoice, authKind } = method.action;
      await startWizardSession({
        label: method.label,
        authKind: method.kind === "oauth" ? "oauth" : method.kind === "device-code" ? "device-code" : authKind,
        request: (sessionId) =>
          customerMessagingSettingsApi.wizardOperation({
            operation: "openclaw.setup.auth.start",
            authChoice,
            sessionId,
          }),
      });
      return;
    }

    if (method.action.type === "prepare_wizard") {
      const { authChoice } = method.action;
      await startWizardSession({
        label: method.label,
        authKind: "prepare",
        request: (sessionId) =>
          customerMessagingSettingsApi.wizardOperation({
            operation: "openclaw.setup.prepare.start",
            authChoice,
            sessionId,
          }),
      });
      return;
    }

    if (method.action.type === "activate_candidate") {
      const { kind, modelRef } = method.action;
      await startWizardSession({
        label: method.label,
        authKind: "activate",
        request: (sessionId) =>
          customerMessagingSettingsApi.wizardOperation({
            operation: "openclaw.setup.activate.start",
            kind,
            modelRef,
            sessionId,
          }),
      });
    }
  }

  async function submitApiKeyForm() {
    if (!apiKeyForm) return;
    const trimmedKey = apiKeyInput.trim();
    if (!trimmedKey) {
      setLoadError("Escribe la clave o token solicitado por OpenClaw.");
      return;
    }
    setApiKeyInput("");
    setLoadError(null);
    setPanelNotice(null);

    if (apiKeyForm.mode === "direct" && apiKeyForm.providerId) {
      setBusyAction("api-key-direct");
      try {
        const res = await customerMessagingSettingsApi.setOpenClawApiKey(apiKeyForm.providerId, trimmedKey);
        setApiKeyForm(null);
        setPanelNotice(
          res.result.warning
            ? `OpenClaw guardó la clave (${res.result.profileId ?? apiKeyForm.providerId}). Aviso: ${res.result.warning}`
            : `OpenClaw guardó la clave de API para ${res.result.provider} (${res.result.profileId ?? "perfil"}). Actualizando catálogo…`,
        );
        await syncFromGateway({ refresh: true, ensureAgent: false });
      } catch (caught) {
        setLoadError(caught instanceof Error ? caught.message : "OpenClaw no pudo guardar la clave de API.");
      } finally {
        setBusyAction(null);
      }
      return;
    }

    if (apiKeyForm.mode === "manual" && apiKeyForm.authChoice) {
      const choiceId = apiKeyForm.authChoice;
      const formLabel = apiKeyForm.label;
      setApiKeyForm(null);
      await startWizardSession({
        label: formLabel,
        authKind: "secret",
        request: (sessionId) =>
          customerMessagingSettingsApi.wizardOperation({
            operation: "openclaw.setup.activate.start",
            kind: "api-key",
            authChoice: choiceId,
            apiKey: trimmedKey,
            sessionId,
          }),
      });
    }
  }

  async function submitWizardStep(explicitValue?: unknown) {
    if (!wizard || wizard.phase !== "step") return;
    const step = wizard.step;
    setBusyAction("wizard-answer");
    try {
      const answer = step?.id
        ? {
            stepId: step.id,
            ...(explicitValue !== undefined
              ? { value: explicitValue }
              : step.type === "multiselect"
                ? { value: wizardMultiAnswer }
                : step.type === "text"
                  ? { value: wizardTextAnswer }
                  : {}),
          }
        : undefined;
      if (step?.sensitive) setWizardTextAnswer("");
      await runWizardNext(wizard.sessionId, wizard.label, wizard.authKind, answer);
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function refreshWizardStatus() {
    if (!wizard || (wizard.phase !== "step" && wizard.phase !== "starting")) return;
    setBusyAction("wizard-refresh");
    try {
      await runWizardNext(wizard.sessionId, wizard.label, wizard.authKind);
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function cancelWizardSession() {
    if (!wizard) return;
    clearPollTimer();
    const sessionId = wizard.sessionId;
    activeWizardIdRef.current = null;
    setBusyAction("wizard-cancel");
    try {
      await customerMessagingSettingsApi.wizardOperation({
        operation: "wizard.cancel",
        sessionId,
      });
      setWizard({
        ...wizard,
        phase: "cancelled",
        status: "cancelled",
        polling: false,
        message: "Sesión cancelada en OpenClaw. Puedes iniciar otra cuando quieras sin duplicar perfiles.",
      });
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : "No se pudo cancelar en OpenClaw.";
      setWizard({
        ...wizard,
        phase: isExpiredWizardMessage(msg) ? "expired" : "cancelled",
        status: "cancelled",
        polling: false,
        message: isExpiredWizardMessage(msg)
          ? "La sesión ya había vencido en OpenClaw."
          : `Sesión cerrada localmente (${msg}).`,
      });
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function handleProbeProvider(provider: string) {
    setBusyAction(`probe:${provider}`);
    setLoadError(null);
    setProbeResult(null);
    try {
      const res = await customerMessagingSettingsApi.probeOpenClawProvider(provider);
      setProbeResult(res.result);
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "No se pudo probar la conexión del proveedor.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLogoutProvider(input: { provider: string; credentialType?: "api_key"; profileIds?: string[] }) {
    setBusyAction(`logout:${input.provider}`);
    setLoadError(null);
    setPanelNotice(null);
    try {
      const res = await customerMessagingSettingsApi.logoutOpenClawAuth(input);
      setPanelNotice(
        res.result.warning
          ? `Acceso retirado en OpenClaw. Aviso: ${res.result.warning}`
          : `Acceso retirado en OpenClaw para ${res.result.provider}.`,
      );
      await syncFromGateway({ refresh: true, ensureAgent: false });
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "No se pudo retirar la credencial en OpenClaw.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveModelSelection() {
    if (!draftPrimary) {
      setLoadError("Elige un modelo principal disponible del catálogo de OpenClaw.");
      return;
    }
    const cleanFallbacks = [...new Set(draftFallbacks)].filter((ref) => ref !== draftPrimary).slice(0, 5);
    setBusyAction("save-selection");
    setLoadError(null);
    setPanelNotice(null);
    setSelectionSavedConfirmed(false);
    try {
      const saved = await customerMessagingSettingsApi.setOpenClawSelection(draftPrimary, cleanFallbacks);
      if (saved.result.confirmed !== true) {
        throw new Error("OpenClaw no confirmó el resultado de la operación.");
      }
      // Re-read real Gateway state after save to confirm UI matches OpenClaw.
      await syncFromGateway({ refresh: false, ensureAgent: false });
      setSelectionSavedConfirmed(true);
      setPanelNotice(`Guardado y confirmado por OpenClaw para ${saved.result.selection.agentId}: ${saved.result.primary}.`);
    } catch (caught) {
      setSelectionSavedConfirmed(false);
      setLoadError(caught instanceof Error ? caught.message : "OpenClaw no confirmó el guardado de la selección.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyConfiguredModel() {
    setBusyAction("verify-model");
    setLoadError(null);
    setVerifyResult(null);
    try {
      const res = await customerMessagingSettingsApi.verifyOpenClawSetup();
      setVerifyResult(res.result);
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "No se pudo verificar el modelo en OpenClaw.");
    } finally {
      setBusyAction(null);
    }
  }

  function addFallback(modelRef: string) {
    if (!modelRef || modelRef === draftPrimary || draftFallbacks.includes(modelRef) || draftFallbacks.length >= 5) return;
    setDraftFallbacks((current) => [...current, modelRef]);
    setFallbackToAdd("");
    setSelectionSavedConfirmed(false);
  }

  function removeFallback(modelRef: string) {
    setDraftFallbacks((current) => current.filter((item) => item !== modelRef));
    setSelectionSavedConfirmed(false);
  }

  function moveFallback(index: number, delta: -1 | 1) {
    setDraftFallbacks((current) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= current.length) return current;
      const copy = [...current];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, item);
      return copy;
    });
    setSelectionSavedConfirmed(false);
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedValue(text);
      window.setTimeout(() => setCopiedValue((cur) => (cur === text ? null : cur)), 2000);
    } catch {
      // Clipboard API may be blocked in non-secure contexts.
    }
  }

  const catalogEmptyReason = useMemo(() => {
    if (availableModels.length > 0) return null;
    if (authStatus?.unavailable?.message) return authStatus.unavailable.message;
    const rejected = (modelsList?.providerOutcomes ?? []).filter((o) => o.status === "auth-rejected" || o.status === "unavailable");
    if (rejected.length > 0) {
      return `OpenClaw reportó fallos en el catálogo: ${rejected.map((o) => `${o.provider} (${o.status})`).join(", ")}.`;
    }
    if ((authStatus?.providers ?? []).length === 0) {
      return "Todavía no hay un proveedor autenticado para salvacel-customer-replies. Elige un proveedor arriba y completa su acceso en OpenClaw.";
    }
    return "El Gateway de OpenClaw no anunció modelos disponibles para salvacel-customer-replies con las credenciales actuales.";
  }, [availableModels.length, authStatus, modelsList]);

  if (!canConfigure) {
    return (
      <section className={styles.testBox} aria-labelledby="openclaw-models-title">
        <h3 id="openclaw-models-title">Proveedores y modelos de OpenClaw</h3>
        <p className={styles.muted}>Solo cuentas con permiso de configuración pueden administrar proveedores y modelos del agente.</p>
      </section>
    );
  }

  const busy = loading || Boolean(busyAction);

  return (
    <section className={styles.openclawPanel} aria-labelledby="openclaw-models-title">
      <div className={styles.cardHeader}>
        <div>
          <p className={styles.eyebrow}>Gateway OpenClaw · salvacel-customer-replies</p>
          <h3 id="openclaw-models-title">Proveedores, autenticación y modelos</h3>
        </div>
        <button
          className={styles.secondarySmall}
          type="button"
          onClick={() => void syncFromGateway({ refresh: true, ensureAgent: true })}
          disabled={busy}
        >
          <RefreshCw size={14} className={loading ? styles.spin : undefined} />
          {loading ? "Consultando…" : "Actualizar desde OpenClaw"}
        </button>
      </div>

      <p className={styles.muted}>
        OpenClaw es la fuente de verdad para proveedores, credenciales y catálogo. Los cambios aquí aplican únicamente al agente{" "}
        <code>{confirmedSelection?.agentId ?? "salvacel-customer-replies"}</code>; <code>main</code> y los demás agentes no se modifican.
      </p>

      {loadError && (
        <div className={styles.alert} role="alert">
          <CircleAlert size={16} />
          <span>{loadError}</span>
        </div>
      )}
      {panelNotice && (
        <div className={styles.success} role="status">
          <Check size={16} />
          <span>{panelNotice}</span>
        </div>
      )}

      {/* 1. Estado confirmado por OpenClaw */}
      <div className={styles.openclawStatusStrip} data-openclaw-selection-status>
        <div>
          <strong>Estado confirmado por OpenClaw</strong>
          {confirmedSelection ? (
            <p className={styles.muted}>
              Agente <code>{confirmedSelection.agentId}</code>:{" "}
              {confirmedSelection.primary ? (
                <>
                  principal <code>{confirmedSelection.primary}</code>
                  {confirmedSelection.inheritedFromDefaults ? " (heredado de defaults, aún sin fijar para este agente)" : " (confirmado en este agente)"}
                  {confirmedSelection.fallbacks.length > 0
                    ? ` · alternativas: ${confirmedSelection.fallbacks.join(" → ")}`
                    : " · sin alternativas"}
                </>
              ) : (
                "sin modelo asignado todavía."
              )}
            </p>
          ) : (
            <p className={styles.muted}>{loading ? "Leyendo configuración actual del Gateway…" : "Aún no se ha confirmado el estado del Gateway."}</p>
          )}
        </div>
        {confirmedSelection?.primary && !confirmedSelection.inheritedFromDefaults && (
          <button
            className={styles.secondarySmall}
            type="button"
            onClick={() => void handleVerifyConfiguredModel()}
            disabled={busy}
          >
            <ShieldCheck size={14} />
            Probar modelo activo
          </button>
        )}
      </div>

      {verifyResult && (
        <div className={verifyResult.ok ? styles.success : styles.alert} role="status">
          {verifyResult.ok ? <Check size={16} /> : <CircleAlert size={16} />}
          <span>
            {verifyResult.ok
              ? `OpenClaw verificó ${verifyResult.modelRef ?? "el modelo activo"}${typeof verifyResult.latencyMs === "number" ? ` en ${verifyResult.latencyMs} ms` : ""}.`
              : `Verificación fallida (${verifyResult.status ?? "error"}): ${verifyResult.error ?? "Sin detalle."}`}
          </span>
        </div>
      )}

      {/* 2. Selector dinámico de proveedores y métodos */}
      <div className={styles.openclawSplit}>
        <div className={styles.openclawColumn}>
          <div className={styles.openclawSubhead}>
            <h4>1. Proveedores anunciados por OpenClaw ({providerGroups.length})</h4>
            <input
              type="search"
              className={styles.searchInput}
              value={providerSearch}
              onChange={(event) => setProviderSearch(event.target.value)}
              placeholder="Filtrar proveedor o método…"
              aria-label="Filtrar proveedores de OpenClaw"
            />
          </div>

          {providerGroups.length === 0 ? (
            <p className={styles.muted}>
              {loading
                ? "Consultando proveedores y complementos instalados…"
                : "El Gateway no devolvió proveedores ni métodos de acceso disponibles en esta instalación."}
            </p>
          ) : filteredProviders.length === 0 ? (
            <p className={styles.muted}>Ningún proveedor coincide con «{providerSearch}».</p>
          ) : (
            <ul className={styles.providerList} aria-label="Lista de proveedores de OpenClaw">
              {filteredProviders.map((group) => {
                const isSelected = effectiveSelectedProvider?.id === group.id;
                return (
                  <li key={group.id}>
                    <button
                      type="button"
                      className={`${styles.providerButton} ${isSelected ? styles.providerButtonActive : ""}`}
                      onClick={() => {
                        setSelectedProviderId(group.id);
                        setApiKeyForm(null);
                        setApiKeyInput("");
                        setProbeResult(null);
                      }}
                    >
                      <span className={styles.providerTitleRow}>
                        <strong>{group.label}</strong>
                        {group.hasSavedAccess && <span className={`${styles.badge} ${styles.good}`}>Acceso guardado</span>}
                      </span>
                      <small>
                        {group.methods.length} {group.methods.length === 1 ? "método" : "métodos"}
                        {group.availableModelCount > 0 ? ` · ${group.availableModelCount} modelos` : ""}
                        {group.catalogOutcome && group.catalogOutcome !== "ready" ? ` · ${group.catalogOutcome}` : ""}
                      </small>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className={styles.openclawColumn}>
          <h4>
            2. Métodos disponibles
            {effectiveSelectedProvider ? ` · ${effectiveSelectedProvider.label}` : ""}
          </h4>

          {!effectiveSelectedProvider ? (
            <p className={styles.muted}>Selecciona un proveedor de la lista para ver sus métodos admitidos por OpenClaw.</p>
          ) : (
            <div className={styles.methodStack}>
              {/* Cuentas / credenciales ya guardadas en OpenClaw para este proveedor */}
              {effectiveSelectedProvider.authStatus && (effectiveSelectedProvider.authStatus.profiles.length > 0 || effectiveSelectedProvider.authStatus.apiKey) && (
                <div className={styles.savedAuthBox}>
                  <div className={styles.cardHeader}>
                    <strong>Credenciales guardadas en OpenClaw</strong>
                    <button
                      type="button"
                      className={styles.secondarySmall}
                      onClick={() => void handleProbeProvider(effectiveSelectedProvider.authStatus!.provider)}
                      disabled={busy}
                    >
                      Probar acceso
                    </button>
                  </div>
                  {effectiveSelectedProvider.authStatus.apiKey && (
                    <div className={styles.savedAuthRow}>
                      <span>
                        Clave API ({effectiveSelectedProvider.authStatus.apiKey.source === "env"
                          ? `variable ${effectiveSelectedProvider.authStatus.apiKey.envVar ?? "de entorno"}`
                          : "configuración del Gateway"})
                      </span>
                      {effectiveSelectedProvider.authStatus.apiKey.source === "config" && (
                        <button
                          type="button"
                          className={styles.secondarySmall}
                          onClick={() => void handleLogoutProvider({
                            provider: effectiveSelectedProvider.authStatus!.provider,
                            credentialType: "api_key",
                          })}
                          disabled={busy}
                        >
                          <Trash2 size={13} />
                          Quitar clave
                        </button>
                      )}
                    </div>
                  )}
                  {effectiveSelectedProvider.authStatus.profiles.map((profile, idx) => (
                    <div key={profile.profileId ?? `profile-${idx}`} className={styles.savedAuthRow}>
                      <div>
                        <strong>{profile.email || profile.displayName || profile.profileId || `Perfil ${idx + 1}`}</strong>
                        <small>
                          {profile.mode ?? "credencial"} · estado {profile.status ?? "activo"}
                          {profile.source ? ` · origen ${profile.source}` : ""}
                          {profile.expiryLabel
                            ? ` · vence en ${profile.expiryLabel}`
                            : profile.expiresAt
                              ? ` · vence ${formatDate(profile.expiresAt)}`
                              : ""}
                        </small>
                      </div>
                      {profile.logoutSupported && profile.profileId && (
                        <button
                          type="button"
                          className={styles.secondarySmall}
                          onClick={() => void handleLogoutProvider({
                            provider: effectiveSelectedProvider.authStatus!.provider,
                            profileIds: [profile.profileId!],
                          })}
                          disabled={busy}
                        >
                          <LogOut size={13} />
                          Quitar
                        </button>
                      )}
                    </div>
                  ))}
                  {probeResult && probeResult.provider === effectiveSelectedProvider.authStatus.provider && (
                    <p className={styles.muted} role="status">
                      Prueba en vivo: <strong>{probeResult.status}</strong>
                      {typeof probeResult.latencyMs === "number" ? ` · ${probeResult.latencyMs} ms` : ""}
                      {probeResult.error ? ` · ${probeResult.error}` : ""}
                    </p>
                  )}
                </div>
              )}

              {/* Lista de métodos ofrecidos por OpenClaw para este proveedor */}
              {effectiveSelectedProvider.methods.length > 0 ? (
                <ul className={styles.ruleList}>
                  {effectiveSelectedProvider.methods.map((method) => (
                    <li key={method.key}>
                      <div>
                        <span className={styles.providerTitleRow}>
                          <strong>{method.label}</strong>
                          <span className={styles.badge}>{methodKindLabel(method.kind)}</span>
                        </span>
                        {method.hint && <small>{method.hint}</small>}
                      </div>
                      <button
                        type="button"
                        className={styles.secondarySmall}
                        onClick={() => void handleMethodAction(method)}
                        disabled={busy || !method.available || (wizard?.phase === "starting" || wizard?.phase === "step")}
                      >
                        {method.kind === "api-key" ? <KeyRound size={14} /> : method.kind === "oauth" ? <ExternalLink size={14} /> : null}
                        {method.kind === "api-key"
                          ? "Configurar clave"
                          : method.kind === "oauth" || method.kind === "device-code"
                            ? "Iniciar acceso"
                            : method.kind === "saved-candidate"
                              ? "Verificar y usar"
                              : "Usar método"}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.muted}>OpenClaw no anunció métodos interactivos ni de clave para este proveedor en esta instalación.</p>
              )}

              {/* Métodos reportados como no disponibles por OpenClaw */}
              {effectiveSelectedProvider.unavailableMethods.length > 0 && (
                <div className={styles.unavailableBox}>
                  <strong>No disponibles en esta instalación (según OpenClaw)</strong>
                  <ul>
                    {effectiveSelectedProvider.unavailableMethods.map((item) => (
                      <li key={item.id}>
                        <strong>{item.label}</strong>: {item.reason}
                        {item.detail ? ` (${item.detail})` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Formulario acotado de clave de API (se limpia inmediatamente al enviar) */}
      {apiKeyForm && (
        <div className={styles.testResult} role="region" aria-label="Captura de clave de API para OpenClaw">
          <strong>{apiKeyForm.label}</strong>
          <p>
            La clave se envía al flujo nativo de OpenClaw para guardarse en su almacén de credenciales. Salvacel no guarda ni vuelve a mostrar la clave.
          </p>
          {apiKeyForm.hint && <p className={styles.muted}>{apiKeyForm.hint}</p>}
          <label className={styles.field}>
            Clave o token
            <input
              type="password"
              value={apiKeyInput}
              onChange={(event) => setApiKeyInput(event.target.value)}
              autoComplete="new-password"
              placeholder="Pega la clave que solicita el proveedor"
              disabled={busy}
            />
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void submitApiKeyForm()}
              disabled={busy || !apiKeyInput.trim()}
            >
              <KeyRound size={15} />
              Guardar en OpenClaw
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                setApiKeyForm(null);
                setApiKeyInput("");
              }}
              disabled={busy}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Sesión interactiva de asistente / OAuth / código de dispositivo */}
      {wizard && (
        <div className={styles.wizardBox} role="status" aria-live="polite" data-openclaw-wizard-phase={wizard.phase}>
          <div className={styles.cardHeader}>
            <strong>{wizard.label} · {wizard.status}</strong>
            {(wizard.phase === "done" || wizard.phase === "cancelled" || wizard.phase === "expired" || wizard.phase === "error") && (
              <button type="button" className={styles.secondarySmall} onClick={() => setWizard(null)}>
                Cerrar
              </button>
            )}
          </div>

          {wizard.step?.title && <p><strong>{wizard.step.title}</strong></p>}
          {wizard.message && <p>{wizard.message}</p>}
          {wizard.error && (
            <div className={styles.alert} role="alert">
              <CircleAlert size={16} />
              <span>{wizard.error}</span>
            </div>
          )}

          {wizard.openUrl && (
            <div className={styles.wizardAuthRow}>
              <a className={styles.primary} href={wizard.openUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={15} />
                Abrir página oficial de acceso
              </a>
              <button
                type="button"
                className={styles.secondarySmall}
                onClick={() => void copyToClipboard(wizard.openUrl!)}
              >
                <Copy size={13} />
                {copiedValue === wizard.openUrl ? "Enlace copiado" : "Copiar enlace"}
              </button>
            </div>
          )}

          {wizard.step?.deviceCode && (
            <div className={styles.deviceCodeBox}>
              <span>Código de dispositivo de OpenClaw:</span>
              <div className={styles.wizardAuthRow}>
                <code className={styles.deviceCodeValue}>{wizard.step.deviceCode.code}</code>
                <button
                  type="button"
                  className={styles.secondarySmall}
                  onClick={() => void copyToClipboard(wizard.step!.deviceCode!.code)}
                >
                  <Copy size={13} />
                  {copiedValue === wizard.step.deviceCode.code ? "Código copiado" : "Copiar código"}
                </button>
              </div>
              {typeof wizard.step.deviceCode.expiresInMinutes === "number" && (
                <small>Vence en aproximadamente {wizard.step.deviceCode.expiresInMinutes} minutos.</small>
              )}
              {wizard.step.deviceCode.message && <small>{wizard.step.deviceCode.message}</small>}
            </div>
          )}

          {wizard.phase === "done" && (
            <p className={styles.success}>
              <Check size={16} />
              <span>
                Autenticación completada en OpenClaw{wizard.modelRef ? ` (${wizard.modelRef})` : ""}.
                {wizard.gatewayRestartRequired ? " OpenClaw indicó que requiere reinicio del Gateway para activar los cambios." : ""}
              </span>
            </p>
          )}

          {wizard.phase === "step" && wizard.step && (
            <>
              {wizard.step.type === "select" && wizard.step.choices && (
                <div className={styles.actions}>
                  {wizard.step.choices.map((choice) => (
                    <button
                      key={choice.value}
                      type="button"
                      className={styles.secondary}
                      onClick={() => void submitWizardStep(choice.value)}
                      disabled={busy}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}

              {wizard.step.type === "confirm" && (
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={() => void submitWizardStep(true)}
                    disabled={busy}
                  >
                    Sí, continuar
                  </button>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => void submitWizardStep(false)}
                    disabled={busy}
                  >
                    No
                  </button>
                </div>
              )}

              {wizard.step.type === "multiselect" && wizard.step.choices && (
                <div className={styles.methodStack}>
                  {wizard.step.choices.map((choice) => {
                    const checked = wizardMultiAnswer.includes(choice.value);
                    return (
                      <label key={choice.value} className={styles.toggle}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => {
                            setWizardMultiAnswer((current) =>
                              event.target.checked
                                ? [...current, choice.value]
                                : current.filter((item) => item !== choice.value),
                            );
                          }}
                          disabled={busy}
                        />
                        <span>{choice.label}{choice.hint ? ` — ${choice.hint}` : ""}</span>
                      </label>
                    );
                  })}
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={() => void submitWizardStep(wizardMultiAnswer)}
                    disabled={busy}
                  >
                    Enviar selección
                  </button>
                </div>
              )}

              {wizard.step.type === "text" && (
                <div className={styles.methodStack}>
                  <label className={styles.field}>
                    {wizard.openUrl ? "Si el navegador no regresa automáticamente, pega aquí lo que pida OpenClaw" : "Respuesta solicitada por OpenClaw"}
                    <input
                      type={wizard.step.sensitive ? "password" : "text"}
                      value={wizardTextAnswer}
                      onChange={(event) => setWizardTextAnswer(event.target.value)}
                      autoComplete={wizard.step.sensitive ? "new-password" : "off"}
                      placeholder={wizard.step.placeholder ?? ""}
                      disabled={busy}
                    />
                  </label>
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={() => void submitWizardStep(wizardTextAnswer)}
                    disabled={busy || !wizardTextAnswer.trim()}
                  >
                    Continuar en OpenClaw
                  </button>
                </div>
              )}

              {(wizard.step.type === "note" || wizard.step.type === "action") && !wizard.polling && (
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={() => void submitWizardStep(undefined)}
                    disabled={busy}
                  >
                    Continuar
                  </button>
                </div>
              )}
            </>
          )}

          {(wizard.phase === "starting" || wizard.phase === "step") && (
            <div className={styles.actions}>
              {wizard.polling && (
                <span className={styles.muted}>
                  <LoaderCircle size={14} className={styles.spin} /> Esperando confirmación de OpenClaw…
                </span>
              )}
              <button
                type="button"
                className={styles.secondarySmall}
                onClick={() => void refreshWizardStatus()}
                disabled={busy}
              >
                <RefreshCw size={13} />
                Actualizar estado
              </button>
              <button
                type="button"
                className={styles.secondarySmall}
                onClick={() => void cancelWizardSession()}
                disabled={busyAction === "wizard-cancel"}
              >
                Cancelar sesión
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. Catálogo efectivo y selección del agente */}
      <div className={styles.catalogSection}>
        <div className={styles.cardHeader}>
          <h4>3. Catálogo y selección para <code>{confirmedSelection?.agentId ?? "salvacel-customer-replies"}</code></h4>
          <span className={styles.badge}>
            {availableModels.length} {availableModels.length === 1 ? "modelo disponible" : "modelos disponibles"}
          </span>
        </div>

        {(modelsList?.pendingProviders?.length ?? 0) > 0 && (
          <p className={styles.muted} role="status">
            OpenClaw sigue consultando el catálogo de: {modelsList!.pendingProviders.join(", ")}.
          </p>
        )}

        {catalogEmptyReason ? (
          <p className={styles.muted} role="status">{catalogEmptyReason}</p>
        ) : (
          <>
            <label className={styles.field}>
              Modelo principal de OpenClaw
              <select
                value={draftPrimary}
                onChange={(event) => {
                  const nextPrimary = event.target.value;
                  setDraftPrimary(nextPrimary);
                  setDraftFallbacks((current) => current.filter((ref) => ref !== nextPrimary));
                  setSelectionSavedConfirmed(false);
                }}
                disabled={busy}
              >
                <option value="">Selecciona un modelo principal…</option>
                {draftPrimary && !availableModels.some((model) => model.modelRef === draftPrimary) && (
                  <option value={draftPrimary}>{draftPrimary} (actual en Gateway, no disponible en catálogo)</option>
                )}
                {availableModels.map((model) => (
                  <option key={model.modelRef} value={model.modelRef}>
                    {model.name} ({model.modelRef})
                    {model.contextWindow ? ` · ${model.contextWindow.toLocaleString("es-MX")} ctx` : ""}
                  </option>
                ))}
              </select>
            </label>

            <div className={styles.fallbacksBlock}>
              <div className={styles.cardHeader}>
                <strong>Modelos alternativos en orden ({draftFallbacks.length}/5)</strong>
              </div>
              {draftFallbacks.length === 0 ? (
                <p className={styles.muted}>Sin modelos alternativos configurados.</p>
              ) : (
                <ol className={styles.fallbackList}>
                  {draftFallbacks.map((modelRef, index) => {
                    const info = availableModels.find((m) => m.modelRef === modelRef);
                    return (
                      <li key={modelRef}>
                        <div>
                          <strong>{info?.name ?? modelRef}</strong>
                          <small>{modelRef}</small>
                        </div>
                        <div className={styles.actions}>
                          <button
                            type="button"
                            className={styles.secondarySmall}
                            aria-label={`Subir alternativa ${modelRef}`}
                            onClick={() => moveFallback(index, -1)}
                            disabled={busy || index === 0}
                          >
                            <ArrowUp size={13} />
                          </button>
                          <button
                            type="button"
                            className={styles.secondarySmall}
                            aria-label={`Bajar alternativa ${modelRef}`}
                            onClick={() => moveFallback(index, 1)}
                            disabled={busy || index === draftFallbacks.length - 1}
                          >
                            <ArrowDown size={13} />
                          </button>
                          <button
                            type="button"
                            className={styles.secondarySmall}
                            aria-label={`Quitar alternativa ${modelRef}`}
                            onClick={() => removeFallback(modelRef)}
                            disabled={busy}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}

              {draftFallbacks.length < 5 && fallbackCandidates.length > 0 && (
                <div className={styles.inline}>
                  <label className={styles.field}>
                    Agregar modelo alternativo
                    <select
                      value={fallbackToAdd}
                      onChange={(event) => setFallbackToAdd(event.target.value)}
                      disabled={busy || !draftPrimary}
                    >
                      <option value="">Selecciona una alternativa…</option>
                      {fallbackCandidates.map((model) => (
                        <option key={model.modelRef} value={model.modelRef}>
                          {model.name} ({model.modelRef})
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => addFallback(fallbackToAdd)}
                    disabled={busy || !fallbackToAdd}
                  >
                    Agregar
                  </button>
                </div>
              )}
            </div>

            <div className={styles.actions}>
              <button
                type="button"
                className={styles.primary}
                onClick={() => void handleSaveModelSelection()}
                disabled={busy || !draftPrimary || !availableModels.some((m) => m.modelRef === draftPrimary)}
              >
                <Save size={15} />
                {busyAction === "save-selection" ? "Guardando en OpenClaw…" : "Guardar selección en OpenClaw"}
              </button>
              {selectionSavedConfirmed && !hasUnsavedSelectionChanges && (
                <span className={`${styles.badge} ${styles.good}`}>Guardado y confirmado por OpenClaw</span>
              )}
            </div>
          </>
        )}

        {unavailableModels.length > 0 && (
          <details className={styles.details}>
            <summary>Modelos no disponibles reportados por OpenClaw ({unavailableModels.length})</summary>
            <ul>
              {unavailableModels.map((model) => (
                <li key={model.modelRef}>
                  <span><strong>{model.name}</strong> (<code>{model.modelRef}</code>)</span>
                  <small>{model.unavailableReason ?? "No disponible"}</small>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
