import { Effect } from "effect";
import type { ErrorHandlingServiceInterface } from "@app/common/features/error-handling/services/types";
import type { MemexObsidianSettings } from "./pull-import-definitions";
import { showNotice } from "./show-notice";
import type { ObsidianSettingsStorage } from "./storage/settings";

/** A failed save does not fail the caller: the new settings apply until a restart. */
export function saveObsidianSettings(params: {
  storage: ObsidianSettingsStorage;
  settings: MemexObsidianSettings;
  errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">;
}): Effect.Effect<void> {
  // Rule W: accepted settings writes finish after pane close.
  return Effect.uninterruptible(
    params.storage.save(params.settings).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          showNotice(
            "Memex could not save its settings. After a restart, the old settings may apply.",
          );
          params.errorHandling.captureError(error, {
            context: "Save the Obsidian plugin settings",
            errorClass: "red",
          });
        }),
      ),
    ),
  );
}
