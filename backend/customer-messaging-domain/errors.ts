import {
  customerMessagingApiErrorSchema,
  type CustomerMessagingApiError,
  type CustomerMessagingErrorCode,
} from "@/shared/customer-messaging/contracts";

export function defaultHttpStatusForErrorCode(code: CustomerMessagingErrorCode): number {
  switch (code) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "VALIDATION_ERROR":
      return 400;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT_REVISION":
    case "DUPLICATE_APPROVAL":
    case "AMBIGUOUS_CUSTOMER":
      return 409;
    case "NOT_CONFIGURED":
    case "CHANNEL_UNAVAILABLE":
    case "CHANNEL_PLUGIN_MISSING":
    case "AI_UNAVAILABLE":
    case "TIMEOUT":
    case "PUBLISH_FAILED":
      return 503;
    case "INTERNAL_ERROR":
      return 500;
  }
}

export class CustomerMessagingDomainError extends Error {
  readonly code: CustomerMessagingErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CustomerMessagingErrorCode,
    message: string,
    options?: { status?: number; details?: Record<string, unknown>; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "CustomerMessagingDomainError";
    this.code = code;
    this.status = options?.status ?? defaultHttpStatusForErrorCode(code);
    this.details = options?.details;
  }

  toApiError(): CustomerMessagingApiError {
    return customerMessagingApiErrorSchema.parse({
      error: this.message.slice(0, 500) || "Error de dominio en mensajería de clientes.",
      code: this.code,
      ...(this.details ? { details: this.details } : {}),
    });
  }
}

export function isPgUniqueViolation(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === "object"
    && "code" in error
    && (error as { code?: unknown }).code === "23505",
  );
}
