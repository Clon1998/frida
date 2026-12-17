import { Folder, GitCompare, History, Layers, Play, Settings, X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { methodColor } from "@/lib/methods";
import * as actions from "@/stores/actions";
import { useDialogs } from "@/stores/dialogs";
import { useEnvs } from "@/stores/envs";
import { splitTabKey, tabKey } from "@/lib/tabOrder";
import { isDirty, type Tab, tabTitle, useTabs } from "@/stores/tabs";
import { useWorkspace } from "@/stores/workspace";
import { cn } from "cn";

/** A tab and the collection it belongs to. */
interface Entry {
  dir: string;
  tab: Tab;
  key: string;
}

/** Entries grouped by collection, for closing them (each collection closes its own tabs). */
function groupsOf(entries: Entry[]) {
  const groups = new Map<string, string[]>();
  for (const { dir, tab } of entries) groups.set(dir, [...(groups.get(dir) ?? []), tab.path]);
  return [...groups].map(([dir, paths]) => ({ dir, paths }));
}

/**
 * The tab bar. Normally it holds the tabs of the active collection (`dir`); in the "all
 * collections" view it holds the tabs of every collection, in the order they were opened
 * (PLAN.md M25), and clicking a tab of another collection selects that collection. Middle-click
 * closes a tab; right-click offers the usual tab operations (close others, to the right, saved,
 * all, duplicate, revert, ...), like Bruno.
 */
export function TabBar({ dir }: { dir: string }) {
  const shared = useWorkspace((s) => s.settings?.showAllCollections === true);
  const collections = useWorkspace((s) => s.workspace?.collections);
  const byCollection = useTabs((s) => s.byCollection);
  const order = useTabs((s) => s.order);
  // Re-render when the environment editor's unsaved state changes (its dot reads the store).
  useEnvs((s) => s.editorDrafts);
  const pin = useTabs((s) => s.pin);
  const showTab = useTabs((s) => s.showTab);
  const closeTabs = useTabs((s) => s.closeTabs);
  const save = useTabs((s) => s.save);
  const revert = useTabs((s) => s.revert);
  const reopenClosed = useTabs((s) => s.reopenClosed);
  const hasClosed = (byCollection[dir]?.closed?.length ?? 0) > 0;
  const openCurlExport = useDialogs((s) => s.openCurlExport);
  const barRef = useRef<HTMLDivElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const entry = (d: string, path: string) => {
      const tab = byCollection[d]?.tabs.find((t) => t.path === path);
      return tab ? [{ dir: d, tab, key: tabKey(d, path) }] : [];
    };
    return shared
      ? order.flatMap((key) => {
          const { dir: d, path } = splitTabKey(key);
          return entry(d, path);
        })
      : (byCollection[dir]?.tabs ?? []).flatMap((t) => entry(dir, t.path));
  }, [shared, order, byCollection, dir]);
  const activePath = byCollection[dir]?.active ?? null;
  const active = activePath === null ? null : tabKey(dir, activePath);
  // The collection's name on each tab, once tabs of several collections are in the bar.
  const mixed = new Set(entries.map((e) => e.dir)).size > 1;
  const collectionName = (d: string) => collections?.find((c) => c.dir === d)?.name ?? "";

  // Keep the active tab visible when it changes (e.g. opened from the sidebar).
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || active === null) return;
    const el = [...bar.querySelectorAll<HTMLElement>("[data-tab-key]")].find(
      (node) => node.dataset.tabKey === active,
    );
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, entries.length]);

  const requestClose = (list: Entry[]) => actions.closeTabGroupsAsking(groupsOf(list));

  if (entries.length === 0) return null;

  return (
    <>
      <div
        ref={barRef}
        onWheel={(e) => {
          // A normal mouse wheel scrolls vertically; turn that into sideways scrolling here.
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
        // No visible scrollbar (Windows draws a thick one): the wheel scrolls sideways and the
        // active tab is scrolled into view.
        className="flex h-9 shrink-0 items-end overflow-x-auto overflow-y-hidden border-b bg-muted/30 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {entries.map((entry, index) => {
          const { tab } = entry;
          const isActive = entry.key === active;
          const isPreview = byCollection[entry.dir]?.preview === tab.path;
          return (
            <ContextMenu key={entry.key}>
              <ContextMenuTrigger asChild>
                <div
                  title={mixed ? `${collectionName(entry.dir)}: ${tab.path}` : tab.path}
                  data-tab-path={tab.path}
                  data-tab-key={entry.key}
                  data-active={isActive || undefined}
                  onClick={() => showTab(entry.dir, tab.path)}
                  onDoubleClick={() => pin(entry.dir, tab.path)}
                  // Middle-click closes. Not `onAuxClick`: on Windows a middle press on a
                  // scrollable strip starts autoscroll and the click never arrives, and WebKit
                  // fires it unreliably. Preventing the press stops autoscroll; the release closes.
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onMouseUp={(e) => {
                    if (e.button === 1) requestClose([entry]);
                  }}
                  className={cn(
                    // Fixed minimum width: tabs never shrink; the bar scrolls instead.
                    "group flex h-full w-auto max-w-56 min-w-36 shrink-0 cursor-default items-center gap-1.5 border-r px-3 text-sm select-none",
                    isActive ? "bg-background" : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  <TabIcon tab={tab} />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span
                      className={cn("truncate", isPreview && "italic")}
                      title={
                        isPreview ? "Preview: double-click or edit to keep it open" : undefined
                      }
                    >
                      {tabTitle(tab)}
                    </span>
                    {mixed && (
                      <span className="truncate text-[10px] text-muted-foreground">
                        {collectionName(entry.dir)}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label="Close tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      requestClose([entry]);
                    }}
                    className="ml-auto flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted"
                  >
                    {/* Unsaved tabs show a dot that turns into the close button on hover. */}
                    {isDirty(tab) ? (
                      <>
                        <span className="size-2 rounded-full bg-foreground group-hover:hidden" />
                        <X className="hidden size-3 group-hover:block" />
                      </>
                    ) : (
                      <X className="size-3 opacity-0 group-hover:opacity-100" />
                    )}
                  </button>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-56">
                <ContextMenuItem
                  disabled={!isDirty(tab)}
                  onSelect={() => void save(entry.dir, tab.path)}
                >
                  Save <ContextMenuShortcut>⌘S</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={!isDirty(tab)}
                  onSelect={() => revert(entry.dir, tab.path)}
                >
                  Revert changes
                </ContextMenuItem>
                {tab.kind === "request" && (
                  <ContextMenuItem onSelect={() => openCurlExport(entry.dir, tab.path)}>
                    Copy as curl
                  </ContextMenuItem>
                )}
                {tab.kind === "request" && (
                  <ContextMenuItem
                    onSelect={() => void actions.duplicateRequest(entry.dir, tab.path)}
                  >
                    Duplicate request
                  </ContextMenuItem>
                )}
                {(tab.kind === "request" || tab.kind === "folder") && (
                  <ContextMenuItem onSelect={() => void actions.revealItem(entry.dir, tab.path)}>
                    Reveal in file manager
                  </ContextMenuItem>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => requestClose([entry])}>
                  Close <ContextMenuShortcut>⌘W</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={entries.length === 1}
                  onSelect={() => requestClose(entries.filter((e) => e.key !== entry.key))}
                >
                  Close others
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={index === 0}
                  onSelect={() => requestClose(entries.slice(0, index))}
                >
                  Close to the left
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={index === entries.length - 1}
                  onSelect={() => requestClose(entries.slice(index + 1))}
                >
                  Close to the right
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={!entries.some((e) => !isDirty(e.tab))}
                  onSelect={() => {
                    for (const g of groupsOf(entries.filter((e) => !isDirty(e.tab))))
                      closeTabs(g.dir, g.paths);
                  }}
                >
                  Close saved
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => requestClose(entries)}>Close all</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={!hasClosed} onSelect={() => void reopenClosed(dir)}>
                  Reopen closed tab <ContextMenuShortcut>⇧⌘T</ContextMenuShortcut>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </>
  );
}

/** Method for requests, a folder icon for folders, a gear for the collection settings. */
function TabIcon({ tab }: { tab: Tab }) {
  switch (tab.kind) {
    case "request":
      return (
        <span className={cn("font-mono text-[10px] font-semibold", methodColor(tab.draft.method))}>
          {tab.draft.method}
        </span>
      );
    case "folder":
      return <Folder className="size-3.5 shrink-0" />;
    case "collection":
      return <Settings className="size-3.5 shrink-0" />;
    case "environments":
      return <Layers className="size-3.5 shrink-0" />;
    case "history":
      return <History className="size-3.5 shrink-0" />;
    case "runner":
      return <Play className="size-3.5 shrink-0" />;
    case "git":
      return <GitCompare className="size-3.5 shrink-0" />;
  }
}
