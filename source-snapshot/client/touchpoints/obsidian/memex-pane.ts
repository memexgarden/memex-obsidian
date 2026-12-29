import { Effect } from "effect";
import type { Workspace } from "obsidian";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ErrorHandlingServiceInterface } from "@app/common/features/error-handling/services/types";
import { showFailure, showNotice } from "./show-notice";
import { MEMEX_OBSIDIAN_VIEW_TYPE, MemexSidebarView } from "./view";

export async function openMemexPane(workspace: Workspace): Promise<void> {
  const [openLeaf] = workspace.getLeavesOfType(MEMEX_OBSIDIAN_VIEW_TYPE);
  if (openLeaf != null) {
    await workspace.revealLeaf(openLeaf);
    return;
  }

  const leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(false);
  if (!leaf) {
    showNotice("Could not open Memex sidebar leaf.");
    return;
  }

  await leaf.setViewState({ type: MEMEX_OBSIDIAN_VIEW_TYPE, active: true });
  await workspace.revealLeaf(leaf);
}

export async function toggleMemexPane(workspace: Workspace): Promise<void> {
  const openLeaves = workspace.getLeavesOfType(MEMEX_OBSIDIAN_VIEW_TYPE);
  if (openLeaves.length > 0) {
    openLeaves.forEach((leaf) => leaf.detach());
    return;
  }
  await openMemexPane(workspace);
}

/** A click on a card does not wait for this, so a failure ends here. */
export function openNotesInMemexPane(
  workspace: Workspace,
  notes: { contentEntityId: string; title: string },
  errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">,
): Promise<void> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: () => openMemexPane(workspace),
        catch: (error) => error,
      });
      yield* Effect.try({
        try: () => {
          const [leaf] = workspace.getLeavesOfType(MEMEX_OBSIDIAN_VIEW_TYPE);
          if (leaf?.view instanceof MemexSidebarView) {
            leaf.view.openSearchNotes(notes);
          }
        },
        catch: (error) => error,
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          showFailure(errorHandling, error, {
            message:
              "Could not open the notes. Shift+click the card to try again.",
            context: "Open notes in the Obsidian sidebar",
          }),
        ),
      ),
    ),
  );
}
