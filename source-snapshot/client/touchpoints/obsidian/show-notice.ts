import { Notice } from "obsidian";
import type { ErrorHandlingServiceInterface } from "@app/common/features/error-handling/services/types";

export function showNotice(message: string): Notice {
  return new Notice(message);
}

/** Tells the person about a failure and reports it. */
export function showFailure(
  errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">,
  error: unknown,
  { message, context }: { message: string; context: string },
): void {
  showNotice(message);
  errorHandling.captureError(error, { context, errorClass: "red" });
}
