import type { EventRef, WorkspaceLeaf } from "obsidian";
import { onTestFinished } from "vitest";
import MemexObsidianPlugin from "./main";
import type { MemexObsidianSettings } from "./pull-import-definitions";
import type { ObsidianTestApp } from "./test-obsidian-app";
import { createTestVault } from "./test-obsidian-vault";
import type { MemexSidebarView } from "./view";

export const OLD_CURSOR = "2026-12-22T00:00:00.000Z";
export const PAGE_UPDATED_AT = "2026-12-23T10:00:00.000Z";

/** Plugin data with one rule that imports web pages into `Inbox`. */
export const IMPORT_DATA = {
  pullImport: {
    enabled: true,
    pollIntervalMinutes: 5,
    lastFetchedUpdatedAt: OLD_CURSOR,
    rules: [
      {
        id: "rule-1",
        name: "Inbox",
        enabled: true,
        contentTypes: ["web"],
        targetFolderPath: "Inbox",
      },
    ],
  },
};

/** Saves indexed pages in the library of the signed-in account. Gives their IDs. */
export async function seedImportPages(
  app: ObsidianTestApp,
  titles = ["As We May Think", "Zettelkasten"],
): Promise<string[]> {
  const ids: string[] = [];
  for (const title of titles) {
    const url = `https://en.wikipedia.org/wiki/${title.replaceAll(" ", "_")}`;
    const { rows } = await app.sql.query<{ id: string }>(
      `insert into public.content_entities(user_id,type,metadata,lifecycle_status,updated_at)
       values ($1,'web',$2::jsonb,'indexing-done',$3) returning id`,
      [app.first.user.id, JSON.stringify({ title, url }), PAGE_UPDATED_AT],
    );
    await app.sql.query(
      "insert into public.user_content_entities(user_id,content_id) values ($1,$2)",
      [app.first.user.id, rows[0].id],
    );
    ids.push(rows[0].id);
  }
  return ids;
}

/** The plugin with a stand-in for the Obsidian app and its data file. */
export function createTestPlugin(
  data: unknown = {},
  vault = createTestVault(),
) {
  const workspaceEvents = new Set<EventRef>();
  const leaves: WorkspaceLeaf[] = [];
  const detachedLeaves: WorkspaceLeaf[] = [];
  const revealedLeaves: WorkspaceLeaf[] = [];
  const ribbon = new Map<string, () => void>();
  const commands: string[] = [];
  const commandCallbacks = new Map<string, () => void>();
  const secrets = new Map<string, string>();
  let savedData = data;
  let createView: ((leaf: WorkspaceLeaf) => MemexSidebarView) | null = null;

  const createLeaf = (): WorkspaceLeaf => {
    let viewType = "empty";
    const leaf: WorkspaceLeaf = {
      view: {
        contentEl: document.createElement("div"),
        getViewType: () => viewType,
      },
      setViewState: async ({ type }) => {
        viewType = type;
        leaves.push(leaf);
      },
      detach: () => {
        detachedLeaves.push(leaf);
      },
    };
    return leaf;
  };

  const plugin = new MemexObsidianPlugin();
  plugin.app = {
    vault: vault.vault,
    workspace: {
      on: () => {
        const ref: EventRef = {};
        workspaceEvents.add(ref);
        return ref;
      },
      offref: (ref) => {
        workspaceEvents.delete(ref);
      },
      onLayoutReady: vault.onLayoutReady,
      getLeavesOfType: (type) =>
        leaves.filter((leaf) => leaf.view.getViewType() === type),
      getRightLeaf: createLeaf,
      getLeaf: () => null,
      revealLeaf: async (leaf) => {
        revealedLeaves.push(leaf);
      },
    },
    secretStorage: {
      getSecret: (id) => secrets.get(id) ?? null,
      setSecret: (id, value) => {
        secrets.set(id, value);
      },
      listSecrets: () => [...secrets.keys()],
    },
  };
  plugin.manifest = {
    id: "memex",
    dir: ".obsidian/plugins/memex",
    name: "Memex",
    version: "1.0.0",
  };
  plugin.loadData = async () => savedData;
  vault.vault.adapter.write = async (path, text) => {
    if (path === ".obsidian/plugins/memex/data.json") {
      savedData = JSON.parse(text);
    }
  };
  plugin.addRibbonIcon = (_icon, title, callback) => {
    ribbon.set(title, callback);
  };
  plugin.addCommand = ({ id, callback }) => {
    commands.push(id);
    commandCallbacks.set(id, callback);
  };
  plugin.registerView = (_type, factory) => {
    createView = factory as NonNullable<typeof createView>;
  };
  onTestFinished(() => plugin.onunload());

  return {
    plugin,
    vault,
    workspaceEvents,
    detachedLeaves,
    leaves,
    revealedLeaves,
    ribbon,
    commands,
    runCommand: (id: string) => commandCallbacks.get(id)?.(),
    /** The values that the plugin keeps in Obsidian's secret storage. */
    secrets,
    savedImport: () => (savedData as MemexObsidianSettings).pullImport,
    createLeaf,
    createPane: () => {
      if (createView == null) throw new Error("The plugin has no view.");
      const pane = createView({} as WorkspaceLeaf);
      pane.contentEl = document.createElement("div");
      document.body.append(pane.contentEl);
      return pane;
    },
  };
}
