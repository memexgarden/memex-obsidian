import type { Workspace } from "obsidian";
import { showNotice } from "./show-notice";
import { MEMEX_OBSIDIAN_VIEW_TYPE } from "./view";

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
