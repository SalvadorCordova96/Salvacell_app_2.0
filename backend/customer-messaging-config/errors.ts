import {
  customerMessagingApiErrorSchema,
  type CustomerMessagingApiError,
  type CustomerMessagingErrorCode,
} from "@/shared/customer-messaging/contracts";

export function defaultHttpStatusForConfigError(code: CustomerMessagingErrorCode): number {
  switch (code) {
    case "VALIDATION_ERROR":
      return 400;
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT_REVISION":
    case "DUPLICATE_APPROVAL":
    case "AMBIGUOUS_CUSTOMER":
      return 409;
    case "PUBLISH_FAILED":
      return 502;
    case "NOT_CONFIGURED":
    case "CHANNEL_UNAVAILABLE":
    case "CHANNEL_PLUGIN_MISSING":
    case "AI_UNAVAILABLE":
    case "TIMEOUT":
    case "INTERNAL_ERROR":
    default:
      return 503;
  }
}

export class CustomerMessagingConfigError extends Error {
  readonly code: CustomerMessagingErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CustomerMessagingErrorCode,
    message: string,
    options?: { status?: number; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "CustomerMessagingConfigError";
    this.code = code;
    this.status = options?.status ?? defaultHttpStatusForConfigError(code);
    this.details = options?.details;
  }

  toApiError(): CustomerMessagingApiError {
    return customerMessagingApiErrorSchema.parse({
      error: this.message.slice(0, 500),
      code: this.code,
      ...(this.details ? { details: this.details } : {}),
    });
  }
}
