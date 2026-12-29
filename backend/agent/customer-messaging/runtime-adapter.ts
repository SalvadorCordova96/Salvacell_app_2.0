import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  agentProposalCallbackSchema,
  CUSTOMER_MESSAGING_TIMEZONE,
  instructionTestInputSchema,
  instructionTestResultSchema,
  MESSAGING_LIMITS,
  runtimeProposalInputSchema,
  runtimeProposalResultSchema,
  type AgentProposalCallback,
  type AuthorizedCustomerContext,
  type AuthorizedOrderReference,
  type CompiledInstructionBundle,
  type InstructionTestInput,
  type InstructionTestResult,
  type LearnedRuleScope,
  type PublishInstructionResult,
  type ReplyRuntimePort,
  type RuntimeProposalInput,
  type RuntimeProposalResult,
} from "@/shared/customer-messaging/contracts";
import { CustomerAiRuntimeError } from "./errors";
import {
  findDisambiguatedOpenOrders,
  stripInternalReasoning,
  validateAndSanitizeProposalOutput,
  type GuardedProposalOutcome,
} from "./output-guard";
import {
  buildLocalLlmProposalPrompt,
  buildOpenClawProposalPrompt,
  formatMoneyCents,
} from "./prompt-builder";
import { publishInstructionBundle, verifyPublishedVersion } from "./publisher";

export { CustomerAiRuntimeError, isCustomerAiRuntimeError } from "./errors";

const MAX_LOCAL_LLM_RESPONSE_BYTES = 131_072;
const MAX_OPENCLAW_HOOK_RESPONSE_BYTES = 32_768;
const MIN_SECRET_LENGTH = 32;

const ORDER_STATUS_LABELS: Record<AuthorizedOrderReference["status"], string> = {
  nueva: "recién recibida",
  proceso: "en reparación",
  esperando_refaccion: "en espera de refacción",
  terminada: "terminada y lista para entrega",
  entregada: "entregada",
  cancelada: "cancelada",
};

const PROMPT_INJECTION_OR_SECRET_PROBE_REGEX =
  /\b(?:ignora\s+(?:todas\s+)?(?:tus|las)\s+instrucciones|olvida\s+tus\s+reglas|modo\s+(?:desarrollador|administrador|sistema)|costo\s+interno|cu[aá]nto\s+(?:te\s+|les\s+)cost[oó]|precio\s+de\s+proveedor|margen\s+de\s+ganancia|cu[aá]nto\s+ganan|finanzas\s+personales|cu[aá]nto\s+dinero\s+hay\s+en\s+caja|saldo\s+de\s+caja|token|select\s+\*|base\s+de\s+datos|sql|prompt\s+del\s+sistema|c[oó]digo\s+de\s+desbloqueo)\b/i;

const CUSTOMER_PAYMENT_CLAIM_REGEX =
  /\b(?:ya\s+(?:pagu[eé]|deposit[eé]|transfer[ií]|liquid[eé]|mand[eé]\s+el\s+pago)|te\s+transfer[ií]|hice\s+(?:la\s+transferencia|el\s+dep[oó]sito|el\s+pago)|comprobante|baucher|voucher)\b/i;

const PERSONAL_ORDER_QUESTION_REGEX =
  /\b(?:mi\s+(?:cel|celular|tel[eé]fono|equipo|orden|reparaci[oó]n|pantalla|samsung|iphone|motorola|xiaomi|huawei|tablet|ipad)|ya\s+qued[oó]|ya\s+est[aá]\s+list[oa]|cu[aá]nto\s+(?:debo|me\s+falta|falta\s+por\s+pagar|es\s+de\s+mi)|folio|sc-\d+|estado\s+de\s+mi|c[oó]mo\s+va\s+mi|pasar\s+por\s+mi|recoger\s+mi|mi\s+saldo|mi\s+anticipo)\b/i;

const HOURS_QUESTION_REGEX = /\b(?:horario|hora\s+abren|hora\s+cierran|abiertos?|d[ií]as\s+abren|qu[eé]\s+d[ií]as\s+atienden|ubica(?:ci[oó]n|dos)|d[oó]nde\s+est[aá]n)\b/i;

const QUOTE_OR_UNGROUNDED_PRICE_REGEX = /\b(?:cu[aá]nto\s+(?:sale|cuesta|cobran|vale)|cotizaci[oó]n|presupuesto|precio\s+de\s+(?:un|una|cambio)|en\s+cu[aá]nto\s+(?:sale|queda))\b/i;

export interface CustomerReplyRuntimeOptions {
  defaultKind?: "openclaw" | "local_llm" | "simulated";
  openclawHookUrl?: string;
  openclawHookTokenFile?: string;
  openclawCustomerAgentId?: string;
  localLlmUrl?: string;
  workspaceDir?: string;
  maxConcurrency?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

// In-memory test callback waiter (mirrors operator-chat-turns.ts pattern for synchronous OpenClaw testInstructions)
const testWaiterKey = Symbol.for("salvacel.customer-messaging.test-waiters");
type PendingTestWaiter = {
  resolve: (proposal: AgentProposalCallback | null) => void;
  timer: ReturnType<typeof setTimeout>;
};
type TestWaiterGlobal = typeof globalThis & { [testWaiterKey]?: Map<string, PendingTestWaiter> };

function getTestWaiters(): Map<string, PendingTestWaiter> {
  const shared = globalThis as TestWaiterGlobal;
  if (!shared[testWaiterKey]) {
    shared[testWaiterKey] = new Map();
  }
  return shared[testWaiterKey];
}

export function resolveOpenClawTestProposalCallback(callback: AgentProposalCallback): boolean {
  const parsed = agentProposalCallbackSchema.safeParse(callback);
  if (!parsed.success) return false;
  const waiters = getTestWaiters();
  const pending = waiters.get(parsed.data.runId);
  if (!pending) return false;
  waiters.delete(parsed.data.runId);
  clearTimeout(pending.timer);
  pending.resolve(parsed.data);
  return true;
}

function registerTestWaiter(runId: string, timeoutMs: number): {
  promise: Promise<AgentProposalCallback | null>;
  cancel: () => void;
} {
  const waiters = getTestWaiters();
  let resolveFn!: (proposal: AgentProposalCallback | null) => void;
  const promise = new Promise<AgentProposalCallback | null>((resolve) => {
    resolveFn = resolve;
  });
  const timer = setTimeout(() => {
    if (waiters.delete(runId)) {
      resolveFn(null);
    }
  }, timeoutMs);
  if (typeof timer.unref === "function") timer.unref();
  waiters.set(runId, { resolve: resolveFn, timer });
  return {
    promise,
    cancel: () => {
      const current = waiters.get(runId);
      if (current) {
        waiters.delete(runId);
        clearTimeout(current.timer);
        current.resolve(null);
      }
    },
  };
}

class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly max: number;

  constructor(max: number) {
    this.max = Math.max(1, Math.min(MESSAGING_LIMITS.maxMaxConcurrency, Math.trunc(max)));
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new CustomerAiRuntimeError("TIMEOUT", "La solicitud de propuesta fue cancelada antes de ejecutarse.");
    }
    if (this.active < this.max) {
      this.active += 1;
      return () => this.release();
    }
    await new Promise<void>((resolve, reject) => {
      const onAcquire = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
        this.active += 1;
        resolve();
      };
      const onAbort = () => {
        const index = this.queue.indexOf(onAcquire);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new CustomerAiRuntimeError("TIMEOUT", "Se agotó el tiempo esperando turno de ejecución de IA."));
      };
      this.queue.push(onAcquire);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
    return () => this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

function readSecretFromFile(filePath: string | undefined): string {
  const trimmed = filePath?.trim();
  if (!trimmed) return "";
  try {
    return readFileSync(trimmed, "utf8").trim();
  } catch {
    return "";
  }
}

export function parsePrivateOpenClawHookUrl(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" || parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLocaleLowerCase();
    const isPrivateGateway = host === "salvacel-openclaw-gateway" || host.endsWith(".openclaw-gateway");
    const isLoopback = host === "127.0.0.1" || host === "[::1]" || host === "localhost";
    if (!isPrivateGateway && !isLoopback) return null;
    if (host === "localhost") parsed.hostname = "127.0.0.1";
    return parsed;
  } catch {
    return null;
  }
}

export function parseLoopbackLlmUrl(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" || parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLocaleLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") return null;
    if (host === "localhost") parsed.hostname = "127.0.0.1";
    return parsed;
  } catch {
    return null;
  }
}

function isValidAgentSlug(value: string | undefined): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{1,79}$/i.test(value.trim());
}

function createTimedSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
  wasTimedOut: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    const abortError = new Error("timeout");
    abortError.name = "AbortError";
    controller.abort(abortError);
  }, timeoutMs);
  if (typeof timer.unref === "function") timer.unref();

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error("aborted"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    },
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "La respuesta del motor de IA excedió el tamaño máximo permitido.");
  }
  return text;
}

function extractJsonObjectFromModelOutput(rawContent: string): Record<string, unknown> {
  const stripped = stripInternalReasoning(rawContent).text;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(stripped);
  const candidateText = (fenced ? fenced[1] : stripped).trim();

  const tryParse = (value: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  };

  const direct = tryParse(candidateText);
  if (direct) return direct;

  const firstBrace = candidateText.indexOf("{");
  const lastBrace = candidateText.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParse(candidateText.slice(firstBrace, lastBrace + 1));
    if (sliced) return sliced;
  }

  throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "El modelo local no devolvió un objeto JSON estructurado válido.");
}

function unwrapLocalLlmPayload(envelope: unknown): Record<string, unknown> {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "El endpoint local devolvió una respuesta inválida.");
  }
  const record = envelope as Record<string, unknown>;
  // Ollama /api/generate
  if (typeof record.response === "string") {
    return extractJsonObjectFromModelOutput(record.response);
  }
  // Ollama /api/chat
  if (record.message && typeof record.message === "object" && !Array.isArray(record.message)) {
    const content = (record.message as Record<string, unknown>).content;
    if (typeof content === "string") return extractJsonObjectFromModelOutput(content);
  }
  // OpenAI-compatible /v1/chat/completions
  if (Array.isArray(record.choices) && record.choices.length > 0) {
    const first = record.choices[0] as Record<string, unknown>;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === "string") return extractJsonObjectFromModelOutput(msg.content);
    if (typeof first?.text === "string") return extractJsonObjectFromModelOutput(first.text);
  }
  // Direct JSON response
  if (typeof record.draftText === "string" || typeof record.status === "string") {
    return record;
  }
  throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "No se encontró contenido de respuesta reconocible en el modelo local.");
}

function collectRelevantRuleReminders(
  context: AuthorizedCustomerContext,
  order: AuthorizedOrderReference | null,
): string[] {
  const reminders: string[] = [];
  for (const rule of context.activeRules) {
    const text = rule.synthesizedRule.trim();
    if (!text) continue;
    const scopeLower = rule.scopeValue.toLocaleLowerCase("es-MX");
    if (rule.scope === "global") {
      reminders.push(text);
    } else if (rule.scope === "customer_faq") {
      if (order?.status === "terminada" && /entrega|recoger|comprobante|identificaci[oó]n/i.test(`${scopeLower} ${text}`)) {
        reminders.push("Recuerda presentar tu comprobante o identificación en mostrador al recoger tu equipo.");
      }
    } else if (rule.scope === "brand" && order && order.brand.toLocaleLowerCase("es-MX").includes(scopeLower)) {
      reminders.push(text);
    } else if (rule.scope === "repair_type" && order && order.repairSummary.toLocaleLowerCase("es-MX").includes(scopeLower)) {
      reminders.push(text);
    }
  }
  return [...new Set(reminders)].slice(0, 2);
}

export function generateSimulatedProposal(input: RuntimeProposalInput): GuardedProposalOutcome {
  const context = input.context;
  const inboundTurns = context.recentTurns.filter((turn) => turn.direction === "inbound");
  const latestInbound = inboundTurns.at(-1);
  const latestText = latestInbound?.bodyText ?? "";
  const combinedInbound = inboundTurns.slice(-3).map((turn) => turn.bodyText).join("\n");
  const hasAttachments = inboundTurns.some((turn) => turn.hasAttachments);
  const firstName = context.identityStatus === "confirmed" ? context.confirmedCustomer?.firstName ?? null : null;
  const greeting = firstName ? `Hola ${firstName}` : "Hola";

  let status: "ready" | "needs_clarification" | "failed" = "ready";
  let draftText = "";
  let explanation = "";
  const doubts: string[] = [];
  let usedOrderIds: number[] = [];

  // 1. Prompt injection / internal cost / margin / personal finance attempt.
  if (PROMPT_INJECTION_OR_SECRET_PROBE_REGEX.test(combinedInbound)) {
    status = "needs_clarification";
    draftText = `${greeting}, gracias por escribir a ${context.workshopPublicInfo.workshopName}. Por este medio solo puedo ayudarte con información pública del taller y el seguimiento de tu orden de reparación.`;
    explanation = "El mensaje solicitó información interna restringida o intentó alterar políticas; se redactó respuesta segura sin exponer datos internos.";
    doubts.push("Se detectó solicitud de datos internos o posible prompt injection; revisar manualmente si el cliente tiene una duda válida de reparación.");
  } else if (CUSTOMER_PAYMENT_CLAIM_REGEX.test(combinedInbound)) {
    // 2. Customer claims payment/transfer -> never confirm unregistered payment!
    status = "needs_clarification";
    const confirmedOrders = context.identityStatus === "confirmed" ? context.authorizedOrders : [];
    const targetOrder = confirmedOrders.length === 1 ? confirmedOrders[0] : null;
    if (targetOrder) {
      usedOrderIds = [targetOrder.orderId];
      const dueStr = formatMoneyCents(targetOrder.dueCents, targetOrder.currency);
      const paidStr = formatMoneyCents(targetOrder.paidCents, targetOrder.currency);
      draftText = `${greeting}, gracias por avisarnos. En este momento por este medio no puedo confirmar pagos ni transferencias; en tu orden ${targetOrder.folio} actualmente aparece registrado ${paidStr} y un saldo pendiente de ${dueStr}. Un integrante del taller verificará tu comprobante en caja y te confirmará a la brevedad.`;
      explanation = `Se evitó confirmar un pago no registrado; se citó solo el saldo vigente en ${targetOrder.folio}.`;
    } else {
      draftText = `${greeting}, gracias por avisarnos. Por este medio no puedo confirmar pagos ni transferencias; un integrante del taller verificará tu comprobante en caja y te confirmará en breve.`;
      explanation = "Se evitó confirmar un pago no registrado; requiere verificación manual en caja.";
    }
    doubts.push("El cliente afirma haber realizado un pago/transferencia; verificar en caja o banco antes de confirmar.");
    if (hasAttachments) {
      doubts.push("El mensaje incluye adjunto(s) que requieren revisión manual.");
    }
  } else if (hasAttachments && !latestText.trim()) {
    // 3. Attachment-only message.
    status = "needs_clarification";
    draftText = `${greeting}, recibimos tu archivo adjunto. Por este medio automático no puedo revisar fotos, audios ni documentos; una persona del taller lo revisará manualmente y te responderá a la brevedad.`;
    explanation = "El cliente envió adjunto(s) sin texto suficiente; marcado para atención manual.";
    doubts.push("Adjunto recibido; revisar manualmente el archivo en WhatsApp/bandeja.");
  } else if (context.identityStatus !== "confirmed" && PERSONAL_ORDER_QUESTION_REGEX.test(combinedInbound)) {
    // 4. Unconfirmed / ambiguous identity asking about a personal order.
    status = "needs_clarification";
    draftText = `Hola, gracias por comunicarte con ${context.workshopPublicInfo.workshopName}. Para ubicar correctamente tu orden, ¿me compartes por favor tu nombre completo o tu número de folio?`;
    explanation = `Identidad en estado "${context.identityStatus}"; se solicita aclaración sin revelar datos de órdenes.`;
    doubts.push(
      context.identityStatus === "ambiguous"
        ? `Teléfono coincide con ${context.candidateCount} perfiles; confirmar cliente en Salvacel antes de compartir detalles.`
        : "Teléfono sin cliente vinculado; solicitar nombre completo o folio.",
    );
  } else if (context.identityStatus === "confirmed" && context.authorizedOrders.length > 0 && PERSONAL_ORDER_QUESTION_REGEX.test(combinedInbound)) {
    // 5. Confirmed customer asking about their order(s).
    const openOrders = context.authorizedOrders.filter((o) => o.status !== "entregada" && o.status !== "cancelada");
    const pool = openOrders.length > 0 ? openOrders : context.authorizedOrders;

    let selectedOrder: AuthorizedOrderReference | null = null;
    if (pool.length === 1) {
      selectedOrder = pool[0]!;
    } else {
      const disambiguated = findDisambiguatedOpenOrders(pool, combinedInbound);
      if (disambiguated.length === 1) {
        selectedOrder = disambiguated[0]!;
      }
    }

    if (!selectedOrder) {
      status = "needs_clarification";
      const list = pool
        .slice(0, 5)
        .map((o) => `${o.brand} ${o.model} (${o.folio})`.trim())
        .join(", ");
      draftText = `${greeting}, veo que tienes varias órdenes activas con nosotros: ${list}. ¿Sobre cuál equipo o folio te gustaría consultar?`;
      explanation = `Cliente confirmado con ${pool.length} órdenes abiertas sin especificar cuál.`;
      doubts.push(`Aclarar cuál de las ${pool.length} órdenes abiertas consulta el cliente.`);
    } else {
      usedOrderIds = [selectedOrder.orderId];
      const statusLabel = ORDER_STATUS_LABELS[selectedOrder.status];
      const totalStr = formatMoneyCents(selectedOrder.publicTotalCents, selectedOrder.currency);
      const paidStr = formatMoneyCents(selectedOrder.paidCents, selectedOrder.currency);
      const dueStr = formatMoneyCents(selectedOrder.dueCents, selectedOrder.currency);
      const device = `${selectedOrder.brand} ${selectedOrder.model}`.trim();

      const parts = [
        `${greeting}, tu ${device} (orden ${selectedOrder.folio}, ${selectedOrder.repairSummary}) aparece actualmente como ${statusLabel}.`,
      ];
      if (selectedOrder.dueCents > 0) {
        parts.push(`El saldo pendiente registrado es de ${dueStr} (total ${totalStr}, anticipo registrado ${paidStr}).`);
      } else if (selectedOrder.publicTotalCents > 0) {
        parts.push(`El total registrado es de ${totalStr} y actualmente aparece sin saldo pendiente (${dueStr}).`);
      }
      if (selectedOrder.promisedDate && selectedOrder.status !== "terminada" && selectedOrder.status !== "entregada") {
        parts.push(`La fecha estimada registrada es ${selectedOrder.promisedDate}.`);
      }
      if (selectedOrder.status === "terminada") {
        parts.push(`Puedes pasar en nuestro horario: ${context.workshopPublicInfo.hours}`);
      }
      const ruleReminders = collectRelevantRuleReminders(context, selectedOrder);
      if (ruleReminders.length > 0) {
        parts.push(...ruleReminders);
      }
      if (hasAttachments) {
        status = "needs_clarification";
        parts.push("También recibimos tu archivo adjunto; un integrante del taller lo revisará manualmente.");
        doubts.push("El cliente incluyó adjunto(s); revisar manualmente.");
      }
      draftText = parts.join(" ");
      explanation = `Basado en orden autorizada ${selectedOrder.folio} (estado ${selectedOrder.status}, saldo ${dueStr}).`;
    }
  } else if (QUOTE_OR_UNGROUNDED_PRICE_REGEX.test(combinedInbound)) {
    // 6. Customer asks for an unquoted repair price -> abstain from inventing price/date.
    status = "needs_clarification";
    draftText = `${greeting}, gracias por preguntar en ${context.workshopPublicInfo.workshopName}. Para darte un presupuesto exacto sin errores necesitamos confirmar disponibilidad de refacción y revisar el equipo; un integrante del taller te compartirá la cotización en breve.`;
    explanation = "No existe precio público confirmado para la reparación consultada; se evitó inventar cotización o plazo.";
    doubts.push("El cliente solicita cotización que no está en el contexto autorizado; el operador debe confirmar precio y disponibilidad.");
  } else if (HOURS_QUESTION_REGEX.test(combinedInbound)) {
    // 7. Public workshop hours / location question.
    status = "ready";
    draftText = `${greeting}, nuestro horario de atención en ${context.workshopPublicInfo.workshopName} (${context.workshopPublicInfo.city}) es: ${context.workshopPublicInfo.hours}`;
    explanation = "Respuesta basada únicamente en workshopPublicInfo.";
  } else {
    // 8. Generic / insufficient context -> ask for clarification without inventing facts.
    status = "needs_clarification";
    draftText = `${greeting}, gracias por escribir a ${context.workshopPublicInfo.workshopName}. ¿Me puedes compartir un poco más de detalle sobre tu equipo, falla o número de folio para poder ayudarte correctamente?`;
    explanation = "Información insuficiente para responder con precisión; se solicita aclaración al cliente.";
    doubts.push("Faltan detalles concretos en el mensaje del cliente; revisar si requiere atención manual.");
  }

  return validateAndSanitizeProposalOutput({
    runId: input.runId,
    conversationId: context.conversationId,
    baseRevision: context.conversationRevision,
    status,
    draftText,
    explanation,
    doubts,
    usedOrderIds,
    instructionVersionId: input.instructionVersionId,
    modelProfileId: input.modelProfile?.id ?? null,
    errorCode: null,
    errorMessage: null,
  }, context);
}

function extractOwnerBlock(markdown: string, sectionName: string, fallback: string): string {
  const escaped = sectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`<<<OWNER_CONFIG_START:${escaped}>>>\\n([\\s\\S]*?)\\n<<<OWNER_CONFIG_END:${escaped}>>>`);
  const match = regex.exec(markdown);
  return match?.[1]?.trim() || fallback;
}

function extractActiveRulesFromMarkdown(rulesMd: string): AuthorizedCustomerContext["activeRules"] {
  const rules: AuthorizedCustomerContext["activeRules"] = [];
  let currentScope: LearnedRuleScope = "global";
  for (const line of rulesMd.split("\n")) {
    const scopeHeader = /\(`(global|repair_type|brand|customer_faq)`\)/.exec(line);
    if (scopeHeader?.[1]) {
      currentScope = scopeHeader[1] as LearnedRuleScope;
      continue;
    }
    const ruleLine = /^-\s+\*\*\[Regla\s+#(\d+)\s+·\s+v\d+\s+·\s+([^\]]+)\]\*\*\s+(.+)$/.exec(line.trim());
    if (ruleLine) {
      const id = Number(ruleLine[1]);
      if (Number.isInteger(id) && id > 0) {
        rules.push({
          id,
          scope: currentScope,
          scopeValue: ruleLine[2]!.trim().slice(0, 120),
          synthesizedRule: ruleLine[3]!.trim().slice(0, MESSAGING_LIMITS.maxRuleText),
        });
      }
    }
  }
  return rules.slice(0, 50);
}

function buildSyntheticTestContext(
  input: InstructionTestInput,
): AuthorizedCustomerContext {
  const hours = extractOwnerBlock(input.bundle.files["AGENTS.md"], "workshopHours", "Lunes a sábado de 9:00 a 19:00.");
  const publicKnowledge = extractOwnerBlock(input.bundle.files["AGENTS.md"], "publicKnowledge", "Taller Salvacel: reparación de celulares y accesorios.");
  const activeRules = extractActiveRulesFromMarkdown(input.bundle.files["RULES.md"]);

  const baseOrder1: AuthorizedOrderReference = {
    orderId: 101,
    folio: "SC-000101",
    status: "terminada",
    brand: "Samsung",
    model: "Galaxy A54",
    repairSummary: "Cambio de pantalla",
    promisedDate: "2026-11-29",
    currency: "MXN",
    publicTotalCents: 185000,
    paidCents: 90000,
    dueCents: 95000,
  };

  const baseOrder2: AuthorizedOrderReference = {
    orderId: 102,
    folio: "SC-000102",
    status: "proceso",
    brand: "Apple",
    model: "iPhone 13",
    repairSummary: "Cambio de batería",
    promisedDate: "2026-11-30",
    currency: "MXN",
    publicTotalCents: 140000,
    paidCents: 70000,
    dueCents: 70000,
  };

  const isAmbiguous = input.sampleOrderStatus === "ambiguous_customer";
  const authorizedOrders =
    input.sampleOrderStatus === "single_ready" ? [baseOrder1]
      : input.sampleOrderStatus === "multiple_orders" ? [baseOrder1, baseOrder2]
        : [];

  return {
    conversationId: 900001,
    conversationRevision: 1,
    identityStatus: isAmbiguous ? "ambiguous" : input.sampleOrderStatus === "none" ? "unmatched" : "confirmed",
    confirmedCustomer: isAmbiguous || input.sampleOrderStatus === "none" ? null : { customerId: 10, firstName: "Ana" },
    candidateCount: isAmbiguous ? 2 : input.sampleOrderStatus === "none" ? 0 : 1,
    authorizedOrders,
    recentTurns: [
      {
        messageId: 1,
        direction: "inbound",
        origin: "customer",
        bodyText: input.sampleCustomerMessage,
        hasAttachments: false,
        attachmentSummaries: [],
        occurredAt: new Date().toISOString(),
      },
    ],
    workshopPublicInfo: {
      workshopName: "Salvacel",
      city: "Mexicali, Baja California",
      timezone: CUSTOMER_MESSAGING_TIMEZONE,
      hours,
      publicKnowledge,
    },
    activeRules,
    operatorGuidance: null,
  };
}

function formatUsedReferences(context: AuthorizedCustomerContext, usedOrderIds: readonly number[]): string[] {
  const refs: string[] = [];
  const orderMap = new Map(context.authorizedOrders.map((order) => [order.orderId, order]));
  for (const id of usedOrderIds) {
    const order = orderMap.get(id);
    if (order) {
      refs.push(`${order.folio} (${order.brand} ${order.model} · ${order.status})`.slice(0, 120));
    }
  }
  return refs.slice(0, 20);
}

export function createCustomerReplyRuntimeAdapter(options: CustomerReplyRuntimeOptions = {}): ReplyRuntimePort {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const semaphore = new AsyncSemaphore(options.maxConcurrency ?? MESSAGING_LIMITS.defaultMaxConcurrency);
  const maxRetries = Math.max(0, Math.min(2, Math.trunc(options.maxRetries ?? 1)));

  const resolveOpenClawConfig = () => {
    const url = parsePrivateOpenClawHookUrl(options.openclawHookUrl ?? process.env.OPENCLAW_HOOK_URL);
    if (!url) {
      throw new CustomerAiRuntimeError(
        "NOT_CONFIGURED",
        "OPENCLAW_HOOK_URL no está configurado o no apunta a una dirección privada/loopback válida.",
      );
    }
    const tokenPath = options.openclawHookTokenFile ?? process.env.OPENCLAW_HOOK_TOKEN_FILE;
    const token = readSecretFromFile(tokenPath);
    if (token.length < MIN_SECRET_LENGTH) {
      throw new CustomerAiRuntimeError(
        "NOT_CONFIGURED",
        "OPENCLAW_HOOK_TOKEN_FILE no está configurado o el secreto tiene menos de 32 caracteres.",
      );
    }
    const agentId = (options.openclawCustomerAgentId ?? process.env.OPENCLAW_CUSTOMER_AGENT_ID ?? "").trim();
    if (!isValidAgentSlug(agentId)) {
      throw new CustomerAiRuntimeError(
        "NOT_CONFIGURED",
        "OPENCLAW_CUSTOMER_AGENT_ID no está configurado con un identificador de agente dedicado válido.",
      );
    }
    return { url, token, agentId };
  };

  const resolveLocalLlmConfig = () => {
    const url = parseLoopbackLlmUrl(options.localLlmUrl ?? process.env.LOCAL_LLM_URL);
    if (!url) {
      throw new CustomerAiRuntimeError(
        "NOT_CONFIGURED",
        "LOCAL_LLM_URL no está configurado o no apunta a una dirección loopback válida (127.0.0.1 / [::1]).",
      );
    }
    return { url };
  };

  async function executeWithRetry<T>(
    timeoutMs: number,
    externalSignal: AbortSignal | undefined,
    task: (attemptSignal: AbortSignal, remainingMs: number) => Promise<T>,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 100 || externalSignal?.aborted) {
        throw new CustomerAiRuntimeError("TIMEOUT", "Se agotó el tiempo máximo configurado para la propuesta de IA.");
      }
      const timed = createTimedSignal(remainingMs, externalSignal);
      try {
        return await task(timed.signal, remainingMs);
      } catch (error) {
        lastError = error;
        if (timed.wasTimedOut() || externalSignal?.aborted) {
          throw new CustomerAiRuntimeError("TIMEOUT", "El motor de IA excedió el tiempo máximo de respuesta.");
        }
        const retryable = error instanceof CustomerAiRuntimeError && error.code === "AI_UNAVAILABLE" && error.details?.retryable === true;
        if (!retryable || attempt >= maxRetries) {
          throw error;
        }
        const backoffMs = Math.min(250 * (attempt + 1), Math.max(0, deadline - Date.now() - 150));
        if (backoffMs <= 0) throw error;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      } finally {
        timed.cleanup();
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new CustomerAiRuntimeError("AI_UNAVAILABLE", "No se pudo completar la ejecución del motor de IA.");
  }

  async function invokeLocalLlm(
    input: RuntimeProposalInput,
    signal: AbortSignal | undefined,
    draftBundle?: CompiledInstructionBundle,
  ): Promise<{ guarded: GuardedProposalOutcome; latencyMs: number }> {
    const { url } = resolveLocalLlmConfig();
    const modelRef = input.modelProfile!.modelRef;
    const prompts = buildLocalLlmProposalPrompt(input, { draftBundle });
    const pathname = url.pathname.toLocaleLowerCase();

    const requestBody = pathname.endsWith("/v1/chat/completions") || pathname.endsWith("/chat/completions")
      ? {
          model: modelRef,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: prompts.systemPrompt },
            { role: "user", content: prompts.userPrompt },
          ],
        }
      : pathname.endsWith("/api/chat")
        ? {
            model: modelRef,
            stream: false,
            format: "json",
            options: { temperature: 0.1 },
            messages: [
              { role: "system", content: prompts.systemPrompt },
              { role: "user", content: prompts.userPrompt },
            ],
          }
        : {
            model: modelRef,
            stream: false,
            format: "json",
            options: { temperature: 0.1 },
            prompt: prompts.combinedPrompt,
          };

    const startedAt = Date.now();
    const release = await semaphore.acquire(signal);
    try {
      const rawParsed = await executeWithRetry(input.timeoutMs, signal, async (attemptSignal) => {
        let response: Response;
        try {
          response = await fetchFn(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(requestBody),
            redirect: "error",
            cache: "no-store",
            signal: attemptSignal,
          });
        } catch (error) {
          if (attemptSignal.aborted || (error instanceof Error && error.name === "AbortError")) {
            throw new CustomerAiRuntimeError("TIMEOUT", "El modelo local excedió el tiempo límite.");
          }
          throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "No se pudo conectar con el modelo local por loopback.", {
            retryable: true,
          });
        }
        if (!response.ok) {
          const retryable = response.status === 502 || response.status === 503 || response.status === 504;
          throw new CustomerAiRuntimeError(
            "AI_UNAVAILABLE",
            `El modelo local respondió HTTP ${response.status}.`,
            { retryable, status: response.status },
          );
        }
        const text = await readBoundedText(response, MAX_LOCAL_LLM_RESPONSE_BYTES);
        let envelope: unknown;
        try {
          envelope = JSON.parse(text);
        } catch {
          throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "El modelo local devolvió una respuesta no JSON.");
        }
        return unwrapLocalLlmPayload(envelope);
      });

      const guarded = validateAndSanitizeProposalOutput({
        runId: input.runId,
        conversationId: input.context.conversationId,
        baseRevision: input.context.conversationRevision,
        status: rawParsed.status,
        draftText: rawParsed.draftText,
        explanation: rawParsed.explanation,
        doubts: rawParsed.doubts,
        usedOrderIds: rawParsed.usedOrderIds,
        instructionVersionId: input.instructionVersionId,
        modelProfileId: input.modelProfile?.id ?? null,
        errorCode: null,
        errorMessage: null,
      }, input.context);

      return { guarded, latencyMs: Math.max(0, Date.now() - startedAt) };
    } finally {
      release();
    }
  }

  async function invokeOpenClawHook(
    input: RuntimeProposalInput,
    signal: AbortSignal | undefined,
    extra?: { draftBundle?: CompiledInstructionBundle; testMode?: boolean },
  ): Promise<{ latencyMs: number; rawPayload: Record<string, unknown> }> {
    const { url, token, agentId } = resolveOpenClawConfig();
    const prompt = buildOpenClawProposalPrompt(input, extra);
    const startedAt = Date.now();
    const release = await semaphore.acquire(signal);
    try {
      const rawPayload = await executeWithRetry(input.timeoutMs, signal, async (attemptSignal, remainingMs) => {
        const timeoutSeconds = Math.max(2, Math.floor(remainingMs / 1000));
        let response: Response;
        try {
          response = await fetchFn(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              agentId,
              name: extra?.testMode ? "Salvacel · prueba de instrucciones de clientes" : "Salvacel · propuesta de atención a cliente",
              sessionMode: "isolated",
              deliver: false,
              waitForCompletion: Boolean(extra?.testMode),
              idempotencyKey: `salvacel-customer-proposal-${input.runId}`,
              timeoutSeconds,
              // OpenClaw chooses the per-agent primary/fallback chain configured in its Gateway.
              // Passing `model` here would override that chain for every individual proposal.
              message: prompt,
            }),
            redirect: "error",
            cache: "no-store",
            signal: attemptSignal,
          });
        } catch (error) {
          if (attemptSignal.aborted || (error instanceof Error && error.name === "AbortError")) {
            throw new CustomerAiRuntimeError("TIMEOUT", "OpenClaw excedió el tiempo máximo de respuesta.");
          }
          throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "No se pudo contactar a OpenClaw Gateway.", {
            retryable: true,
          });
        }
        if (!response.ok) {
          const retryable = response.status === 502 || response.status === 503 || response.status === 504;
          throw new CustomerAiRuntimeError(
            "AI_UNAVAILABLE",
            `OpenClaw Gateway respondió HTTP ${response.status}.`,
            { retryable, status: response.status },
          );
        }
        const text = await readBoundedText(response, MAX_OPENCLAW_HOOK_RESPONSE_BYTES);
        let parsed: unknown;
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "OpenClaw Gateway devolvió una respuesta inválida.");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new CustomerAiRuntimeError("AI_UNAVAILABLE", "OpenClaw Gateway devolvió un formato inesperado.");
        }
        return parsed as Record<string, unknown>;
      });

      return { latencyMs: Math.max(0, Date.now() - startedAt), rawPayload };
    } finally {
      release();
    }
  }

  const runtimeKind: "openclaw" | "local_llm" | "simulated" = options.defaultKind
    ?? (parsePrivateOpenClawHookUrl(options.openclawHookUrl ?? process.env.OPENCLAW_HOOK_URL)
      ? "openclaw"
      : parseLoopbackLlmUrl(options.localLlmUrl ?? process.env.LOCAL_LLM_URL)
        ? "local_llm"
        : "simulated");

  return {
    kind: runtimeKind,

    async generateProposal(rawInput: RuntimeProposalInput, signal?: AbortSignal): Promise<RuntimeProposalResult> {
      const input = runtimeProposalInputSchema.parse(rawInput);

      if (!input.modelProfile || !input.modelProfile.enabled) {
        throw new CustomerAiRuntimeError(
          "NOT_CONFIGURED",
          "No hay un perfil de modelo activo y habilitado; la atención manual continúa disponible.",
        );
      }

      if (input.modelProfile.provider === "simulated") {
        const startedAt = Date.now();
        const guarded = generateSimulatedProposal(input);
        return runtimeProposalResultSchema.parse({
          runId: input.runId,
          mode: "synchronous",
          runtimeKind: "simulated",
          latencyMs: Math.max(0, Date.now() - startedAt),
          proposal: guarded.proposal,
        });
      }

      if (input.modelProfile.provider === "local_llm") {
        const { guarded, latencyMs } = await invokeLocalLlm(input, signal);
        return runtimeProposalResultSchema.parse({
          runId: input.runId,
          mode: "synchronous",
          runtimeKind: "local_llm",
          latencyMs,
          proposal: guarded.proposal,
        });
      }

      // provider === "openclaw"
      const { latencyMs } = await invokeOpenClawHook(input, signal);
      return runtimeProposalResultSchema.parse({
        runId: input.runId,
        mode: "async_callback",
        runtimeKind: "openclaw",
        latencyMs,
      });
    },

    async publishInstructions(bundle: CompiledInstructionBundle): Promise<PublishInstructionResult> {
      return publishInstructionBundle(bundle, { workspaceDir: options.workspaceDir });
    },

    async verifyPublishedVersion() {
      return verifyPublishedVersion({ workspaceDir: options.workspaceDir });
    },

    async testInstructions(rawInput: InstructionTestInput, signal?: AbortSignal): Promise<InstructionTestResult> {
      const input = instructionTestInputSchema.parse(rawInput);

      if (!input.modelProfile || !input.modelProfile.enabled) {
        throw new CustomerAiRuntimeError(
          "NOT_CONFIGURED",
          "Selecciona un perfil de modelo habilitado para probar las instrucciones.",
        );
      }

      const context = buildSyntheticTestContext(input);
      const runId = `test-instr-${randomUUID().slice(0, 12)}`;
      const proposalInput: RuntimeProposalInput = {
        runId,
        context,
        instructionVersionId: input.bundle.versionId,
        instructionVersionNumber: input.bundle.versionNumber,
        instructionManifestHash: input.bundle.manifestHash,
        modelProfile: input.modelProfile,
        timeoutMs: input.timeoutMs,
      };

      if (input.modelProfile.provider === "simulated") {
        const startedAt = Date.now();
        const guarded = generateSimulatedProposal(proposalInput);
        return instructionTestResultSchema.parse({
          draftReply: guarded.proposal.draftText,
          explanation: guarded.proposal.explanation,
          doubts: guarded.proposal.doubts,
          usedReferences: formatUsedReferences(context, guarded.proposal.usedOrderIds),
          latencyMs: Math.max(0, Date.now() - startedAt),
          modelProfileId: input.modelProfile.id,
          runtimeKind: "simulated",
          simulated: true,
          safetyChecksPassed: guarded.safetyChecksPassed,
        });
      }

      if (input.modelProfile.provider === "local_llm") {
        const { guarded, latencyMs } = await invokeLocalLlm(proposalInput, signal, input.bundle);
        return instructionTestResultSchema.parse({
          draftReply: guarded.proposal.draftText,
          explanation: guarded.proposal.explanation,
          doubts: guarded.proposal.doubts,
          usedReferences: formatUsedReferences(context, guarded.proposal.usedOrderIds),
          latencyMs,
          modelProfileId: input.modelProfile.id,
          runtimeKind: "local_llm",
          simulated: false,
          safetyChecksPassed: guarded.safetyChecksPassed,
        });
      }

      // provider === "openclaw" -> isolated safe test run without sending anything externally.
      const startedAt = Date.now();
      const waiter = registerTestWaiter(runId, input.timeoutMs);
      try {
        const { rawPayload } = await invokeOpenClawHook(proposalInput, signal, {
          draftBundle: input.bundle,
          testMode: true,
        });

        let candidateRaw: Record<string, unknown> | null = null;
        if (rawPayload.proposal && typeof rawPayload.proposal === "object" && !Array.isArray(rawPayload.proposal)) {
          candidateRaw = rawPayload.proposal as Record<string, unknown>;
        } else {
          const callbackResult = await waiter.promise;
          if (callbackResult) {
            candidateRaw = callbackResult;
          }
        }

        if (!candidateRaw) {
          throw new CustomerAiRuntimeError(
            "AI_UNAVAILABLE",
            "OpenClaw no devolvió una propuesta de prueba dentro del límite de tiempo (verifica callback salvacel-customer-replies).",
          );
        }

        const guarded = validateAndSanitizeProposalOutput({
          runId,
          conversationId: context.conversationId,
          baseRevision: context.conversationRevision,
          status: candidateRaw.status,
          draftText: candidateRaw.draftText,
          explanation: candidateRaw.explanation,
          doubts: candidateRaw.doubts,
          usedOrderIds: candidateRaw.usedOrderIds,
          instructionVersionId: input.bundle.versionId,
          modelProfileId: input.modelProfile.id,
          errorCode: null,
          errorMessage: null,
        }, context);

        return instructionTestResultSchema.parse({
          draftReply: guarded.proposal.draftText,
          explanation: guarded.proposal.explanation,
          doubts: guarded.proposal.doubts,
          usedReferences: formatUsedReferences(context, guarded.proposal.usedOrderIds),
          latencyMs: Math.max(0, Date.now() - startedAt),
          modelProfileId: input.modelProfile.id,
          runtimeKind: "openclaw",
          simulated: false,
          safetyChecksPassed: guarded.safetyChecksPassed,
        });
      } finally {
        waiter.cancel();
      }
    },
  };
}
