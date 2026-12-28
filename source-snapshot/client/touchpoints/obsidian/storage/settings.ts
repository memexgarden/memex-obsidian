import { Effect } from "effect";
import { normalizePath, type Plugin } from "obsidian";
import type { MemexObsidianSettings } from "../pull-import-definitions";

export class ObsidianSettingsStorage {
  constructor(
    private readonly plugin: Pick<Plugin, "app" | "loadData" | "manifest">,
  ) {}

  load(): Promise<unknown> {
    return this.plugin.loadData();
  }

  save(settings: MemexObsidianSettings): Effect.Effect<void, unknown> {
    return Effect.tryPromise({
      try: async () => {
        const { app, manifest } = this.plugin;
        if (!manifest.dir) throw new Error("Obsidian gave no plugin folder.");
        // Plugin.saveData writes the same file, but hides a failed write.
        await app.vault.adapter.write(
          normalizePath(`${manifest.dir}/data.json`),
          JSON.stringify(settings, null, 2),
        );
      },
      catch: (error) => error,
    });
  }
}
