import {
  CUSTOMER_MESSAGING_TIMEZONE,
  type AttachmentKind,
  type AuthorizedOrderReference,
  type ChannelState,
  type ConversationStatus,
  type DeliveryState,
  type IdentityStatus,
  type MessageOrigin,
  type MessagingCurrency,
  type ProposalStatus,
} from "@/shared/customer-messaging/contracts";

export type SemanticTone = "default" | "accent" | "success" | "warning" | "danger";

export type StatusPresentation = {
  label: string;
  description: string;
  tone: SemanticTone;
};

const CHANNEL_STATE_MAP: Record<ChannelState, StatusPresentation> = {
  connected: {
    label: "WhatsApp conectado",
    description: "El canal recibe y entrega mensajes aprobados.",
    tone: "success",
  },
  linking: {
    label: "Vinculando QR",
    description: "Esperando confirmación de vinculación desde el teléfono.",
    tone: "accent",
  },
  disconnected: {
    label: "Desconectado",
    description: "No hay sesión activa de WhatsApp. Puedes revisar historial y redactar borradores.",
    tone: "danger",
  },
  degraded: {
    label: "Canal degradado",
    description: "La conexión presenta fallos intermitentes; verifica el estado en Configuración.",
    tone: "warning",
  },
  not_configured: {
    label: "Sin configurar",
    description: "Faltan credenciales o el puente del canal en el servidor.",
    tone: "warning",
  },
  plugin_missing: {
    label: "Plugin no instalado",
    description: "El adaptador de WhatsApp no está instalado en OpenClaw.",
    tone: "warning",
  },
};

const DELIVERY_STATE_MAP: Record<DeliveryState, StatusPresentation> = {
  received: {
    label: "Recibido",
    description: "Mensaje recibido en Salvacel.",
    tone: "default",
  },
  queued: {
    label: "En cola",
    description: "Aprobado y pendiente de envío al canal.",
    tone: "accent",
  },
  sending: {
    label: "Enviando",
    description: "Enviando mensaje aprobado al canal WhatsApp.",
    tone: "accent",
  },
  accepted_by_channel: {
    label: "Aceptado por canal",
    description: "El canal aceptó el envío; aún sin confirmación de entrega al teléfono.",
    tone: "accent",
  },
  delivered: {
    label: "Entregado",
    description: "El canal reportó entrega al teléfono del destinatario.",
    tone: "success",
  },
  read: {
    label: "Leído",
    description: "El canal reportó lectura por el destinatario.",
    tone: "success",
  },
  failed: {
    label: "Fallido",
    description: "El canal rechazó o no pudo enviar este mensaje.",
    tone: "danger",
  },
  unknown: {
    label: "Resultado desconocido · pendiente de conciliación",
    description: "Se perdió confirmación del canal. No reenvíes a ciegas hasta conciliar.",
    tone: "warning",
  },
};

const PROPOSAL_STATE_MAP: Record<ProposalStatus, StatusPresentation> = {
  queued: {
    label: "En espera / agrupando",
    description: "Esperando ventana corta de agrupación antes de consultar a la IA.",
    tone: "default",
  },
  analyzing: {
    label: "En análisis",
    description: "La IA está redactando una propuesta. Puedes responder manualmente en cualquier momento.",
    tone: "accent",
  },
  ready: {
    label: "Borrador listo",
    description: "Propuesta lista para revisar, editar o aprobar.",
    tone: "success",
  },
  needs_clarification: {
    label: "Requiere aclaración",
    description: "Faltan datos o hay dudas por confirmar antes de responder.",
    tone: "warning",
  },
  stale: {
    label: "Pendiente de revisión",
    description: "Llegó actividad nueva después de generar esta propuesta.",
    tone: "warning",
  },
  approved: {
    label: "Aprobada",
    description: "Propuesta ya aprobada y registrada en el hilo.",
    tone: "success",
  },
  discarded: {
    label: "Descartada",
    description: "Propuesta descartada; el mensaje del cliente permanece en el hilo.",
    tone: "default",
  },
  failed: {
    label: "Fallo de IA",
    description: "No se pudo generar propuesta automática. La respuesta manual sigue disponible.",
    tone: "danger",
  },
};

const CONVERSATION_STATUS_MAP: Record<ConversationStatus, StatusPresentation> = {
  pending_reply: {
    label: "Pendiente",
    description: "El cliente espera respuesta.",
    tone: "warning",
  },
  open: {
    label: "Abierta",
    description: "Conversación en seguimiento.",
    tone: "accent",
  },
  resolved: {
    label: "Resuelta",
    description: "Conversación marcada como resuelta.",
    tone: "success",
  },
};

const IDENTITY_STATUS_MAP: Record<IdentityStatus, StatusPresentation> = {
  confirmed: {
    label: "Cliente confirmado",
    description: "Perfil confirmado por un operador.",
    tone: "success",
  },
  ambiguous: {
    label: "Identidad ambigua",
    description: "Más de un perfil coincide con este teléfono; selecciona manualmente.",
    tone: "warning",
  },
  unmatched: {
    label: "Sin identificar",
    description: "Este contacto aún no tiene un perfil confirmado en Salvacel.",
    tone: "default",
  },
};

const ORIGIN_LABEL_MAP: Record<MessageOrigin, string> = {
  customer: "Cliente",
  operator_manual: "Manual",
  operator_assisted: "Asistida",
  phone_sync: "Sincronizada",
  system: "Sistema",
};

const ATTACHMENT_KIND_MAP: Record<AttachmentKind, string> = {
  image: "Imagen",
  audio: "Audio / nota de voz",
  video: "Video",
  document: "Documento",
  sticker: "Sticker",
  other: "Adjunto",
};

const ORDER_STATUS_LABEL_MAP: Record<AuthorizedOrderReference["status"], string> = {
  nueva: "Nueva",
  proceso: "En proceso",
  esperando_refaccion: "Esperando refacción",
  terminada: "Terminada",
  entregada: "Entregada",
  cancelada: "Cancelada",
};

export function getChannelStatePresentation(state: ChannelState): StatusPresentation {
  return CHANNEL_STATE_MAP[state];
}

export function getDeliveryStatePresentation(
  state: DeliveryState,
  reconcileRequired?: boolean,
): StatusPresentation {
  if (reconcileRequired || state === "unknown") {
    return DELIVERY_STATE_MAP.unknown;
  }
  return DELIVERY_STATE_MAP[state];
}

export function getProposalStatusPresentation(status: ProposalStatus): StatusPresentation {
  return PROPOSAL_STATE_MAP[status];
}

export function getConversationStatusPresentation(
  status: ConversationStatus,
): StatusPresentation {
  return CONVERSATION_STATUS_MAP[status];
}

export function getIdentityStatusPresentation(status: IdentityStatus): StatusPresentation {
  return IDENTITY_STATUS_MAP[status];
}

export function getMessageOriginLabel(origin: MessageOrigin): string {
  return ORIGIN_LABEL_MAP[origin];
}

export function getAttachmentKindLabel(kind: AttachmentKind): string {
  return ATTACHMENT_KIND_MAP[kind];
}

export function getOrderStatusLabel(status: AuthorizedOrderReference["status"]): string {
  return ORDER_STATUS_LABEL_MAP[status];
}

export function formatMoneyFromCents(
  cents: number,
  currency: MessagingCurrency,
): string {
  const amount = cents / 100;
  try {
    return `${new Intl.NumberFormat("es-MX", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount)} ${currency}`;
  } catch {
    return `$${amount.toFixed(2)} ${currency}`;
  }
}

export function formatMessageTimestamp(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("es-MX", {
      timeZone: CUSTOMER_MESSAGING_TIMEZONE,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export function formatCompactTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const now = new Date();
    const dateKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: CUSTOMER_MESSAGING_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const sameDay = dateKey.format(date) === dateKey.format(now);
    if (sameDay) {
      return new Intl.DateTimeFormat("es-MX", {
        timeZone: CUSTOMER_MESSAGING_TIMEZONE,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date);
    }
    return new Intl.DateTimeFormat("es-MX", {
      timeZone: CUSTOMER_MESSAGING_TIMEZONE,
      day: "2-digit",
      month: "short",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatFileSize(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getConversationPrimaryLabel(conversation: {
  identityStatus: IdentityStatus;
  customerName: string | null;
  contactDisplayName: string;
  contactPhoneRaw: string;
}): string {
  if (conversation.identityStatus === "confirmed" && conversation.customerName?.trim()) {
    return conversation.customerName.trim();
  }
  if (conversation.contactDisplayName.trim()) {
    return conversation.contactDisplayName.trim();
  }
  return conversation.contactPhoneRaw || "Contacto sin nombre";
}
