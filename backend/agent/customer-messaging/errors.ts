import type { CustomerMessagingErrorCode } from "@/shared/customer-messaging/contracts";

export class CustomerAiRuntimeError extends Error {
  readonly code: CustomerMessagingErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: CustomerMessagingErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "CustomerAiRuntimeError";
    this.code = code;
    this.details = details;
  }
}

export function isCustomerAiRuntimeError(error: unknown): error is CustomerAiRuntimeError {
  return error instanceof CustomerAiRuntimeError;
}
