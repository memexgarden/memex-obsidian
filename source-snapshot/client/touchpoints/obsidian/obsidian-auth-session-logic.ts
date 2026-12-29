import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { AuthSessionPayload } from "@app/common/features/auth/services/types";
import { isMissingSession } from "@/features/auth/utils/memex-auth-response";
import type { ObsidianAuthServiceInterface } from "@/features/obsidian/services/obsidian-auth-service";
import type { ObsidianAuthSessionStorageInterface } from "./storage/obsidian-auth-session-storage";

export type ObsidianAccountStatus = "signed-in" | "signed-out" | "unreachable";

interface ObsidianAuthSessionPersistenceOptions {
  storage: ObsidianAuthSessionStorageInterface;
  authService: ObsidianAuthServiceInterface;
  onWarning?: (message: string, error?: unknown) => void;
}

export class ObsidianAuthSessionLogic {
  private readonly onWarning?: (message: string, error?: unknown) => void;
  private readonly authService: ObsidianAuthServiceInterface;
  private readonly storage: ObsidianAuthSessionStorageInterface;
  /** The stored session waits for a server that can answer. */
  private isRestorePending = false;

  constructor(options: ObsidianAuthSessionPersistenceOptions) {
    this.onWarning = options.onWarning;
    this.storage = options.storage;
    this.authService = options.authService;
  }

  /** Only a clear refusal of the server removes the stored session. */
  restoreSessionEffect(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const { session: storedSession, invalid } = this.storage.load();
      if (invalid) {
        this.clearStoredSession();
        return;
      }
      if (storedSession == null) {
        return;
      }

      yield* Effect.tryPromise({
        try: () => this.authService.restoreSession(storedSession),
        catch: (error) => error,
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            this.isRestorePending = false;
          }),
        ),
        Effect.catch((error) =>
          Effect.sync(() => {
            this.warn(
              "Failed to restore persisted Obsidian auth session",
              error,
            );
            if (isMissingSession(error)) {
              this.clearStoredSession();
            } else {
              this.isRestorePending = true;
            }
          }),
        ),
      );
    });
  }

  /** Tries a pending restore again before it reports the account. */
  checkAccountEffect(): Effect.Effect<ObsidianAccountStatus, unknown> {
    const readSession = Effect.tryPromise({
      try: () => this.authService.getSession(),
      catch: (error) => error,
    });
    return Effect.gen({ self: this }, function* () {
      if ((yield* readSession) != null) return "signed-in";
      if (!this.isRestorePending) return "signed-out";
      yield* this.restoreSessionEffect();
      if (this.isRestorePending) return "unreachable";
      return (yield* readSession) == null ? "signed-out" : "signed-in";
    });
  }

  get isAccountUnreachable(): boolean {
    return this.isRestorePending;
  }

  startSync(): () => void {
    let isFirstEvent = true;
    return this.authService.onSessionChanged((session) => {
      // The first event has no session also when its read failed.
      const isUncertain = isFirstEvent && session == null;
      isFirstEvent = false;
      if (!isUncertain) this.persistSession(session);
    });
  }

  syncCurrentSessionEffect(): Effect.Effect<void> {
    return Effect.tryPromise({
      try: () => this.authService.getSession(),
      catch: (error) => error,
    }).pipe(
      Effect.tap((session) =>
        Effect.sync(() => {
          if (session == null && this.isRestorePending) return;
          this.persistSession(session);
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          this.warn("Failed to sync current Obsidian auth session", error);
        }),
      ),
      Effect.asVoid,
    );
  }

  syncCurrentSession(): Promise<void> {
    return runBoundaryEffect(this.syncCurrentSessionEffect());
  }

  private persistSession(session: AuthSessionPayload | null): void {
    try {
      if (session == null) {
        this.clearStoredSession();
        return;
      }

      this.isRestorePending = false;
      this.storage.save(session);
    } catch (error) {
      this.warn("Failed to persist Obsidian auth session", error);
    }
  }

  private clearStoredSession(): void {
    this.isRestorePending = false;
    try {
      this.storage.clear();
    } catch (error) {
      this.warn("Failed to clear persisted Obsidian auth session", error);
    }
  }

  private warn(message: string, error?: unknown): void {
    this.onWarning?.(message, error);
  }
}
