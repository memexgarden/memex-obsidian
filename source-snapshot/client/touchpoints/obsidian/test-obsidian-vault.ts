import {
  TFile,
  TFolder,
  type EventRef,
  type TAbstractFile,
  type Vault,
} from "obsidian";
import { onTestFinished } from "vitest";

type HeldOperation = "create" | "createFolder" | "read";

/**
 * The vault of the Obsidian host, in memory. It is the outside system below
 * the real vault Storage. A test can hold one file operation.
 */
export function createTestVault() {
  const entries = new Map<string, TAbstractFile>();
  const contents = new Map<string, string>();
  const waitingForLayout: Array<() => void> = [];
  let isListed = true;
  const listeners = new Map<
    EventRef,
    (file: TAbstractFile, old: string) => void
  >();
  const holds: Array<{
    operation: HeldOperation;
    folder: string;
    reached: PromiseWithResolvers<void>;
    release: PromiseWithResolvers<void>;
  }> = [];

  async function waitForHold(operation: HeldOperation, path: string) {
    const index = holds.findIndex(
      (hold) =>
        hold.operation === operation && path.startsWith(`${hold.folder}/`),
    );
    const [hold] = index < 0 ? [] : holds.splice(index, 1);
    hold?.reached.resolve();
    await hold?.release.promise;
  }

  function add<T extends TAbstractFile>(entry: T, path: string): T {
    entry.path = path;
    entry.name = path.split("/").at(-1) ?? path;
    entries.set(path, entry);
    return entry;
  }

  const vault = {
    adapter: { getResourcePath: (path: string) => path },
    getAbstractFileByPath: (path) =>
      isListed ? (entries.get(path) ?? null) : null,
    getAllLoadedFiles: () => [...entries.values()],
    getMarkdownFiles: () =>
      [...entries.values()].filter(
        (entry): entry is TFile =>
          entry instanceof TFile && entry.path.endsWith(".md"),
      ),
    createFolder: async (path) => {
      await waitForHold("createFolder", path);
      if (entries.has(path)) throw new Error("Folder already exists.");
      add(new TFolder(), path);
    },
    create: async (path, text) => {
      await waitForHold("create", path);
      if (entries.has(path)) throw new Error("File already exists.");
      contents.set(path, text);
      return add(new TFile(), path);
    },
    read: async (file) => {
      await waitForHold("read", file.path);
      return contents.get(file.path) ?? "";
    },
    process: async (file, transform) => {
      contents.set(file.path, transform(contents.get(file.path) ?? ""));
    },
    on: (_name: string, callback: never) => {
      const ref: EventRef = {};
      listeners.set(ref, callback);
      return ref;
    },
    offref: (ref: EventRef) => {
      listeners.delete(ref);
    },
  } as Vault;

  return {
    vault,
    listenerCount: () => listeners.size,
    /** Obsidian starts again: it lists the files only after its layout. */
    restart: () => {
      isListed = false;
    },
    finishLayout: () => {
      isListed = true;
      for (const callback of waitingForLayout.splice(0)) callback();
    },
    onLayoutReady: (callback: () => void) => {
      if (isListed) callback();
      else waitingForLayout.push(callback);
    },
    notes: (folder: string) =>
      [...contents].filter(([path]) => path.startsWith(`${folder}/`)),
    /** Holds the next operation on a file of the folder. */
    holdNext: (operation: HeldOperation, folder: string) => {
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      holds.push({ operation, folder, reached, release });
      onTestFinished(() => release.resolve());
      return { reached: reached.promise, release: () => release.resolve() };
    },
    renameFolder: (from: string, to: string) => {
      const folder = entries.get(from);
      if (folder == null) throw new Error(`No folder ${from}`);
      entries.delete(from);
      add(folder, to);
      const currentListeners = [...listeners.values()];
      for (const listener of currentListeners) listener(folder, from);
    },
  };
}
