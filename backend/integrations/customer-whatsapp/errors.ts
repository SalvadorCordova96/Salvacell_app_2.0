import type { CustomerMessagingErrorCode } from "@/shared/customer-messaging/contracts";

export class CustomerChannelError extends Error {
  readonly code: CustomerMessagingErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code: CustomerMessagingErrorCode,
    httpStatus: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CustomerChannelError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export class ChannelAuthorizationError extends CustomerChannelError {
  constructor(message = "No tienes acceso a esta sesión de vinculación.") {
    super(message, "FORBIDDEN", 403);
    this.name = "ChannelAuthorizationError";
  }
}

export class ChannelNotFoundError extends CustomerChannelError {
  constructor(message = "No se encontró la sesión de vinculación solicitada.") {
    super(message, "NOT_FOUND", 404);
    this.name = "ChannelNotFoundError";
  }
}

export class ChannelValidationError extends CustomerChannelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "VALIDATION_ERROR", 400, details);
    this.name = "ChannelValidationError";
  }
}

export class ChannelNormalizationError extends CustomerChannelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "VALIDATION_ERROR", 400, details);
    this.name = "ChannelNormalizationError";
  }
}

export class ChannelNotConfiguredError extends CustomerChannelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "NOT_CONFIGURED", 503, details);
    this.name = "ChannelNotConfiguredError";
  }
}
