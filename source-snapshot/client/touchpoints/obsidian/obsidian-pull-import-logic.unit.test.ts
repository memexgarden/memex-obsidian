import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PULL_IMPORT_SETTINGS } from "./pull-import-definitions";
import { setupObsidianTestApp } from "./test-obsidian-app";
import {
  createTestPlugin,
  IMPORT_DATA,
  OLD_CURSOR,
  PAGE_UPDATED_AT,
  seedImportPages,
} from "./test-obsidian-plugin";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    setupContext: vi.fn(),
    getDatabaseClient: vi.fn(),
    getSession: vi.fn(),
  },
}));

vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => undefined,
}));

vi.mock("../web/web-platform-setup", () => ({
  setupWebPlatformContext: () => mocks.setupContext(),
}));

vi.mock("@/features/core/live/setup/database-client", async (original) => ({
  ...(await original<
    typeof import("@/features/core/live/setup/database-client")
  >()),
  getDatabaseClient: () => mocks.getDatabaseClient(),
  getMemexAuthClient: () => ({
    getSession: () => mocks.getSession(),
    restoreSession: async () => undefined,
    subscribe: () => () => undefined,
  }),
}));

async function setupImport(data: unknown = IMPORT_DATA, titles?: string[]) {
  const app = await setupObsidianTestApp();
  const ids = await seedImportPages(app, titles);
  mocks.setupContext.mockImplementation(async () => app.context);
  mocks.getDatabaseClient.mockReturnValue(app.db);
  mocks.getSession.mockResolvedValue(app.first);
  const host = createTestPlugin(data);
  return {
    app,
    ids,
    ...host,
    cursor: () => Date.parse(host.savedImport().lastFetchedUpdatedAt ?? ""),
  };
}

describe("Obsidian pull import interruption", () => {
  it("finishes the batch and saves the cursor when the plugin unloads during its first note", async () => {
    const { plugin, vault, cursor } = await setupImport();
    const write = vault.holdNext("create", "Inbox");
    await plugin.onload();
    await write.reached;
    const unloaded = plugin.onunload();
    write.release();
    await unloaded;
    const notes = vault.notes("Inbox").map(([, text]) => text);
    expect(notes).toHaveLength(2);
    expect(notes.join()).toContain("As We May Think");
    expect(notes.join()).toContain("Zettelkasten");
    expect(cursor()).toBe(Date.parse(PAGE_UPDATED_AT));
  });

  it("stops before the first note and keeps the cursor when the plugin unloads", async () => {
    const { app, plugin, vault, savedImport } = await setupImport();
    const poll = app.holdNext("memex_poll_obsidian_imports");
    await plugin.onload();
    await poll.reached;
    // The first read after the poll is the template of the first note.
    const read = vault.holdNext(
      "read",
      DEFAULT_PULL_IMPORT_SETTINGS.templatesFolderPath,
    );
    poll.release();
    await read.reached;
    const unloaded = plugin.onunload();
    read.release();
    await unloaded;
    expect(vault.notes("Inbox")).toHaveLength(0);
    expect(savedImport().lastFetchedUpdatedAt).toBe(OLD_CURSOR);
  });

  it("finishes an accepted note and a folder rename after a pane closes", async () => {
    const { plugin, vault, createPane, savedImport, cursor } =
      await setupImport();
    const write = vault.holdNext("create", "Inbox");
    await plugin.onload();
    const pane = createPane();
    await pane.onOpen();
    await write.reached;
    await pane.onClose();
    write.release();
    await vi.waitFor(() => expect(cursor()).toBe(Date.parse(PAGE_UPDATED_AT)));
    expect(vault.notes("Inbox")).toHaveLength(2);

    vault.renameFolder("Inbox", "Archive");
    await vi.waitFor(() =>
      expect(savedImport().rules[0].targetFolderPath).toBe("Archive"),
    );
  });
});

describe("Obsidian import rules with the same short ID", () => {
  // Both IDs start with "rule-3f2", the part that older note names had.
  const RULE_IDS = [
    "rule-3f2a7c10-5d1e-4b7e-9a63-0c1d2e3f4a5b",
    "rule-3f2b9d44-8c0f-4e21-b7d5-6a7b8c9d0e1f",
  ];
  const [rule] = IMPORT_DATA.pullImport.rules;
  const data = {
    pullImport: {
      ...IMPORT_DATA.pullImport,
      rules: RULE_IDS.map((id) => ({ ...rule, id })),
    },
  };

  it("gives each rule its own note", async () => {
    const { plugin, vault, cursor } = await setupImport(data);
    await plugin.onload();
    await vi.waitFor(() => expect(cursor()).toBe(Date.parse(PAGE_UPDATED_AT)));
    const paths = vault.notes("Inbox").map(([path]) => path);
    expect(paths).toHaveLength(4);
    for (const id of RULE_IDS)
      expect(paths.filter((path) => path.includes(id))).toHaveLength(2);
  });

  it("keeps the note of an older version for the first rule", async () => {
    const { app, plugin, vault, cursor } = await setupImport(data);
    const { rows } = await app.sql.query<{ id: string }>(
      "select id from public.content_entities where user_id = $1 and metadata->>'title' = 'Zettelkasten'",
      [app.first.user.id],
    );
    const olderPath = `Inbox/Zettelkasten - ${rows[0].id.slice(0, 8)}-rule-3f2.md`;
    await vault.vault.create(olderPath, "My edited note");
    await plugin.onload();
    await vi.waitFor(() => expect(cursor()).toBe(Date.parse(PAGE_UPDATED_AT)));

    const notes = vault
      .notes("Inbox")
      .filter(([path]) => path.includes("Zettelkasten"));
    expect(notes).toHaveLength(2);
    expect(notes).toContainEqual([olderPath, "My edited note"]);
    expect(notes.some(([path]) => path.includes(RULE_IDS[1]))).toBe(true);
  });
});

describe("Obsidian note names of long titles", () => {
  const RULE_ID = "rule-3f2a7c10-5d1e-4b7e-9a63-0c1d2e3f4a5b";
  const [rule] = IMPORT_DATA.pullImport.rules;
  const data = {
    pullImport: {
      ...IMPORT_DATA.pullImport,
      rules: [{ ...rule, id: RULE_ID }],
    },
  };
  // The first words of the constitutions of Japan and India.
  const TITLES = [
    "日本国民は、正当に選挙された国会における代表者を通じて行動し、われらとわれらの子孫のために、諸国民との協和による成果と、わが国全土にわたつて自由のもたらす恵沢を確保し、",
    "हम, भारत के लोग, भारत को एक सम्पूर्ण प्रभुत्व-सम्पन्न, समाजवादी, पंथनिरपेक्ष, लोकतंत्रात्मक गणराज्य बनाने के लिए",
  ];

  it("fit in 255 bytes, keep the rule ID and end on a whole character", async () => {
    const { plugin, vault, cursor } = await setupImport(data, TITLES);
    await plugin.onload();
    await vi.waitFor(() => expect(cursor()).toBe(Date.parse(PAGE_UPDATED_AT)));
    const names = vault
      .notes("Inbox")
      .map(([path]) => path.slice("Inbox/".length));
    expect(names).toHaveLength(2);
    for (const name of names) {
      const bytes = new TextEncoder().encode(name).length;
      expect(bytes).toBeLessThanOrEqual(255);
      expect(bytes).toBeGreaterThan(240);
      expect(name.endsWith(`-${RULE_ID}.md`)).toBe(true);
      const cutTitle = name.slice(0, name.lastIndexOf(" - "));
      const title = TITLES.find((full) => full.startsWith(cutTitle));
      const ends = [...new Intl.Segmenter().segment(title ?? "")].map(
        ({ index }) => index,
      );
      expect(ends).toContain(cutTitle.length);
    }
  });

  it("find the notes that have the uncut name", async () => {
    const { plugin, vault, cursor, ids } = await setupImport(data, TITLES);
    const paths = TITLES.map(
      (title, index) =>
        `Inbox/${title.slice(0, 90)} - ${ids[index].slice(0, 8)}-${RULE_ID}.md`,
    );
    for (const path of paths) await vault.vault.create(path, "My edited note");
    await plugin.onload();
    await vi.waitFor(() => expect(cursor()).toBe(Date.parse(PAGE_UPDATED_AT)));
    expect(vault.notes("Inbox").map(([path]) => path)).toEqual(paths);
  });
});
