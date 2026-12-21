import { create } from "zustand";
import {
  type ApiError,
  commands,
  type Draft_Deserialize,
  type Draft_Serialize,
  type ResponseView,
} from "@/bindings";
import { showError, toApiError, unwrap } from "@/lib/api";
import { type CollectionModel, type FolderModel, fromRust, type RequestModel } from "@/lib/model";
import {
  inCollections,
  neighbourAfterClose,
  nextTabOrder,
  sortByRanks,
  splitTabKey,
  tabKey,
} from "@/lib/tabOrder";
import { isUnder } from "@/lib/tree";
import { useAws } from "./aws";
import { useDialogs } from "./dialogs";
import { envEditorDirty, useEnvs } from "./envs";
import { useWorkspace } from "./workspace";

/** Fields every tab has: the document as saved on disk and as edited. */
interface DocTab<Kind extends string, Doc> {
  kind: Kind;
  /** Collection-relative path: a request file, a folder, or `""` for the collection itself. */
  path: string;
  /** The document as last loaded from / saved to disk. */
  original: Doc;
  /** The document as currently edited. */
  draft: Doc;
  /** The file changed on disk while this tab had unsaved edits. */
  conflict: Doc | null;
}

export interface RequestTab extends DocTab<"request", RequestModel> {
  response: ResponseView | null;
  error: ApiError | null;
  /** Set while a send is in flight; used to cancel it. */
  requestId: string | null;
  /** When the send in flight started (`Date.now()`), for the elapsed time while waiting. */
  sentAt?: number;
  /** The user closed the response pane. The next send opens it again. */
  responseHidden?: boolean;
}

/**
 * Whether the response pane is shown: only once there is something to show (a send in
 * flight, a response or an error), and not after the user closed it.
 */
export const showsResponse = (tab: RequestTab) =>
  !tab.responseHidden && (tab.requestId !== null || tab.response !== null || tab.error !== null);
export type FolderTab = DocTab<"folder", FolderModel>;
export type CollectionTab = DocTab<"collection", CollectionModel>;

/** Path of the environment editor tab (not a file, so it can't clash with a real path). */
export const ENVIRONMENTS_TAB = "@environments";

/** The environment editor. It edits several files and tracks its own changes. */
export interface EnvironmentsTab {
  kind: "environments";
  path: typeof ENVIRONMENTS_TAB;
}

/** A history entry, opened read-only (PLAN.md §13). Path: `@history/<id>`. */
export interface HistoryTab {
  kind: "history";
  path: string;
  /** e.g. "GET Get order", shown on the tab. */
  title: string;
}

export const HISTORY_TAB_PREFIX = "@history/";

/**
 * The collection runner (PLAN.md M11) for a folder: `@runner/<folder path>`, and `@runner/`
 * for the whole collection.
 */
export interface RunnerTab {
  kind: "runner";
  path: string;
  /** The folder that is run (`""`: the whole collection). */
  folder: string;
  /** e.g. "Run Orders", shown on the tab. */
  title: string;
}

export const RUNNER_TAB_PREFIX = "@runner/";

/** The runner tab path for `folder` (`""`: the whole collection). */
export const runnerTabPath = (folder: string) => `${RUNNER_TAB_PREFIX}${folder}`;

/** Path of the git changes tab (one per collection): changed files and the selected diff. */
export const GIT_TAB = "@git";

/** The git changes tab (PLAN.md M12). The selected file lives in the git store. */
export interface GitTab {
  kind: "git";
  path: typeof GIT_TAB;
}

/** A tab backed by one file, with a saved and an edited version. */
export type DocumentTab = RequestTab | FolderTab | CollectionTab;

/** A tab shows a request, a folder's or the collection's settings, or the environments. */
export type Tab = DocumentTab | EnvironmentsTab | HistoryTab | RunnerTab | GitTab;
export type TabKind = Tab["kind"];
type DocKind = DocumentTab["kind"];

export interface CollectionTabs {
  tabs: Tab[];
  active: string | null;
  /** Folders expanded in the sidebar tree (persisted together with the tabs). */
  expanded: string[];
  /**
   * The preview tab (italic), like Bruno and VS Code: opened by a single click, replaced by the
   * next single click and closed when another tab is activated. Editing or double-clicking it
   * makes it a normal tab.
   */
  preview?: string | null;
  /**
   * The tabs saved in the last session were restored. Until then this collection's tab state
   * must not be persisted: it would overwrite the saved tabs and unsaved drafts with nothing.
   */
  restored?: boolean;
  /**
   * The collection's id (from `collection.yaml`), set by `restore`. Tabs are saved under it,
   * also after switching to another workspace, which no longer lists this collection.
   */
  id?: string;
  /**
   * Tabs closed by the user, most recent last, for "Reopen closed tab" (⌘⇧T). They keep their
   * unsaved edits and response. Kept for the session only.
   */
  closed?: Tab[];
}

/** How many closed tabs "Reopen closed tab" remembers per collection. */
const MAX_CLOSED = 20;

/** `c.closed` plus the tabs just closed, newest last, capped at {@link MAX_CLOSED}. */
const rememberClosed = (c: CollectionTabs, tabs: Tab[]) =>
  [...(c.closed ?? []), ...tabs].slice(-MAX_CLOSED);

interface TabsState {
  /** Tab sets by collection folder: each collection has its own tabs (PLAN.md §14). */
  byCollection: Record<string, CollectionTabs>;
  /**
   * Every open tab of every collection ({@link tabKey}), in tab bar order. The "all
   * collections" view shows one tab bar for all of them in this order (PLAN.md M25).
   */
  order: string[];
  /** Saved positions in {@link order} from the last session, by tab key, until reopened. */
  ranks: Record<string, number>;
  /** Shows tab `path` of collection `dir`, selecting that collection if it isn't already. */
  showTab: (dir: string, path: string) => void;

  /**
   * Opens (or focuses) the tab for `path`. The kind follows from the path, see {@link kindOf}.
   * With `preview`, it opens as the preview tab (see {@link CollectionTabs.preview}).
   */
  openTab: (dir: string, path: string, options?: { preview?: boolean }) => Promise<void>;
  /** Turns the preview tab at `path` into a normal tab. */
  pin: (dir: string, path: string) => void;
  closeTab: (dir: string, path: string) => void;
  /**
   * Opens the most recently closed tab again (⌘⇧T), with its unsaved edits. A file that changed
   * on disk meanwhile is reloaded, or flagged as a conflict if the tab had edits.
   */
  reopenClosed: (dir: string) => Promise<void>;
  /** Closes several tabs at once (close others / to the right / saved / all). */
  closeTabs: (dir: string, paths: string[]) => void;
  /**
   * A request, folder or the collection (`""`) at `path` was renamed to `name` on disk: update
   * the open tab's saved and edited name, so the change isn't mistaken for an external edit.
   */
  applyRename: (dir: string, path: string, name: string) => void;
  /** Throws away unsaved edits of a tab. */
  revert: (dir: string, path: string) => void;
  setActive: (dir: string, path: string) => void;
  /** Edits a tab's draft. `T` says which kind of tab the caller expects. */
  updateDraft: <T extends DocumentTab>(
    dir: string,
    path: string,
    update: (draft: T["draft"]) => T["draft"],
  ) => void;
  save: (dir: string, path: string) => Promise<void>;
  send: (dir: string, path: string) => Promise<void>;
  cancel: (dir: string, path: string) => Promise<void>;
  /** Closes or reopens the response pane of a request tab. */
  setResponseHidden: (dir: string, path: string, hidden: boolean) => void;
  /** Restores the open tabs of a collection from local state. */
  restore: (dir: string, collectionId: string) => Promise<void>;
  /** A request or folder moved from `from` to `to`: update matching tab paths. */
  renamePaths: (dir: string, from: string, to: string) => void;
  /** A request or folder was deleted: close its tabs. */
  removePaths: (dir: string, path: string) => void;
  /** Files changed on disk: reload clean tabs, flag conflicts on dirty ones. */
  syncFromDisk: (dir: string) => Promise<void>;
  /** Keep my edits after a conflict, or take the version from disk. */
  resolveConflict: (dir: string, path: string, keep: "mine" | "disk") => void;
  toggleExpanded: (dir: string, folder: string, expanded?: boolean) => void;
  /** The collection was removed from the workspace: drop its tabs (nothing is saved). */
  forgetCollection: (dir: string) => void;
}

const EMPTY: CollectionTabs = { tabs: [], active: null, expanded: [], preview: null };

/** The "all collections" view is on: one tab bar for every collection (PLAN.md M25). */
export const sharedTabs = () => useWorkspace.getState().settings?.showAllCollections === true;

/**
 * The tab bar order shared by all collections, limited to the open workspace's collections
 * (tabs of other workspaces stay in memory but aren't shown, see {@link inCollections}).
 */
export const workspaceOrder = (order: string[]) =>
  inCollections(order, useWorkspace.getState().workspace?.collections.map((c) => c.dir) ?? []);

/**
 * Makes `path` the active tab. An untouched preview tab is closed when another tab becomes
 * active, so browsing the sidebar doesn't pile up tabs.
 */
function activate(c: CollectionTabs, path: string | null): CollectionTabs {
  const preview = c.preview ?? null;
  if (preview === null || preview === path) return { ...c, active: path };
  const previewTab = c.tabs.find((t) => t.path === preview);
  if (previewTab && isDirty(previewTab)) return { ...c, active: path, preview: null };
  return { ...c, tabs: c.tabs.filter((t) => t.path !== preview), active: path, preview: null };
}

/**
 * The kind of tab for a path: `""` is the collection, `*.yaml` a request, anything else a
 * folder. Deriving it from the path keeps the persisted tab list a plain list of paths.
 */
export function kindOf(path: string): TabKind {
  if (path === ENVIRONMENTS_TAB) return "environments";
  if (path === GIT_TAB) return "git";
  if (path.startsWith(HISTORY_TAB_PREFIX)) return "history";
  if (path.startsWith(RUNNER_TAB_PREFIX)) return "runner";
  if (path === "") return "collection";
  return path.endsWith(".yaml") ? "request" : "folder";
}

export const isDocument = (tab: Tab): tab is DocumentTab =>
  tab.kind !== "environments" &&
  tab.kind !== "history" &&
  tab.kind !== "runner" &&
  tab.kind !== "git";

/** Unsaved changes: a document's draft differs, or the environment editor has edits. */
export const isDirty = (tab: Tab) =>
  tab.kind === "environments"
    ? envEditorDirty(useEnvs.getState())
    : isDocument(tab) && !same(tab.draft, tab.original);

/** The name shown on the tab and in the header. */
export const tabTitle = (tab: Tab) => {
  switch (tab.kind) {
    case "environments":
      return "Environments";
    case "git":
      return "Changes";
    case "history":
    case "runner":
      return tab.title;
    default:
      return tab.draft.name;
  }
};

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The unsaved edits of open tabs, persisted so they survive closing the app (PLAN.md M23). The
 * environment editor isn't included: its drafts can hold secret values.
 */
export function unsavedDrafts(tabs: Tab[]): Draft_Deserialize[] {
  return tabs.filter(isDocument).flatMap((tab): Draft_Deserialize[] => {
    if (!isDirty(tab)) return [];
    switch (tab.kind) {
      case "request":
        return [{ kind: "request", path: tab.path, original: tab.original, draft: tab.draft }];
      case "folder":
        return [{ kind: "folder", path: tab.path, original: tab.original, draft: tab.draft }];
      case "collection":
        return [{ kind: "collection", original: tab.original, draft: tab.draft }];
    }
  });
}

/**
 * Puts an unsaved draft from the last session into a tab just read from disk. If the file
 * changed since the draft was made (git pull, another editor), the tab shows the conflict banner,
 * the same as for a change while the app runs.
 */
function withSavedDraft(tab: DocumentTab, saved: Draft_Serialize): DocumentTab {
  const disk = tab.original;
  const original = fromRust(saved.original);
  const draft = fromRust(saved.draft);
  if (same(draft, disk)) return tab; // the file already has these edits
  if (same(original, disk)) return { ...tab, draft } as DocumentTab;
  return { ...tab, original, draft, conflict: disk } as DocumentTab;
}

/** Reads the document a tab shows from disk. */
async function readDoc(dir: string, kind: DocKind, path: string): Promise<DocumentTab["draft"]> {
  switch (kind) {
    case "request":
      return fromRust(await unwrap(commands.readRequest(dir, path)));
    case "folder":
      return fromRust(await unwrap(commands.readFolder(dir, path)));
    case "collection":
      return fromRust(await unwrap(commands.readCollection(dir)));
  }
}

async function writeDoc(dir: string, tab: DocumentTab) {
  switch (tab.kind) {
    case "request":
      return unwrap(commands.saveRequest(dir, tab.path, tab.draft));
    case "folder":
      return unwrap(commands.saveFolder(dir, tab.path, tab.draft));
    case "collection":
      return unwrap(commands.saveCollection(dir, tab.draft));
  }
}

function newTab(kind: DocKind, path: string, doc: DocumentTab["draft"]): Tab {
  // The casts are safe: `doc` was read for exactly this `kind` by `readDoc`.
  switch (kind) {
    case "request": {
      const request = doc as RequestModel;
      return {
        kind,
        path,
        original: request,
        draft: request,
        conflict: null,
        response: null,
        error: null,
        requestId: null,
      };
    }
    case "folder":
      return {
        kind,
        path,
        original: doc as FolderModel,
        draft: doc as FolderModel,
        conflict: null,
      };
    case "collection":
      return {
        kind,
        path,
        original: doc as CollectionModel,
        draft: doc as CollectionModel,
        conflict: null,
      };
  }
}

export const useTabs = create<TabsState>((set, get) => {
  const tabsOf = (dir: string) => get().byCollection[dir] ?? EMPTY;
  const findTab = (dir: string, path: string) => tabsOf(dir).tabs.find((t) => t.path === path);

  /** The only place tabs change, so the order across collections stays in step. */
  const setCollection = (dir: string, update: (c: CollectionTabs) => CollectionTabs) =>
    set((s) => {
      const before = s.byCollection[dir] ?? EMPTY;
      const after = update(before);
      const paths = (c: CollectionTabs) => c.tabs.map((t) => t.path);
      return {
        byCollection: { ...s.byCollection, [dir]: after },
        order:
          before.tabs === after.tabs
            ? s.order
            : nextTabOrder(s.order, dir, paths(before), paths(after)),
      };
    });

  /**
   * Runs `close` (closing `paths` of `dir`). With one tab bar for all collections, closing the
   * active tab shows its neighbour in that bar, which may belong to another collection.
   */
  const closeShowingNeighbour = (dir: string, paths: string[], close: () => void) => {
    const before = workspaceOrder(get().order);
    const active = tabsOf(dir).active;
    const wasActive =
      useWorkspace.getState().activeCollectionDir === dir &&
      active !== null &&
      paths.includes(active);
    close();
    if (!wasActive || !sharedTabs()) return;
    const next = neighbourAfterClose(
      before,
      workspaceOrder(get().order),
      paths.map((p) => tabKey(dir, p)),
    );
    if (next) {
      const target = splitTabKey(next);
      get().showTab(target.dir, target.path);
    }
  };

  /** Updates the document tab at `path` (the environments tab has no document). */
  const updateTab = (dir: string, path: string, update: (tab: DocumentTab) => DocumentTab) =>
    setCollection(dir, (c) => ({
      ...c,
      tabs: c.tabs.map((t) => (t.path === path && isDocument(t) ? update(t) : t)),
    }));

  const updateRequestTab = (dir: string, path: string, update: (tab: RequestTab) => RequestTab) =>
    updateTab(dir, path, (t) => (t.kind === "request" ? update(t) : t));

  /** Puts a freshly read document into a tab as both original and draft. */
  const withDoc = (tab: DocumentTab, doc: DocumentTab["draft"]): DocumentTab =>
    ({ ...tab, original: doc, draft: doc, conflict: null }) as DocumentTab;

  /** Creates the tab for `path`, reading its document from disk if it has one. */
  const loadTab = async (dir: string, path: string): Promise<Tab> => {
    const kind = kindOf(path);
    if (kind === "environments") return { kind, path: ENVIRONMENTS_TAB };
    if (kind === "git") return { kind, path: GIT_TAB };
    if (kind === "history") {
      const id = Number(path.slice(HISTORY_TAB_PREFIX.length));
      const entry = await unwrap(commands.getHistoryEntry(id));
      return { kind, path, title: `${entry.summary.method} ${entry.summary.requestName}` };
    }
    if (kind === "runner") {
      const folder = path.slice(RUNNER_TAB_PREFIX.length);
      const name = folder
        ? (await unwrap(commands.readFolder(dir, folder))).name
        : (useWorkspace.getState().workspace?.collections.find((c) => c.dir === dir)?.name ??
          "collection");
      return { kind, path, folder, title: `Run ${name}` };
    }
    return newTab(kind, path, await readDoc(dir, kind, path));
  };

  return {
    byCollection: {},
    order: [],
    ranks: {},

    showTab: (dir, path) => {
      const workspace = useWorkspace.getState();
      if (workspace.activeCollectionDir !== dir) workspace.setActiveCollection(dir);
      setCollection(dir, (c) => activate(c, path));
    },

    openTab: async (dir, path, options) => {
      const preview = options?.preview === true;
      if (findTab(dir, path)) {
        get().setActive(dir, path);
        if (!preview) get().pin(dir, path);
        return;
      }
      try {
        const tab = await loadTab(dir, path);
        setCollection(dir, (c) => {
          const old = c.preview ?? null;
          const oldTab = c.tabs.find((t) => t.path === old);
          if (preview && old !== null && oldTab && !isDirty(oldTab)) {
            // The new preview takes the old preview's place in the tab bar.
            const tabs = c.tabs.map((t) => (t.path === old ? tab : t));
            return { ...c, tabs, active: path, preview: path };
          }
          const opened = activate({ ...c, tabs: [...c.tabs, tab] }, path);
          return { ...opened, preview: preview ? path : (opened.preview ?? null) };
        });
        // One tab bar: one preview tab in it, not one per collection.
        if (preview && sharedTabs()) {
          for (const [other, c] of Object.entries(get().byCollection)) {
            if (other === dir || !c.preview) continue;
            const old = c.tabs.find((t) => t.path === c.preview);
            if (old && isDirty(old)) continue;
            setCollection(other, (c) => ({
              ...c,
              tabs: c.tabs.filter((t) => t.path !== c.preview),
              active: c.active === c.preview ? (c.tabs[0]?.path ?? null) : c.active,
              preview: null,
            }));
          }
        }
      } catch (e) {
        showError(e);
      }
    },

    pin: (dir, path) =>
      setCollection(dir, (c) => (c.preview === path ? { ...c, preview: null } : c)),

    closeTab: (dir, path) =>
      closeShowingNeighbour(dir, [path], () =>
        setCollection(dir, (c) => {
          const index = c.tabs.findIndex((t) => t.path === path);
          const tabs = c.tabs.filter((t) => t.path !== path);
          let active = c.active;
          if (active === path) {
            // Activate the neighbour, like browsers do.
            active = tabs[Math.min(index, tabs.length - 1)]?.path ?? null;
          }
          const preview = c.preview === path ? null : (c.preview ?? null);
          const closed = rememberClosed(c, c.tabs.slice(index, index + 1));
          return { ...c, tabs, active, preview, closed };
        }),
      ),

    reopenClosed: async (dir) => {
      const c = tabsOf(dir);
      const tab = c.closed?.at(-1);
      if (!tab) return;
      setCollection(dir, (c) => ({ ...c, closed: c.closed?.slice(0, -1) }));
      if (findTab(dir, tab.path)) {
        get().setActive(dir, tab.path);
        return;
      }
      let reopened: Tab = tab;
      if (isDocument(tab)) {
        let disk: DocumentTab["draft"];
        try {
          disk = await readDoc(dir, tab.kind, tab.path);
        } catch {
          // Deleted (or broken) since: try the one closed before it.
          return get().reopenClosed(dir);
        }
        let doc: DocumentTab = tab;
        if (!same(disk, tab.original)) {
          doc = isDirty(tab) ? ({ ...tab, conflict: disk } as DocumentTab) : withDoc(tab, disk);
        }
        // A send that was running when the tab closed finished without it.
        reopened = doc.kind === "request" ? { ...doc, requestId: null, sentAt: undefined } : doc;
      }
      setCollection(dir, (c) => activate({ ...c, tabs: [...c.tabs, reopened] }, tab.path));
    },

    closeTabs: (dir, paths) => {
      // Closing the environment editor discards its unsaved edits (after the confirmation).
      if (paths.includes(ENVIRONMENTS_TAB)) useEnvs.getState().clearEditorDrafts();
      closeShowingNeighbour(dir, paths, () =>
        setCollection(dir, (c) => {
          const closing = new Set(paths);
          const tabs = c.tabs.filter((t) => !closing.has(t.path));
          // Keep the active tab if it survives; otherwise pick the nearest remaining one.
          let active = c.active;
          if (active !== null && closing.has(active)) {
            const index = c.tabs.findIndex((t) => t.path === active);
            const after = c.tabs.slice(index).find((t) => !closing.has(t.path));
            const before = c.tabs
              .slice(0, index)
              .reverse()
              .find((t) => !closing.has(t.path));
            active = (after ?? before)?.path ?? null;
          }
          const preview = c.preview && closing.has(c.preview) ? null : (c.preview ?? null);
          const closed = rememberClosed(
            c,
            c.tabs.filter((t) => closing.has(t.path)),
          );
          return { ...c, tabs, active, preview, closed };
        }),
      );
    },

    applyRename: (dir, path, name) =>
      updateTab(
        dir,
        path,
        (t) =>
          ({
            ...t,
            original: { ...t.original, name },
            draft: { ...t.draft, name },
          }) as DocumentTab,
      ),

    revert: (dir, path) =>
      updateTab(dir, path, (t) => ({ ...t, draft: t.original, conflict: null }) as DocumentTab),

    setActive: (dir, path) => setCollection(dir, (c) => activate(c, path)),

    updateDraft: (dir, path, update) => {
      const before = findTab(dir, path);
      // `as never`: the caller chose `T` to match the tab at `path`; TS can't check that link.
      updateTab(dir, path, (t) => ({ ...t, draft: update(t.draft as never) }) as DocumentTab);
      const after = findTab(dir, path);
      // A real edit keeps a preview tab open; a no-op update (same content) must not.
      if (
        before &&
        after &&
        isDocument(before) &&
        isDocument(after) &&
        !same(before.draft, after.draft)
      ) {
        get().pin(dir, path);
      }
    },

    save: async (dir, path) => {
      const tab = findTab(dir, path);
      if (!tab || !isDocument(tab)) return;
      try {
        await writeDoc(dir, tab);
        // A renamed request or folder (renamed in its tab, saved with it) also gets a matching
        // file name; open tabs follow the new path.
        let savedPath = path;
        if (tab.kind !== "collection" && tab.draft.name !== tab.original.name) {
          savedPath = await unwrap(commands.renameItem(dir, path, tab.draft.name));
          get().renamePaths(dir, path, savedPath);
          await useWorkspace.getState().reloadTree(dir);
        }
        // Read back what was written (e.g. the method is normalized to upper case).
        const saved = await readDoc(dir, tab.kind, savedPath);
        updateTab(dir, savedPath, (t) => withDoc(t, saved));
        // The collection name is shown in the sidebar, which reads it from the workspace overview.
        if (tab.kind === "collection") await useWorkspace.getState().reloadWorkspace();
      } catch (e) {
        showError(e);
      }
    },

    send: async (dir, path) => {
      const tab = findTab(dir, path);
      if (tab?.kind !== "request" || tab.requestId) return;
      const requestId = crypto.randomUUID();
      // Sending always shows the response pane, also after it was closed.
      updateRequestTab(dir, path, (t) => ({
        ...t,
        requestId,
        sentAt: Date.now(),
        error: null,
        responseHidden: false,
      }));
      try {
        const response = await unwrap(commands.sendRequest(requestId, dir, path, tab.draft));
        updateRequestTab(dir, path, (t) => ({ ...t, response, error: null, requestId: null }));
      } catch (e) {
        const error = toApiError(e);
        updateRequestTab(dir, path, (t) => ({ ...t, response: null, error, requestId: null }));
        // First use of an environment (or an account alias) with AWS secrets: ask for the
        // profile, then send again.
        const aws = error.aws;
        // An expired session also shows "Log in to AWS" in the header.
        if (aws?.loginProfile) useAws.getState().markLoginNeeded(aws.loginProfile);
        if (
          aws &&
          (error.code === "aws_profile_required" ||
            (error.code === "aws_account_required" && aws.account))
        ) {
          useDialogs.getState().openAwsProfile({
            dir,
            environment: aws.environment,
            global: aws.global ?? false,
            account: aws.account ?? undefined,
            then: () => void get().send(dir, path),
          });
        }
      }
      // A history entry was written; let the history list refresh.
      useDialogs.getState().bumpHistory();
    },

    cancel: async (dir, path) => {
      const tab = findTab(dir, path);
      if (tab?.kind === "request" && tab.requestId) await commands.cancelRequest(tab.requestId);
    },

    setResponseHidden: (dir, path, hidden) =>
      updateRequestTab(dir, path, (t) => ({ ...t, responseHidden: hidden })),

    restore: async (dir, collectionId) => {
      if (get().byCollection[dir]?.restored) return; // already open in this session
      try {
        const [state, drafts] = await Promise.all([
          unwrap(commands.getCollectionState(collectionId)).then(fromRust),
          unwrap(commands.getDrafts(collectionId)),
        ]);
        const tabs: Tab[] = [];
        for (const path of state.openTabs) {
          // Files may have been deleted since; skip those quietly (with their drafts).
          try {
            const tab = await loadTab(dir, path);
            const draft = drafts.find((d) => (d.path ?? "") === path && d.kind === tab.kind);
            tabs.push(isDocument(tab) && draft ? withSavedDraft(tab, draft) : tab);
          } catch {
            // skip
          }
        }
        const active = tabs.some((t) => t.path === state.activeTab)
          ? state.activeTab
          : (tabs[0]?.path ?? null);
        setCollection(dir, () => ({
          tabs,
          active,
          expanded: state.expandedFolders,
          preview: null,
          restored: true,
          id: collectionId,
        }));
        // Their places in the tab bar shared by all collections (PLAN.md M25).
        const saved = Object.fromEntries(
          state.openTabs.flatMap((path, i) => {
            const rank = state.tabRanks?.[i];
            return rank === undefined ? [] : [[tabKey(dir, path), rank]];
          }),
        );
        set((s) => {
          const ranks = { ...s.ranks, ...saved };
          return { ranks, order: sortByRanks(s.order, ranks) };
        });
      } catch (e) {
        showError(e);
      }
    },

    renamePaths: (dir, from, to) =>
      setCollection(dir, (c) => {
        const rename = (p: string) => (isUnder(p, from) ? to + p.slice(from.length) : p);
        return {
          ...c,
          tabs: c.tabs.map((t) => (isDocument(t) ? { ...t, path: rename(t.path) } : t)),
          active: c.active !== null ? rename(c.active) : null,
          expanded: c.expanded.map(rename),
          preview: c.preview ? rename(c.preview) : null,
          closed: c.closed?.map((t) => (isDocument(t) ? { ...t, path: rename(t.path) } : t)),
        };
      }),

    removePaths: (dir, path) => {
      for (const tab of tabsOf(dir).tabs.filter(
        (t) => t.kind !== "collection" && isUnder(t.path, path),
      )) {
        get().closeTab(dir, tab.path);
      }
      // Deleted files can't be reopened.
      const gone = (t: Tab) => isDocument(t) && t.kind !== "collection" && isUnder(t.path, path);
      setCollection(dir, (c) => ({ ...c, closed: c.closed?.filter((t) => !gone(t)) }));
    },

    syncFromDisk: async (dir) => {
      for (const tab of tabsOf(dir).tabs.filter(isDocument)) {
        let disk: DocumentTab["draft"];
        try {
          disk = await readDoc(dir, tab.kind, tab.path);
        } catch {
          continue; // deleted or broken: leave the tab as is
        }
        if (same(disk, tab.original)) continue; // our own save, or no real change
        updateTab(dir, tab.path, (t) =>
          isDirty(t) ? ({ ...t, conflict: disk } as DocumentTab) : withDoc(t, disk),
        );
      }
    },

    resolveConflict: (dir, path, keep) =>
      updateTab(dir, path, (t) => {
        if (!t.conflict) return t;
        return keep === "disk"
          ? withDoc(t, t.conflict)
          : // Keep my edits; the disk version becomes the new baseline, so saving overwrites it.
            ({ ...t, original: t.conflict, conflict: null } as DocumentTab);
      }),

    forgetCollection: (dir) =>
      set((s) => {
        const byCollection = Object.fromEntries(
          Object.entries(s.byCollection).filter(([d]) => d !== dir),
        );
        return { byCollection, order: inCollections(s.order, Object.keys(byCollection)) };
      }),

    toggleExpanded: (dir, folder, expanded) =>
      setCollection(dir, (c) => {
        const isOpen = c.expanded.includes(folder);
        const open = expanded ?? !isOpen;
        if (open === isOpen) return c;
        return {
          ...c,
          expanded: open ? [...c.expanded, folder] : c.expanded.filter((f) => f !== folder),
        };
      }),
  };
});
