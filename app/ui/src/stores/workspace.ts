import { create } from "zustand";
import {
  type AppSettings,
  commands,
  type ImportedArchive,
  type ImportSummary,
  type ImportTarget,
  type OpenApiGrouping,
  type Preferences,
  type TreeNode,
  type WorkspaceOverview,
} from "@/bindings";
import { showError, unwrap } from "@/lib/api";

/** What can be imported as a new collection. */
export type ImportKind = "openapi" | "bruno";

interface WorkspaceState {
  settings: AppSettings | null;
  workspace: WorkspaceOverview | null;
  /** The collection whose tree and tabs are shown. Collections are keyed by their folder. */
  activeCollectionDir: string | null;
  trees: Record<string, TreeNode[]>;
  /** True while `start` opens the last workspace again. */
  reopening: boolean;

  /**
   * Runs once when the app starts: loads the settings and opens the workspace that was open
   * when the app quit. If that fails (e.g. the folder is gone), the start screen shows instead.
   */
  start: () => Promise<void>;
  loadSettings: () => Promise<void>;
  /** "Remove from list": takes a workspace off the recent and pinned lists. */
  forgetWorkspace: (dir: string) => Promise<void>;
  pinWorkspace: (dir: string, pinned: boolean) => Promise<void>;
  /**
   * Saves the Settings dialog. Shown right away; Rust corrects values out of range and applies
   * what isn't UI (git program, AWS).
   */
  savePreferences: (preferences: Preferences) => Promise<void>;
  openWorkspace: (dir: string) => Promise<void>;
  createWorkspace: (dir: string, name: string) => Promise<void>;
  closeWorkspace: () => Promise<void>;
  reloadWorkspace: () => Promise<void>;
  /** Creates a collection named `name` in the workspace's `collections/` folder. */
  createCollection: (name: string) => Promise<void>;
  addCollection: (dir: string) => Promise<void>;
  /**
   * Imports an OpenAPI file or a Bruno collection folder as a new collection (in `target`, or
   * the workspace's `collections/` folder) and selects it. Throws on failure, so the dialog
   * can show it.
   */
  importCollection: (
    kind: ImportKind,
    source: string,
    target: string | null,
    /** OpenAPI only; default `paths`. */
    grouping?: OpenApiGrouping,
  ) => Promise<ImportSummary>;
  /**
   * Imports a Frida archive (PLAN.md M12) into `target`. A new collection becomes the active
   * one; a folder or request shows up in the tree; a new workspace is opened. Throws on
   * failure, so the dialog can show it.
   */
  importArchive: (file: string, target: ImportTarget) => Promise<ImportedArchive>;
  /** Takes a collection out of the workspace; with `deleteFiles` its folder is deleted too. */
  removeCollection: (dir: string, deleteFiles: boolean) => Promise<void>;
  setActiveCollection: (dir: string) => void;
  /** Moves a collection to `index` in the workspace's order (`frida-workspace.yaml`). */
  moveCollection: (dir: string, index: number) => Promise<void>;
  /** Switches the sidebar between the active collection and all collections (remembered). */
  setShowAllCollections: (on: boolean) => Promise<void>;
  reloadTree: (dir: string) => Promise<void>;
}

/** Whether `start` already ran. Outside the store, so `setState` in tests can't undo it. */
let started = false;

export const useWorkspace = create<WorkspaceState>((set, get) => {
  /** Saves `dir` as the workspace's selected collection, for the next time it is opened. */
  const rememberActive = async (workspace: WorkspaceOverview, dir: string) => {
    if (get().settings?.activeCollections?.[workspace.dir] === dir) return;
    try {
      set({ settings: await unwrap(commands.setActiveCollection(dir)) });
    } catch (e) {
      showError(e);
    }
  };

  /**
   * Applies a fresh overview: keeps the active collection if it still exists, else selects the
   * one last used in this workspace, else the first.
   */
  const applyOverview = async (workspace: WorkspaceOverview) => {
    const usable = workspace.collections.filter((c) => c.error === null);
    const current = get().activeCollectionDir;
    const remembered = get().settings?.activeCollections?.[workspace.dir];
    const active =
      usable.find((c) => c.dir === current)?.dir ??
      usable.find((c) => c.dir === remembered)?.dir ??
      usable[0]?.dir ??
      null;
    set({ workspace, activeCollectionDir: active });
    if (active) await rememberActive(workspace, active);
    await Promise.all(usable.map((c) => get().reloadTree(c.dir)));
  };

  return {
    settings: null,
    workspace: null,
    activeCollectionDir: null,
    trees: {},
    reopening: false,

    start: async () => {
      // React's StrictMode runs effects twice in development; open the workspace only once.
      if (started) return;
      started = true;
      await get().loadSettings();
      const last = get().settings?.lastOpenWorkspace;
      if (!last) return;
      set({ reopening: true });
      try {
        await get().openWorkspace(last);
        // Don't try the same folder again on every start.
        if (!get().workspace) await get().closeWorkspace();
      } finally {
        set({ reopening: false });
      }
    },

    loadSettings: async () => {
      set({ settings: await commands.getSettings() });
    },

    forgetWorkspace: async (dir) => {
      try {
        set({ settings: await unwrap(commands.forgetWorkspace(dir)) });
      } catch (e) {
        showError(e);
      }
    },

    pinWorkspace: async (dir, pinned) => {
      try {
        set({ settings: await unwrap(commands.pinWorkspace(dir, pinned)) });
      } catch (e) {
        showError(e);
      }
    },

    savePreferences: async (preferences) => {
      const withPreferences = (p: Preferences) => {
        const settings = get().settings;
        if (settings) set({ settings: { ...settings, preferences: p } });
      };
      withPreferences(preferences);
      try {
        withPreferences(await unwrap(commands.savePreferences(preferences)));
      } catch (e) {
        showError(e);
        // Show what is really saved again (e.g. after a refused proxy URL).
        await get().loadSettings();
      }
    },

    openWorkspace: async (dir) => {
      try {
        await applyOverview(await unwrap(commands.openWorkspace(dir)));
        await get().loadSettings();
      } catch (e) {
        showError(e);
      }
    },

    createWorkspace: async (dir, name) => {
      try {
        await applyOverview(await unwrap(commands.createWorkspace(dir, name)));
        await get().loadSettings();
      } catch (e) {
        showError(e);
      }
    },

    closeWorkspace: async () => {
      await commands.closeWorkspace();
      set({ workspace: null, activeCollectionDir: null, trees: {} });
      await get().loadSettings();
    },

    reloadWorkspace: async () => {
      try {
        await applyOverview(await unwrap(commands.reloadWorkspace()));
      } catch (e) {
        showError(e);
      }
    },

    createCollection: async (name) => {
      try {
        const [overview, dir] = await unwrap(commands.createCollection(name));
        set({ activeCollectionDir: dir });
        await applyOverview(overview);
      } catch (e) {
        showError(e);
      }
    },

    addCollection: async (dir) => {
      try {
        await applyOverview(await unwrap(commands.addCollection(dir)));
      } catch (e) {
        showError(e);
      }
    },

    importCollection: async (kind, source, target, grouping = "paths") => {
      const result = await unwrap(
        kind === "openapi"
          ? commands.importOpenapi(source, target, grouping)
          : commands.importBruno(source, target),
      );
      set({ activeCollectionDir: result.dir });
      await applyOverview(result.overview);
      return result.summary;
    },

    importArchive: async (file, target) => {
      const { imported, overview } = await unwrap(commands.importArchive(file, target));
      if (target.kind === "workspace") {
        await get().openWorkspace(imported.dir);
      } else if (overview) {
        set({ activeCollectionDir: imported.dir });
        await applyOverview(overview);
      } else {
        await get().reloadTree(imported.dir);
      }
      return imported;
    },

    removeCollection: async (dir, deleteFiles) => {
      try {
        await applyOverview(await unwrap(commands.removeCollection(dir, deleteFiles)));
      } catch (e) {
        showError(e);
      }
    },

    moveCollection: async (dir, index) => {
      try {
        await applyOverview(await unwrap(commands.moveCollection(dir, index)));
      } catch (e) {
        showError(e);
      }
    },

    setActiveCollection: (dir) => {
      set({ activeCollectionDir: dir });
      const workspace = get().workspace;
      if (workspace) void rememberActive(workspace, dir);
    },

    setShowAllCollections: async (on) => {
      try {
        set({ settings: await unwrap(commands.setShowAllCollections(on)) });
      } catch (e) {
        showError(e);
      }
    },

    reloadTree: async (dir) => {
      try {
        const tree = await unwrap(commands.getTree(dir));
        set((s) => ({ trees: { ...s.trees, [dir]: tree } }));
      } catch (e) {
        showError(e);
      }
    },
  };
});

/** The summary of the active collection, if any. */
export function useActiveCollection() {
  return useWorkspace((s) => s.workspace?.collections.find((c) => c.dir === s.activeCollectionDir));
}
