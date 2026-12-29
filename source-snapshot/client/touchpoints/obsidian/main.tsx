import { Effect, Scope } from "effect";
import {
  createObsidianPullImportLogic,
  createObsidianRuntime,
} from "@/features/core/live/create-obsidian-dependencies";
import {
  type EventRef,
  Plugin,
  type TAbstractFile,
  normalizePath,
} from "obsidian";
import { handleObsidianEditorDrop } from "./editor-drop";
import {
  isScopeClosed,
  ObsidianResourceScope,
  runObsidianEffect,
} from "./obsidian-resource-scope";
import {
  openMemexPane,
  openNotesInMemexPane,
  toggleMemexPane,
} from "./memex-pane";
import {
  MEMEX_RIBBON_ICON_ID,
  registerMemexRibbonIcon,
} from "./memex-ribbon-icon";
import {
  ACCOUNT_UNREACHABLE_NOTICE,
  reconnectAccount,
} from "./reconnect-account";
import { saveObsidianSettings } from "./save-obsidian-settings";
import { showFailure, showNotice } from "./show-notice";
import { MemexObsidianSettingTab } from "./pull-import-settings-tab";
import { ResultCardRenderChild } from "./result-card-render-child";
import { ObsidianSidebarSessionCache } from "./sidebar-session-cache";
import { ObsidianSidebarSessionPool } from "./sidebar-session-pool";
import { ObsidianAuthSessionLogic } from "./obsidian-auth-session-logic";
import { MEMEX_OBSIDIAN_VIEW_TYPE, MemexSidebarView } from "./view";
import { isSupportedExternalUrl } from "@/features/obsidian/services/obsidian-external-url-service";
import { getObsidianColorTheme } from "./theme";
import { MEMEX_RESULT_CARD_CODE_BLOCK_LANGUAGE } from "@/features/obsidian/utils/result-card-format";
import { getMemexAuthClient } from "@/features/core/live/setup/database-client";
import { toAuthSessionPayload } from "@/features/auth/utils/memex-auth-payload";
import {
  DEFAULT_SETTINGS,
  type MemexObsidianSettings,
  type PullImportRuleSettings,
  type PullImportSettings,
} from "./pull-import-definitions";
import {
  ObsidianPullImportAuthRequiredError,
  type ObsidianPullImportLogic,
  type PullImportRunResult,
} from "./obsidian-pull-import-logic";
import {
  createDefaultPullImportRule,
  normalizeMemexObsidianSettings,
} from "./pull-import-settings";
import { ObsidianAuthSessionStorage } from "./storage/obsidian-auth-session-storage";
import { ObsidianSettingsStorage } from "./storage/settings";
import {
  ObsidianAuthService,
  type ObsidianAuthServiceInterface,
} from "@/features/obsidian/services/obsidian-auth-service";
import { InMemoryErrorHandlingService } from "@/features/error-handling/services/in-memory-error-handling-service";
import {
  buildCallbackUrlFromProtocolParams,
  OAUTH_PROTOCOL_ACTION,
} from "./oauth-protocol-callback";

const OAUTH_LOGIN_PROVIDER = "google";

export default class MemexObsidianPlugin extends Plugin {
  public settings: MemexObsidianSettings = DEFAULT_SETTINGS;
  private readonly settingsStorage = new ObsidianSettingsStorage(this);
  private readonly runtime = createObsidianRuntime({
    resolveRuntimeUrl: (path) => this.resolveRuntimeUrl(path),
    initialTheme: getObsidianColorTheme(),
  });
  private createSidebarSession() {
    return new ObsidianSidebarSessionCache({
      runtime: this.runtime,
      startLoginFlow: () => this.startLoginFlow(),
      openExternalUrl: async (url) => {
        if (!isSupportedExternalUrl(url)) {
          return;
        }
        try {
          await this.runtime.externalUrls.openInHost(url);
        } catch (error) {
          showFailure(this.errorHandling, error, {
            message: "Could not open external URL.",
            context: "Open external URL in Obsidian",
          });
        }
      },
    });
  }
  private readonly pluginScope = new ObsidianResourceScope();
  private authSessionLogic: ObsidianAuthSessionLogic | null = null;
  private authService: ObsidianAuthServiceInterface | null = null;
  private pullImportLogic: ObsidianPullImportLogic | null = null;
  private readonly errorHandling = new InMemoryErrorHandlingService();

  private resolveRuntimeUrl(path: string): string | null {
    const adapter = this.app.vault?.adapter;
    const pluginDir = this.manifest?.dir;
    if (adapter?.getResourcePath == null || !pluginDir) {
      return null;
    }

    const normalizedPath = normalizePath(
      `${pluginDir}/${path.startsWith("/") ? path.slice(1) : path}`,
    );
    return adapter.getResourcePath(normalizedPath);
  }

  async onload(): Promise<void> {
    const scope = this.pluginScope.open();
    try {
      await this.pluginScope.runScoped(scope, this.loadPluginEffect(scope));
    } catch (error) {
      if (this.pluginScope.current() === scope) await this.pluginScope.close();
      showFailure(this.errorHandling, error, {
        message: "Memex could not start.",
        context: "Start the Obsidian plugin",
      });
      throw error;
    }
  }

  private loadPluginEffect(
    scope: Scope.Closeable,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      this.syncObsidianTheme();
      yield* this.registerStartupThemeSyncEffect(scope);
      yield* this.loadSettingsEffect();
      const authSessionLogic = this.getAuthSessionLogic();
      yield* authSessionLogic.restoreSessionEffect();
      const stopAuthSessionSync = authSessionLogic.startSync();
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          stopAuthSessionSync();
        }),
      );
      yield* authSessionLogic.syncCurrentSessionEffect();
      if (authSessionLogic.isAccountUnreachable) {
        showNotice(ACCOUNT_UNREACHABLE_NOTICE);
      }
      const pullImportLogic = createObsidianPullImportLogic({
        app: this.app,
        getSettings: () => this.settings.pullImport,
        updateSettings: (settings) =>
          this.updatePullImportSettingsEffect(settings),
      });
      this.pullImportLogic = pullImportLogic;
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          pullImportLogic.stopPolling();
        }),
      );
      // Obsidian lists the files of the vault only when its layout is ready.
      this.app.workspace.onLayoutReady(() => {
        if (isScopeClosed(scope)) return;
        void this.pluginScope.fork(
          scope,
          this.startPullImportsEffect(pullImportLogic),
        );
      });

      const sidebarSessions = new ObsidianSidebarSessionPool(() =>
        this.createSidebarSession(),
      );
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          sidebarSessions.dispose();
        }),
      );
      this.registerView(
        MEMEX_OBSIDIAN_VIEW_TYPE,
        (leaf) =>
          new MemexSidebarView(leaf, this.runtime, sidebarSessions, scope),
      );

      this.addSettingTab(
        new MemexObsidianSettingTab(this.app, this, () =>
          pullImportLogic.getVaultFolderPaths(),
        ),
      );

      registerMemexRibbonIcon();
      this.addRibbonIcon(MEMEX_RIBBON_ICON_ID, "Open Memex", () => {
        void openMemexPane(this.app.workspace);
      });

      this.addCommand({
        id: "toggle-memex-sidebar",
        name: "Toggle Memex Sidebar",
        callback: () => {
          void toggleMemexPane(this.app.workspace);
        },
      });

      this.addCommand({
        id: "memex-login-with-browser",
        name: "Login with Memex",
        callback: () => {
          void this.startLoginFlow();
        },
      });

      this.addCommand({
        id: "memex-reconnect",
        name: "Reconnect Memex",
        callback: () => {
          void reconnectAccount(this.getAuthSessionLogic(), this.errorHandling);
        },
      });

      this.addCommand({
        id: "memex-run-pull-import",
        name: "Run Memex Pull Import",
        callback: () => {
          void this.runPullImportNow();
        },
      });

      yield* this.registerScopedEventEffect(scope, this.app.workspace, () =>
        this.app.workspace.on("editor-drop", (event, editor) => {
          if (scope.state._tag === "Closed") return;
          handleObsidianEditorDrop(event, editor);
        }),
      );

      yield* this.registerScopedEventEffect(scope, this.app.workspace, () =>
        this.app.workspace.on("css-change", () => {
          if (scope.state._tag === "Closed") return;
          this.syncObsidianTheme();
        }),
      );

      yield* this.registerScopedEventEffect(scope, this.app.vault, () =>
        this.app.vault.on("rename", (file, oldPath) => {
          if (scope.state._tag === "Closed") return;
          void this.handlePullImportVaultRename(file, oldPath);
        }),
      );

      this.registerObsidianProtocolHandler(OAUTH_PROTOCOL_ACTION, (params) => {
        if (scope.state._tag === "Closed") return;
        void this.handleProtocolCallback(params);
      });

      this.registerMarkdownCodeBlockProcessor(
        MEMEX_RESULT_CARD_CODE_BLOCK_LANGUAGE,
        (source, el, context) => {
          const child = new ResultCardRenderChild(
            el,
            this,
            this.runtime,
            source,
            scope,
          );
          context.addChild(child);
        },
      );
    });
  }

  private registerScopedEventEffect(
    scope: Scope.Closeable,
    target: { offref?: (ref: EventRef) => void },
    listen: () => EventRef,
  ): Effect.Effect<void> {
    return Effect.suspend(() => {
      const eventRef = listen();
      this.registerEvent(eventRef);
      return Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          target.offref?.(eventRef);
        }),
      );
    });
  }

  private syncObsidianTheme(): void {
    this.runtime.setHostColorTheme(getObsidianColorTheme());
  }

  private registerStartupThemeSyncEffect(
    scope: Scope.Closeable,
  ): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.app.workspace.onLayoutReady(() => {
        if (scope.state._tag === "Closed") return;
        this.syncObsidianTheme();
      });

      const requestAnimationFrameId = window.requestAnimationFrame(() => {
        if (scope.state._tag === "Closed") return;
        this.syncObsidianTheme();
      });
      const timeoutIds = [0, 100, 500].map((delay) =>
        window.setTimeout(() => {
          if (scope.state._tag === "Closed") return;
          this.syncObsidianTheme();
        }, delay),
      );
      return Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          window.cancelAnimationFrame(requestAnimationFrameId);
          timeoutIds.forEach((timeoutId) => {
            window.clearTimeout(timeoutId);
          });
        }),
      );
    });
  }

  private startPullImportsEffect(
    pullImportLogic: ObsidianPullImportLogic,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      yield* pullImportLogic.initializeEffect().pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            showFailure(this.errorHandling, error, {
              message: "Could not prepare the Memex import templates.",
              context: "Prepare the Obsidian import templates",
            });
          }),
        ),
      );
      this.configurePullImportPolling();
      if (this.settings.pullImport.enabled) {
        yield* this.runPullImportEffect({ silent: true });
      }
    });
  }

  private configurePullImportPolling(): void {
    if (!this.pluginScope.isOpen || this.pullImportLogic == null) {
      return;
    }

    const intervalId = this.pullImportLogic.configurePolling(() => {
      const owner = this.pluginScope.current();
      if (owner)
        this.pluginScope.fork(
          owner,
          this.runPullImportEffect({ silent: true }),
        );
    });

    if (intervalId != null) {
      this.registerInterval(intervalId);
    }
  }

  private runPullImportEffect(params: {
    silent: boolean;
  }): Effect.Effect<PullImportRunResult | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (this.pullImportLogic == null) {
        return null;
      }

      const account = yield* this.getAuthSessionLogic().checkAccountEffect();
      if (account === "unreachable") {
        if (!params.silent) showNotice(ACCOUNT_UNREACHABLE_NOTICE);
        return null;
      }
      if (account === "signed-out") {
        return yield* Effect.fail(new ObsidianPullImportAuthRequiredError());
      }

      return yield* this.pullImportLogic.runOnceEffect();
    }).pipe(
      Effect.catch((error) => {
        if (error instanceof ObsidianPullImportAuthRequiredError) {
          if (!params.silent) {
            showNotice("Sign in to Memex to run a pull import.");
          }
          return Effect.succeed(null);
        }

        this.runtime.logger.warn("[Memex Obsidian] Pull import failed", {
          error,
        });
        if (!params.silent) {
          return Effect.fail(error);
        }
        return Effect.succeed(null);
      }),
    );
  }

  private handlePullImportVaultRename(
    file: TAbstractFile,
    oldPath: string,
  ): Promise<void> {
    return runObsidianEffect(
      Effect.gen({ self: this }, function* () {
        if (this.pullImportLogic == null) {
          return;
        }
        const didUpdate = yield* this.pullImportLogic.handleVaultRenameEffect(
          file,
          oldPath,
        );
        if (didUpdate && this.pluginScope.isOpen) {
          this.configurePullImportPolling();
        }
      }),
    );
  }

  async onunload(): Promise<void> {
    // Obsidian does not wait for this method. Release and detach before the
    // first await, so a reload cannot lose its new panes to this old instance.
    const released = this.pluginScope.close();
    const disposed = this.runtime.dispose();
    this.app.workspace
      .getLeavesOfType(MEMEX_OBSIDIAN_VIEW_TYPE)
      .forEach((leaf) => leaf.detach());
    await Promise.all([released, disposed]);
  }

  private loadSettingsEffect(): Effect.Effect<void, unknown> {
    return Effect.tryPromise({
      try: () => this.settingsStorage.load(),
      catch: (error) => error,
    }).pipe(
      Effect.tap((loaded) =>
        Effect.sync(() => {
          this.settings = normalizeMemexObsidianSettings(loaded);
        }),
      ),
      Effect.asVoid,
    );
  }

  loadSettings(): Promise<void> {
    return runObsidianEffect(this.loadSettingsEffect());
  }

  private saveSettingsEffect(): Effect.Effect<void> {
    return saveObsidianSettings({
      storage: this.settingsStorage,
      settings: this.settings,
      errorHandling: this.errorHandling,
    });
  }

  saveSettings(): Promise<void> {
    return runObsidianEffect(this.saveSettingsEffect());
  }

  updatePullImportSettings(pullImport: PullImportSettings): Promise<void> {
    return runObsidianEffect(this.updatePullImportSettingsEffect(pullImport));
  }

  private updatePullImportSettingsEffect(
    pullImport: PullImportSettings,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const wasEnabled = this.settings.pullImport.enabled;
      this.settings = normalizeMemexObsidianSettings({
        ...this.settings,
        pullImport,
      });
      yield* this.saveSettingsEffect();
      if (!this.pluginScope.isOpen) {
        return;
      }
      this.configurePullImportPolling();
      if (!wasEnabled && this.settings.pullImport.enabled) {
        const scope = this.pluginScope.current();
        if (scope != null) {
          yield* Effect.forkIn(
            this.runPullImportEffect({ silent: true }),
            scope,
            { startImmediately: true },
          );
        }
      }
    });
  }

  async addPullImportRule(): Promise<void> {
    await this.updatePullImportSettings({
      ...this.settings.pullImport,
      rules: [...this.settings.pullImport.rules, createDefaultPullImportRule()],
    });
  }

  async removePullImportRule(ruleId: string): Promise<void> {
    await this.updatePullImportSettings({
      ...this.settings.pullImport,
      rules: this.settings.pullImport.rules.filter(
        (rule) => rule.id !== ruleId,
      ),
    });
  }

  async updatePullImportRule(
    ruleId: string,
    patch: Partial<PullImportRuleSettings>,
  ): Promise<void> {
    await this.updatePullImportSettings({
      ...this.settings.pullImport,
      rules: this.settings.pullImport.rules.map((rule) =>
        rule.id === ruleId ? { ...rule, ...patch } : rule,
      ),
    });
  }

  async runPullImportNow(): Promise<void> {
    try {
      const scope = this.pluginScope.current();
      if (scope == null) return;
      const result = await this.pluginScope.runScoped(
        scope,
        this.runPullImportEffect({ silent: false }),
      );
      if (result == null) {
        return;
      }

      if (result.initializedCursor) {
        showNotice("Memex pull imports will start with new items from now.");
        return;
      }

      showNotice(
        `Memex pull import complete. Imported ${result.importedCount}, skipped ${result.skippedCount}.`,
      );
    } catch (error) {
      showNotice(
        error instanceof Error
          ? `Memex pull import failed: ${error.message}`
          : "Memex pull import failed.",
      );
    }
  }

  async openSearchNotesInSidebar(params: {
    contentEntityId: string;
    title: string;
  }): Promise<void> {
    await openNotesInMemexPane(this.app.workspace, params, this.errorHandling);
  }

  async startLoginFlow(): Promise<void> {
    try {
      const authUrl = await this.runtime.startOAuthLogin();
      if (!authUrl) {
        showNotice("Could not generate Memex login URL.");
        return;
      }

      window.open(authUrl, "_blank", "noopener,noreferrer");
      showNotice("Opened Memex login in your browser.");
    } catch (error) {
      showNotice(
        error instanceof Error
          ? `Memex login failed: ${error.message}`
          : "Memex login failed.",
      );
    }
  }

  private async completeOAuthFromCallbackUrl(
    callbackUrl: string,
  ): Promise<void> {
    try {
      await this.runtime.completeOAuthFromCallbackUrl(
        callbackUrl,
        OAUTH_LOGIN_PROVIDER,
      );
      await this.getAuthSessionLogic().syncCurrentSession();
      showNotice("Memex login complete.");
    } catch (error) {
      showNotice(
        error instanceof Error
          ? `OAuth callback failed: ${error.message}`
          : "OAuth callback failed.",
      );
    }
  }

  private async handleProtocolCallback(
    params: Record<string, string>,
  ): Promise<void> {
    const callbackUrl = buildCallbackUrlFromProtocolParams(params);
    if (!callbackUrl) {
      showNotice("Missing callback params in obsidian://memex-auth URL.");
      return;
    }
    await this.completeOAuthFromCallbackUrl(callbackUrl);
  }

  async openExternalUrl(url: string): Promise<void> {
    try {
      const workspaceOpenUrl = this.app.workspace.openUrl;
      if (workspaceOpenUrl != null) {
        await workspaceOpenUrl.call(this.app.workspace, url);
        return;
      }
      if (!(await this.runtime.externalUrls.openInHost(url))) {
        showNotice("Could not open external URL.");
      }
    } catch (error) {
      showFailure(this.errorHandling, error, {
        message: "Could not open external URL.",
        context: "Open external URL in Obsidian",
      });
    }
  }

  private getAuthSessionLogic(): ObsidianAuthSessionLogic {
    if (this.authSessionLogic == null) {
      this.authSessionLogic = new ObsidianAuthSessionLogic({
        storage: new ObsidianAuthSessionStorage(this.app.secretStorage),
        authService: this.getAuthService(),
        onWarning: (message, error) => {
          this.runtime.logger.warn("[Memex Obsidian] Authentication warning", {
            diagnostic: message,
            error,
          });
        },
      });
    }

    return this.authSessionLogic;
  }

  private getAuthService(): ObsidianAuthServiceInterface {
    if (this.authService == null) {
      this.authService = new ObsidianAuthService({
        auth: getMemexAuthClient(),
        toAuthSessionPayload,
      });
    }

    return this.authService;
  }
}
