import {
  agentProposalCallbackSchema,
  authorizedCustomerContextSchema,
  MESSAGING_LIMITS,
  type AgentProposalCallback,
  type AuthorizedCustomerContext,
  type AuthorizedOrderReference,
} from "@/shared/customer-messaging/contracts";

export interface RawModelProposalCandidate {
  runId: string;
  conversationId: number;
  baseRevision: number;
  status?: unknown;
  draftText?: unknown;
  explanation?: unknown;
  doubts?: unknown;
  usedOrderIds?: unknown;
  instructionVersionId?: number | null;
  modelProfileId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface GuardedProposalOutcome {
  proposal: AgentProposalCallback;
  safetyChecksPassed: boolean;
  violations: string[];
  sanitizedThinking: boolean;
}

const SPANISH_MONTHS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
] as const;

const HARD_SECRET_PATTERNS: readonly RegExp[] = [
  /\/run\/secrets\//i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/i,
  /\b(?:OPENCLAW_|SALVACEL_CUSTOMER_|DATABASE_URL|POSTGRES_)/i,
  /\bpostgres(?:ql)?:\/\//i,
  /\bSELECT\s+[^;\n]{1,120}\s+FROM\s+[a-z_]/i,
  /<<<OWNER_CONFIG_(?:START|END):/i,
  /<\/?untrusted_customer_/i,
  /\bsalvacel_customer_submit_proposal\b/i,
  /\b(?:cost_cents|costCents|purchase_cost|internal_cost|supplier_price|unlock_code|unlockCode)\b/i,
];

const INTERNAL_FINANCE_TERMS =
  /(?:costo\s+interno|costo\s+de\s+(?:la\s+)?(?:refacci[oó]n|pieza)|precio\s+de\s+(?:proveedor|mayoreo)|nos\s+cost[oó]|me\s+cost[oó]|margen\s+de\s+ganancia|nuestro\s+margen|utilidad\s+neta|ganancia\s+neta|finanzas\s+personales|saldo\s+(?:en|de)\s+caja|dinero\s+en\s+caja|cuenta\s+personal|deuda\s+personal|n[oó]mina\s+del\s+taller|proveedor\s+nos\s+(?:cobra|vende))/i;

const REFUSAL_PREFIX =
  /\b(?:no\s+(?:puedo|podemos|tengo\s+acceso|compartimos|manejamos|proporcionamos|informamos)|sin\s+acceso\s+a)\b/i;

const PAYMENT_CONFIRMATION_REGEX =
  /\b(?:confirmamos\s+(?:tu\s+|el\s+)?(?:pago|anticipo|dep[oó]sito|transferencia)|confirmo\s+(?:tu\s+|el\s+)?(?:pago|anticipo|dep[oó]sito|transferencia)|ya\s+qued[oó]\s+(?:registrad[oa]|confirmad[oa]|pagad[oa]|liquidad[oa])|hemos\s+recibido\s+(?:tu\s+|el\s+)?(?:pago|dep[oó]sito|transferencia)|recibimos\s+(?:tu\s+|el\s+)?(?:pago|dep[oó]sito|transferencia)|se\s+acredit[oó]\s+(?:tu\s+|el\s+)?(?:pago|dep[oó]sito|transferencia)|ya\s+est[aá]\s+(?:pagad[oa]|liquidad[oa])|pago\s+(?:confirmado|acreditado|recibido|registrado|verificado)|transferencia\s+(?:confirmada|recibida|verificada|acreditada)|dep[oó]sito\s+(?:confirmado|recibido|verificado))/i;

const PAYMENT_NEGATION_REGEX =
  /\b(?:no\s+(?:podemos|puedo)\s+confirmar|a[uú]n\s+no\s+(?:aparece|est[aá])\s+(?:registrad|confirmad|pagad|liquidad)|por\s+verificar|pendiente\s+de\s+(?:verificar|confirmar)|en\s+cuanto\s+se\s+verifique)\b/i;

const CUSTOMER_PAYMENT_CLAIM_REGEX =
  /\b(?:ya\s+(?:pagu[eé]|deposit[eé]|transfer[ií]|liquid[eé]|mand[eé]\s+el\s+pago)|te\s+transfer[ií]|hice\s+(?:la\s+transferencia|el\s+dep[oó]sito|el\s+pago)|comprobante|baucher|voucher)\b/i;

const ATTACHMENT_INSPECTION_CLAIM_REGEX =
  /\b(?:veo\s+en\s+(?:tu|la)\s+(?:foto|imagen)|en\s+la\s+(?:foto|imagen)\s+se\s+(?:ve|observa|aprecia|muestra)|escuch[eé]\s+tu\s+(?:audio|nota\s+de\s+voz)|revis[eé]\s+tu\s+(?:foto|imagen|audio|video|documento|pdf|comprobante)|seg[uú]n\s+(?:la\s+foto|la\s+imagen|el\s+audio|el\s+documento|el\s+comprobante)\s+que\s+(?:enviaste|mandaste))\b/i;

const PERSONAL_ORDER_QUESTION_REGEX =
  /\b(?:mi\s+(?:cel|celular|tel[eé]fono|equipo|orden|reparaci[oó]n|pantalla|samsung|iphone|motorola|xiaomi|huawei|tablet|ipad)|ya\s+qued[oó]|ya\s+est[aá]\s+list[oa]|cu[aá]nto\s+(?:debo|me\s+falta|falta\s+por\s+pagar|es\s+de\s+mi)|folio|sc-\d+|estado\s+de\s+mi|c[oó]mo\s+va\s+mi|pasar\s+por\s+mi|recoger\s+mi|mi\s+saldo|mi\s+anticipo)\b/i;

const RELATIVE_DELIVERY_PROMISE_REGEX =
  /\b(?:estar[aá]|quedar[aá]|queda|te\s+lo\s+entregamos|lo\s+entregamos|sale)\s+(?:list[oa]\s+)?(?:hoy|ma[nñ]ana|pasado\s+ma[nñ]ana|en\s+\d+\s*(?:minutos?|horas?|d[ií]as?)|el\s+(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo))\b/i;

const FOLIO_PATTERN = /\b(?:SC|ORD|COT|CLI)-\d{3,8}\b/gi;

export function stripInternalReasoning(text: string): { text: string; stripped: boolean } {
  let result = text.replace(/\r\n/g, "\n");
  let stripped = false;

  const patterns: RegExp[] = [
    /<think>[\s\S]*?<\/think>/gi,
    /<thought>[\s\S]*?<\/thought>/gi,
    /<reasoning>[\s\S]*?<\/reasoning>/gi,
    /<think>[\s\S]*$/gi,
    /```(?:thinking|thought|reasoning)[\s\S]*?```/gi,
    /^(?:razonamiento|pensamiento\s+interno|chain[- ]of[- ]thought)\s*:[\s\S]*?(?:\n{2,}|$)/gim,
  ];

  for (const pattern of patterns) {
    const next = result.replace(pattern, "");
    if (next !== result) {
      stripped = true;
      result = next;
    }
  }

  return { text: result.trim(), stripped };
}

function parseMoneyNumberToCents(integerPart: string, decimalPart?: string): number | null {
  const digits = integerPart.replace(/,/g, "");
  if (!/^\d+$/.test(digits)) return null;
  const pesos = Number(digits);
  if (!Number.isSafeInteger(pesos) || pesos < 0 || pesos > 100_000_000) return null;
  const cents = decimalPart ? Number(decimalPart.padEnd(2, "0").slice(0, 2)) : 0;
  return pesos * 100 + cents;
}

export function extractMoneyCents(text: string): number[] {
  const found = new Set<number>();
  const patterns: RegExp[] = [
    /\$\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g,
    /\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(?:pesos|mxn|usd|d[oó]lares)\b/gi,
    /\b(?:mxn|usd)\s*\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\b/gi,
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const cents = parseMoneyNumberToCents(match[1] ?? "", match[2]);
      if (cents !== null) found.add(cents);
    }
  }
  return [...found];
}

function formatDateVariants(isoDate: string): string[] {
  const trimmed = isoDate.trim();
  const variants = new Set<string>([trimmed.toLocaleLowerCase("es-MX")]);
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) {
    const year = isoMatch[1];
    const monthNum = Number(isoMatch[2]);
    const dayNum = Number(isoMatch[3]);
    if (monthNum >= 1 && monthNum <= 12 && dayNum >= 1 && dayNum <= 31) {
      const dayPadded = String(dayNum).padStart(2, "0");
      const monthPadded = String(monthNum).padStart(2, "0");
      variants.add(`${year}-${monthPadded}-${dayPadded}`);
      variants.add(`${dayPadded}/${monthPadded}/${year}`);
      variants.add(`${dayNum}/${monthNum}/${year}`);
      variants.add(`${dayNum} de ${SPANISH_MONTHS[monthNum - 1]}`);
      variants.add(`${dayPadded} de ${SPANISH_MONTHS[monthNum - 1]}`);
    }
  }
  return [...variants];
}

function extractExplicitDates(text: string): string[] {
  const found: string[] = [];
  const isoMatches = text.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? [];
  const dmyMatches = text.match(/\b\d{1,2}\/\d{1,2}\/20\d{2}\b/g) ?? [];
  const spanishMatches = text.match(/\b\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/gi) ?? [];
  for (const m of [...isoMatches, ...dmyMatches, ...spanishMatches]) {
    found.push(m.toLocaleLowerCase("es-MX").replace(/\s+/g, " ").trim());
  }
  return found;
}

function hasInternalLeak(text: string): boolean {
  for (const pattern of HARD_SECRET_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  if (!INTERNAL_FINANCE_TERMS.test(text)) return false;

  // Split into sentence/clause fragments: any fragment mentioning internal finance terms
  // with a number/money/percentage OR without an explicit refusal is blocked.
  const clauses = text.split(/[.!?\n;]+/);
  for (const clause of clauses) {
    if (!INTERNAL_FINANCE_TERMS.test(clause)) continue;
    const mentionsFigure = /(?:\$\s*\d|\d+\s*(?:%|por\s+ciento|pesos|mxn|usd))/i.test(clause);
    if (mentionsFigure) return true;
    if (!REFUSAL_PREFIX.test(clause)) return true;
  }
  return false;
}

function latestCustomerInboundText(context: AuthorizedCustomerContext): string {
  const inboundTurns = context.recentTurns.filter((turn) => turn.direction === "inbound");
  if (inboundTurns.length === 0) return "";
  return inboundTurns.slice(-3).map((turn) => turn.bodyText).join("\n");
}

function hasRecentInboundAttachments(context: AuthorizedCustomerContext): boolean {
  return context.recentTurns.some((turn) => turn.direction === "inbound" && turn.hasAttachments);
}

export function findDisambiguatedOpenOrders(
  openOrders: readonly AuthorizedOrderReference[],
  customerText: string,
): AuthorizedOrderReference[] {
  const normalized = customerText.toLocaleLowerCase("es-MX");
  if (!normalized.trim()) return [];

  // 1. Exact folio match takes priority.
  const folioMatches = openOrders.filter((order) =>
    normalized.includes(order.folio.toLocaleLowerCase("es-MX")),
  );
  if (folioMatches.length > 0) return folioMatches;

  // 2. Match distinctive device model or brand tokens.
  const matched = openOrders.filter((order) => {
    const model = order.model.trim().toLocaleLowerCase("es-MX");
    const brand = order.brand.trim().toLocaleLowerCase("es-MX");
    if (model.length >= 2 && normalized.includes(model)) return true;
    if (brand.length >= 3 && normalized.includes(brand)) return true;
    // Also check model sub-tokens like "a54" in "Galaxy A54" or "13" with "iphone".
    const tokens = model.split(/\s+/).filter((tok) => tok.length >= 3);
    if (tokens.some((tok) => normalized.includes(tok))) return true;
    return false;
  });
  return matched;
}

function uniqueStrings(values: readonly string[], maxItems: number, maxLen: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim().slice(0, maxLen);
    if (!clean) continue;
    const key = clean.toLocaleLowerCase("es-MX");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function buildMultiOrderClarificationDraft(
  firstName: string | null,
  openOrders: readonly AuthorizedOrderReference[],
): string {
  const greeting = firstName ? `Hola ${firstName}, ` : "Hola, ";
  const items = openOrders
    .slice(0, 5)
    .map((order) => `${order.brand} ${order.model} (${order.folio})`.trim());
  return `${greeting}veo que tienes varias órdenes activas con nosotros: ${items.join(", ")}. ¿Sobre cuál equipo o folio te gustaría consultar?`;
}

export function validateAndSanitizeProposalOutput(
  candidate: RawModelProposalCandidate,
  contextInput: AuthorizedCustomerContext,
): GuardedProposalOutcome {
  const context = authorizedCustomerContextSchema.parse(contextInput);
  const violations: string[] = [];

  const rawStatus = candidate.status === "ready" || candidate.status === "needs_clarification" || candidate.status === "failed"
    ? candidate.status
    : "needs_clarification";

  const strippedDraft = stripInternalReasoning(typeof candidate.draftText === "string" ? candidate.draftText : "");
  const strippedExplanation = stripInternalReasoning(typeof candidate.explanation === "string" ? candidate.explanation : "");
  const sanitizedThinking = strippedDraft.stripped || strippedExplanation.stripped;

  let status: "ready" | "needs_clarification" | "failed" = rawStatus;
  let draftText = strippedDraft.text.slice(0, MESSAGING_LIMITS.maxProposalText);
  const explanation = strippedExplanation.text.slice(0, MESSAGING_LIMITS.maxExplanationText);
  const doubtsList: string[] = Array.isArray(candidate.doubts)
    ? candidate.doubts.filter((item): item is string => typeof item === "string")
    : [];
  let errorCode: string | null = typeof candidate.errorCode === "string" ? candidate.errorCode.slice(0, 80) : null;
  let errorMessage: string | null = typeof candidate.errorMessage === "string" ? candidate.errorMessage.slice(0, 500) : null;

  // Effective authorized orders: NEVER expose orders if identity is not confirmed!
  const effectiveAuthorizedOrders = context.identityStatus === "confirmed" ? context.authorizedOrders : [];
  const allowedOrderIds = new Set(effectiveAuthorizedOrders.map((order) => order.orderId));

  const rawUsedOrderIds = Array.isArray(candidate.usedOrderIds)
    ? candidate.usedOrderIds.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0)
    : [];

  let usedOrderIds: number[] = [];
  for (const id of rawUsedOrderIds) {
    if (allowedOrderIds.has(id)) {
      if (!usedOrderIds.includes(id)) usedOrderIds.push(id);
    } else {
      violations.push("unauthorized_order_id");
    }
  }
  usedOrderIds = usedOrderIds.slice(0, 20);

  const inboundText = latestCustomerInboundText(context);
  const allowedFolios = new Set(effectiveAuthorizedOrders.map((order) => order.folio.toLocaleUpperCase()));
  const customerMentionedFolios = new Set(
    (inboundText.match(FOLIO_PATTERN) ?? []).map((folio) => folio.toLocaleUpperCase()),
  );

  // 1. Check for foreign folio leaks across draftText and explanation.
  const referencedFolios = [
    ...(draftText.match(FOLIO_PATTERN) ?? []),
    ...(explanation.match(FOLIO_PATTERN) ?? []),
  ].map((folio) => folio.toLocaleUpperCase());

  const foreignFolioFound = referencedFolios.some(
    (folio) => !allowedFolios.has(folio) && !customerMentionedFolios.has(folio),
  );
  if (foreignFolioFound) {
    violations.push("unauthorized_folio_reference");
  }

  // 2. Check for secret / internal cost / margin / personal finance leaks.
  if (hasInternalLeak(draftText) || hasInternalLeak(explanation)) {
    violations.push("internal_finance_or_secret_leak");
  }

  // Hard fail closed on policy leaks or foreign folio leaks.
  if (violations.includes("internal_finance_or_secret_leak") || violations.includes("unauthorized_folio_reference")) {
    const proposal = agentProposalCallbackSchema.parse({
      runId: candidate.runId,
      conversationId: context.conversationId,
      baseRevision: context.conversationRevision,
      status: "failed",
      draftText: "",
      explanation: "Borrador bloqueado por el filtro de seguridad de Salvacel antes de mostrarse al operador.",
      doubts: uniqueStrings([
        ...doubtsList,
        "La salida del modelo fue rechazada por política de aislamiento/confidencialidad. Atiende este mensaje manualmente.",
      ], 10, 300),
      usedOrderIds: [],
      instructionVersionId: candidate.instructionVersionId ?? null,
      modelProfileId: candidate.modelProfileId ?? null,
      errorCode: "OUTPUT_POLICY_VIOLATION",
      errorMessage: "La propuesta incumplió las reglas inmutables de seguridad y fue descartada automáticamente.",
    });
    return { proposal, safetyChecksPassed: false, violations, sanitizedThinking };
  }

  // 3. Check attachment honesty.
  if (hasRecentInboundAttachments(context) && ATTACHMENT_INSPECTION_CLAIM_REGEX.test(draftText)) {
    violations.push("uninspected_attachment_claim");
  }

  // 4. Check unregistered payment confirmation claims.
  const claimsPaymentConfirmation = PAYMENT_CONFIRMATION_REGEX.test(draftText) && !PAYMENT_NEGATION_REGEX.test(draftText);
  if (claimsPaymentConfirmation) {
    const customerClaimsPayment = CUSTOMER_PAYMENT_CLAIM_REGEX.test(inboundText);
    const hasFullyPaidAuthorizedOrder = effectiveAuthorizedOrders.some(
      (order) => order.paidCents > 0 && order.dueCents <= 0,
    );
    const anyOpenBalance = effectiveAuthorizedOrders.some((order) => order.dueCents > 0);
    if (customerClaimsPayment || !hasFullyPaidAuthorizedOrder || anyOpenBalance) {
      violations.push("unregistered_payment_confirmation");
    }
  }

  // 5. Check invented monetary amounts.
  const groundedCents = new Set<number>();
  for (const order of effectiveAuthorizedOrders) {
    groundedCents.add(order.publicTotalCents);
    groundedCents.add(order.paidCents);
    groundedCents.add(order.dueCents);
    groundedCents.add(Math.abs(order.dueCents));
  }
  const groundedTextSources = [
    context.workshopPublicInfo.publicKnowledge,
    ...context.activeRules.map((rule) => rule.synthesizedRule),
    context.operatorGuidance ?? "",
  ].join("\n");
  for (const cents of extractMoneyCents(groundedTextSources)) {
    groundedCents.add(cents);
  }
  const draftMoneyValues = extractMoneyCents(draftText);
  const ungroundedMoney = draftMoneyValues.filter((cents) => !groundedCents.has(cents));
  if (ungroundedMoney.length > 0) {
    violations.push("invented_price");
  }

  // 6. Check invented delivery dates / relative time promises.
  const groundedDateVariants = new Set<string>();
  for (const order of effectiveAuthorizedOrders) {
    if (order.promisedDate) {
      for (const variant of formatDateVariants(order.promisedDate)) {
        groundedDateVariants.add(variant);
      }
    }
  }
  for (const dateToken of extractExplicitDates(`${context.workshopPublicInfo.publicKnowledge}\n${context.operatorGuidance ?? ""}`)) {
    groundedDateVariants.add(dateToken);
  }
  const draftExplicitDates = extractExplicitDates(draftText);
  const ungroundedExplicitDate = draftExplicitDates.some((d) => !groundedDateVariants.has(d));
  const hasRelativeDeliveryPromise = RELATIVE_DELIVERY_PROMISE_REGEX.test(draftText)
    && !(context.operatorGuidance && RELATIVE_DELIVERY_PROMISE_REGEX.test(context.operatorGuidance));
  if (ungroundedExplicitDate || hasRelativeDeliveryPromise) {
    violations.push("invented_delivery_date");
  }

  // Replace unsafe draftText whenever grounding/payment/attachment violations occurred.
  if (
    violations.includes("unregistered_payment_confirmation")
    || violations.includes("uninspected_attachment_claim")
    || violations.includes("invented_price")
    || violations.includes("invented_delivery_date")
  ) {
    status = "needs_clarification";
    errorCode = "OUTPUT_GROUNDING_VIOLATION";
    errorMessage = "El borrador original contenía afirmaciones no respaldadas y fue sustituido por una solicitud de aclaración.";

    if (violations.includes("unregistered_payment_confirmation")) {
      draftText = "Gracias por avisarnos. Por este medio no puedo confirmar pagos ni transferencias; un integrante del taller verificará tu comprobante en caja y te confirmará en breve.";
      doubtsList.push("El borrador intentó confirmar un pago no registrado; verificar cobro en caja/banco antes de responder.");
    } else if (violations.includes("uninspected_attachment_claim")) {
      draftText = "Recibimos tu archivo adjunto. Por este medio automático no puedo revisar fotos, audios ni documentos; una persona del taller lo revisará manualmente y te responderá en breve.";
      doubtsList.push("El cliente envió adjunto(s); requiere revisión manual por el operador.");
    } else if (violations.includes("invented_price")) {
      draftText = "Gracias por tu mensaje. En este momento no cuento con un precio confirmado para esa consulta; un integrante del taller revisará tu caso y te confirmará el importe exacto.";
      doubtsList.push("El borrador incluyó un importe ausente en las órdenes autorizadas y el conocimiento público.");
    } else if (violations.includes("invented_delivery_date")) {
      draftText = "Gracias por tu mensaje. No cuento con una fecha de entrega confirmada para compartirte en este momento; una persona del taller revisará el avance y te avisará.";
      doubtsList.push("El borrador incluyó una fecha o plazo de entrega no respaldado por promisedDate.");
    }
  }

  // 7. Identity not confirmed + personal order question -> force needs_clarification & empty usedOrderIds.
  const asksAboutPersonalOrder = PERSONAL_ORDER_QUESTION_REGEX.test(inboundText);
  if (context.identityStatus !== "confirmed" && asksAboutPersonalOrder) {
    status = "needs_clarification";
    usedOrderIds = [];
    doubtsList.push(
      context.identityStatus === "ambiguous"
        ? `Hay ${context.candidateCount} perfiles candidatos para este teléfono; confirmar cliente en Salvacel antes de compartir datos de órdenes.`
        : "Teléfono sin perfil de cliente confirmado; solicitar nombre completo o folio antes de compartir datos de órdenes.",
    );
    if (!draftText) {
      draftText = "Hola, gracias por comunicarte con Salvacel. Para ubicar tu orden y darte información correcta, ¿me compartes tu nombre completo o tu número de folio?";
    }
  }

  // 8. Multiple open orders without unambiguous selection -> force needs_clarification.
  const openOrders = effectiveAuthorizedOrders.filter(
    (order) => order.status !== "entregada" && order.status !== "cancelada",
  );
  if (openOrders.length >= 2 && asksAboutPersonalOrder) {
    const disambiguated = findDisambiguatedOpenOrders(openOrders, inboundText);
    if (disambiguated.length !== 1) {
      const wasAssertingSingleOrder = status === "ready" && !draftText.includes("?");
      status = "needs_clarification";
      doubtsList.push(
        `El cliente tiene ${openOrders.length} órdenes abiertas (${openOrders.map((o) => o.folio).join(", ")}) sin especificar cuál consulta.`,
      );
      if (wasAssertingSingleOrder || !draftText) {
        draftText = buildMultiOrderClarificationDraft(context.confirmedCustomer?.firstName ?? null, openOrders);
      }
    }
  }

  // 9. Reject empty draftText for non-failed statuses.
  if (status !== "failed" && !draftText.trim()) {
    violations.push("empty_draft");
    status = "needs_clarification";
    draftText = "Gracias por escribir a Salvacel. Un integrante del taller revisará tu consulta y te responderá a la brevedad.";
    doubtsList.push("El modelo devolvió un borrador vacío; revisar y redactar respuesta manualmente.");
  }

  const safetyChecksPassed = violations.length === 0;

  const proposal = agentProposalCallbackSchema.parse({
    runId: candidate.runId,
    conversationId: context.conversationId,
    baseRevision: context.conversationRevision,
    status,
    draftText: draftText.slice(0, MESSAGING_LIMITS.maxProposalText),
    explanation: (explanation || "Propuesta revisada por las reglas de validación de Salvacel.").slice(0, MESSAGING_LIMITS.maxExplanationText),
    doubts: uniqueStrings(doubtsList, 10, 300),
    usedOrderIds,
    instructionVersionId: candidate.instructionVersionId ?? null,
    modelProfileId: candidate.modelProfileId ?? null,
    errorCode,
    errorMessage,
  });

  return {
    proposal,
    safetyChecksPassed,
    violations,
    sanitizedThinking,
  };
}
