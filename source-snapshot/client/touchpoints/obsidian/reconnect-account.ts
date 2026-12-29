import type { ErrorHandlingServiceInterface } from "@app/common/features/error-handling/services/types";
import type {
  ObsidianAccountStatus,
  ObsidianAuthSessionLogic,
} from "./obsidian-auth-session-logic";
import { runObsidianEffect } from "./obsidian-resource-scope";
import { showFailure, showNotice } from "./show-notice";

export const ACCOUNT_UNREACHABLE_NOTICE =
  'Memex cannot reach your account. Your sign-in is saved. To try again, run the command "Reconnect Memex".';

const ACCOUNT_NOTICES: Record<ObsidianAccountStatus, string> = {
  "signed-in": "Memex is connected to your account.",
  "signed-out": "Sign in to Memex to connect your account.",
  unreachable: ACCOUNT_UNREACHABLE_NOTICE,
};

export async function reconnectAccount(
  authSession: Pick<ObsidianAuthSessionLogic, "checkAccountEffect">,
  errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">,
): Promise<void> {
  try {
    const account = await runObsidianEffect(authSession.checkAccountEffect());
    showNotice(ACCOUNT_NOTICES[account]);
  } catch (error) {
    showFailure(errorHandling, error, {
      message: ACCOUNT_UNREACHABLE_NOTICE,
      context: "Reconnect the Obsidian plugin",
    });
  }
}
