import { create } from "zustand";
import type { ImportKind } from "./workspace";

/**
 * App-wide dialogs that can be opened from several places (tree, tabs, editor). They are
 * mounted once in the app shell.
 */
/** Tabs of one collection, e.g. to close (the "all collections" tab bar can mix several). */
export interface TabGroup {
  dir: string;
  paths: string[];
}

interface DialogsState {
  /** "Copy as curl" for the request at `path`. */
  curlExport: { dir: string; path: string } | null;
  /** "New request from curl" in folder `parent` (`""` = collection root). */
  curlImport: { dir: string; parent: string } | null;
  /**
   * "Choose an AWS profile" for an environment with AWS secrets (PLAN.md §9.1), opened when a
   * send needs one; `then` retries the send.
   */
  awsProfile: {
    dir: string;
    environment: string;
    global: boolean;
    /** Set when a secret's account alias needs a profile, rather than the environment. */
    account?: string;
    then: () => void;
  } | null;
  openAwsProfile: (request: NonNullable<DialogsState["awsProfile"]>) => void;
  /**
   * "Import Frida archive…": `dir`/`parent` is where a folder or request archive goes (`dir`
   * `null` when no collection is open).
   */
  archiveImport: { dir: string | null; parent: string; file?: string } | null;
  /** `file`: an archive dropped onto the window, shown right away instead of asking for one. */
  openArchiveImport: (dir: string | null, parent: string, file?: string) => void;
  /**
   * "Import OpenAPI…" / "Import Bruno collection…". `source`: a file or folder dropped onto the
   * window, previewed right away.
   */
  collectionImport: { kind: ImportKind; source?: string } | null;
  openCollectionImport: (kind: ImportKind, source?: string) => void;
  /** "Clone from git…" (PLAN.md M24), from the start screen or the workspace menu. */
  cloneOpen: boolean;
  openClone: () => void;
  /** "Remove collection…": out of the workspace, optionally deleting its folder. */
  collectionRemoval: { dir: string; name: string } | null;
  openCollectionRemoval: (dir: string, name: string) => void;
  /** Tabs waiting for the "unsaved changes" question before they close (see closeTabsAsking). */
  closeTabs: { groups: TabGroup[] } | null;
  openCloseTabs: (groups: TabGroup[]) => void;
  /** Bumped after every send, so the history list refreshes. */
  historyVersion: number;
  openCurlExport: (dir: string, path: string) => void;
  openCurlImport: (dir: string, parent: string) => void;
  close: () => void;
  bumpHistory: () => void;
}

export const useDialogs = create<DialogsState>((set) => ({
  curlExport: null,
  curlImport: null,
  historyVersion: 0,
  awsProfile: null,
  closeTabs: null,
  cloneOpen: false,
  openClone: () => set({ cloneOpen: true }),
  archiveImport: null,
  openArchiveImport: (dir, parent, file) => set({ archiveImport: { dir, parent, file } }),
  collectionImport: null,
  openCollectionImport: (kind, source) => set({ collectionImport: { kind, source } }),
  openCloseTabs: (groups) => set({ closeTabs: { groups } }),
  collectionRemoval: null,
  openCollectionRemoval: (dir, name) => set({ collectionRemoval: { dir, name } }),
  openAwsProfile: (awsProfile) => set({ awsProfile }),
  openCurlExport: (dir, path) => set({ curlExport: { dir, path } }),
  openCurlImport: (dir, parent) => set({ curlImport: { dir, parent } }),
  close: () =>
    set({
      curlExport: null,
      curlImport: null,
      awsProfile: null,
      closeTabs: null,
      archiveImport: null,
      collectionImport: null,
      collectionRemoval: null,
      cloneOpen: false,
    }),
  bumpHistory: () => set((s) => ({ historyVersion: s.historyVersion + 1 })),
}));
