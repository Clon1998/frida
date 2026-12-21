import { create } from "zustand";
import type { ResolveReport } from "@/bindings";

/** Small bits of UI state shared between the header bar and the request editor. */
interface UiState {
  /** Whether the variables inspector panel is open. */
  inspectorOpen: boolean;
  /** Unresolved variables in the active request, for the badge on the inspector button. */
  unresolved: number;
  /** The active request's variable report, shown in the inspector drawer. */
  report: ResolveReport | null;
  setReport: (report: ResolveReport | null) => void;
  toggleInspector: () => void;
  setInspectorOpen: (open: boolean) => void;
  setUnresolved: (count: number) => void;
  /** Open dialogs and menus that keyboard shortcuts can open (PLAN.md §14). */
  quickOpen: boolean;
  shortcutsOpen: boolean;
  envPickerOpen: boolean;
  setQuickOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setEnvPickerOpen: (open: boolean) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  /** What the sidebar shows below the collection picker. */
  sidebarView: "tree" | "history" | "git";
  setSidebarView: (view: "tree" | "history" | "git") => void;
  /**
   * Which collections are expanded in the "all collections" view, by folder. Collections not
   * in here are collapsed, except the active one when the view opens (see `Sidebar`).
   */
  openCollections: Record<string, boolean>;
  setCollectionOpen: (dir: string, open: boolean) => void;
  /**
   * "Go to" a variable (PLAN.md M27): the row `name` to flash in the table of the editor with
   * `key` (see `editorKey` in `lib/varTargets.ts`); `at` makes each request a new one.
   */
  highlight: { key: string; name: string; at: number } | null;
  highlightRow: (key: string, name: string) => void;
}

export const useUi = create<UiState>((set) => ({
  inspectorOpen: false,
  unresolved: 0,
  report: null,
  setReport: (report) =>
    set({ report, unresolved: report?.vars.filter((v) => !v.resolved).length ?? 0 }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setUnresolved: (unresolved) => set({ unresolved }),
  quickOpen: false,
  shortcutsOpen: false,
  envPickerOpen: false,
  setQuickOpen: (quickOpen) => set({ quickOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setEnvPickerOpen: (envPickerOpen) => set({ envPickerOpen }),
  settingsOpen: false,
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  sidebarView: "tree",
  setSidebarView: (sidebarView) => set({ sidebarView }),
  openCollections: {},
  setCollectionOpen: (dir, open) =>
    set((s) => ({ openCollections: { ...s.openCollections, [dir]: open } })),
  highlight: null,
  highlightRow: (key, name) => set({ highlight: { key, name, at: Date.now() } }),
}));
