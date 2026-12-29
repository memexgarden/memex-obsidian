import { describe, expect, it, vi } from "vitest";
import { installExpectedConsoleCallTracker } from "@app/common/features/core/utils/expected-console";
import { InstanceAuthRequestError } from "@/features/auth/utils/instance-api";
import { toAuthSessionPayload } from "@/features/auth/utils/memex-auth-payload";
import { Notice } from "./test-obsidian-host";
import { setupObsidianTestApp } from "./test-obsidian-app";
import {
  createTestPlugin,
  IMPORT_DATA,
  seedImportPages,
} from "./test-obsidian-plugin";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    setupContext: vi.fn(),
    getDatabaseClient: vi.fn(),
    getSession: vi.fn(),
    restoreSession: vi.fn(),
    listeners: new Set<(session: unknown) => void>(),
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
    restoreSession: () => mocks.restoreSession(),
    subscribe: (listener: (session: unknown) => void) => {
      mocks.listeners.add(listener);
      // The auth client also sends null when its first read failed.
      void Promise.resolve().then(() => listener(null));
      return () => mocks.listeners.delete(listener);
    },
  }),
}));

const SECRET_ID = "memex-auth-session";
const OUTAGE = new TypeError("Failed to fetch");
const UNREACHABLE =
  'Memex cannot reach your account. Your sign-in is saved. To try again, run the command "Reconnect Memex".';

/** The plugin starts with a stored session and an auth client without one. */
async function setupStoredSession(restoreError: Error) {
  installExpectedConsoleCallTracker([
    { method: "warn", messageIncludes: "Authentication warning", minCalls: 1 },
  ]);
  const app = await setupObsidianTestApp();
  await seedImportPages(app);
  mocks.listeners.clear();
  mocks.setupContext.mockImplementation(async () => app.context);
  mocks.getDatabaseClient.mockReturnValue(app.db);
  mocks.getSession.mockReset().mockResolvedValue(null);
  mocks.restoreSession.mockReset().mockRejectedValue(restoreError);
  const host = createTestPlugin({
    pullImport: { ...IMPORT_DATA.pullImport, enabled: false },
  });
  const stored = JSON.stringify({
    v: 1,
    session: toAuthSessionPayload(app.first),
  });
  host.secrets.set(SECRET_ID, stored);
  Notice.shown.length = 0;
  await host.plugin.onload();
  return {
    ...host,
    stored,
    recover: () =>
      mocks.restoreSession.mockImplementation(async () => {
        mocks.getSession.mockResolvedValue(app.first);
        for (const listener of mocks.listeners) listener(app.first);
      }),
  };
}

describe("Obsidian account during an outage", () => {
  it("keeps the stored session, says so and signs in with the retry", async () => {
    const { secrets, stored, recover, runCommand } =
      await setupStoredSession(OUTAGE);
    expect(secrets.get(SECRET_ID)).toBe(stored);
    expect(Notice.shown).toEqual([UNREACHABLE]);

    runCommand("memex-reconnect");
    await vi.waitFor(() =>
      expect(Notice.shown).toEqual([UNREACHABLE, UNREACHABLE]),
    );
    expect(secrets.get(SECRET_ID)).toBe(stored);

    recover();
    runCommand("memex-reconnect");
    await vi.waitFor(() =>
      expect(Notice.shown.at(-1)).toBe("Memex is connected to your account."),
    );
    expect(secrets.get(SECRET_ID)).toBe(stored);
  });

  it("does not ask for a sign-in when an import cannot reach the account", async () => {
    const { plugin, vault, recover } = await setupStoredSession(OUTAGE);
    await plugin.runPullImportNow();
    expect(Notice.shown).toEqual([UNREACHABLE, UNREACHABLE]);

    recover();
    await plugin.runPullImportNow();
    expect(vault.notes("Inbox")).toHaveLength(2);
  });

  it("removes the stored session after a clear refusal", async () => {
    const { plugin, secrets } = await setupStoredSession(
      new InstanceAuthRequestError(
        "Session not found",
        401,
        "session_not_found",
      ),
    );
    expect(secrets.get(SECRET_ID)).toBe("");
    expect(Notice.shown).toEqual([]);
    await plugin.runPullImportNow();
    expect(Notice.shown).toEqual(["Sign in to Memex to run a pull import."]);
  });

  it("removes the stored session when the person signs out", async () => {
    const { recover, runCommand, secrets, stored } =
      await setupStoredSession(OUTAGE);
    recover();
    runCommand("memex-reconnect");
    await vi.waitFor(() => expect(Notice.shown).toHaveLength(2));
    expect(secrets.get(SECRET_ID)).toBe(stored);
    for (const listener of mocks.listeners) listener(null);
    expect(secrets.get(SECRET_ID)).toBe("");
  });
});

it("shows a notice when the notes of a card cannot open", async () => {
  const { plugin } = await setupStoredSession(OUTAGE);
  plugin.app.workspace.revealLeaf = async () => {
    throw new Error("The sidebar is gone");
  };
  Notice.shown.length = 0;

  await plugin.openSearchNotesInSidebar({ contentEntityId: "a", title: "A" });
  expect(Notice.shown).toEqual([
    "Could not open the notes. Shift+click the card to try again.",
  ]);
});
