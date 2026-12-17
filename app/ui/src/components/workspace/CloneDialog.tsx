import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, GitBranch, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { commands } from "@/bindings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toApiError, unwrap } from "@/lib/api";
import { folderName } from "@/lib/workspaces";
import { useDialogs } from "@/stores/dialogs";
import { useWorkspace } from "@/stores/workspace";

/**
 * "Clone from git…" (PLAN.md M24): clones a repository into a new folder, then opens what is in
 * it. Git is per collection, so with a workspace open (the collection menu) the clone's
 * collections are added to it; a cloned workspace is only opened after asking. From the start
 * screen, a cloned workspace opens right away and collections get a new workspace.
 */
export function CloneDialog() {
  const isOpen = useDialogs((s) => s.cloneOpen);
  const close = useDialogs((s) => s.close);
  return (
    <Dialog open={isOpen} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted only while open, so every clone starts fresh. */}
        {isOpen && <CloneFlow onClose={close} />}
      </DialogContent>
    </Dialog>
  );
}

/** The folder that holds `dir` (`/a/b` → `/a`), for a default "clone into" folder. */
function parentOf(dir: string) {
  const index = Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\"));
  return index > 0 ? dir.slice(0, index) : "";
}

const joinPath = (parent: string, name: string) =>
  `${parent}${parent.includes("\\") && !parent.includes("/") ? "\\" : "/"}${name}`;

function CloneFlow({ onClose }: { onClose: () => void }) {
  const workspace = useWorkspace((s) => s.workspace);
  const recent = useWorkspace((s) => s.settings?.recentWorkspaces?.[0] ?? null);
  const [url, setUrl] = useState("");
  // Next to the open (or last) workspace: where repositories usually live.
  const [parent, setParent] = useState(() => {
    const near = workspace?.dir ?? recent;
    return near ? parentOf(near) : "";
  });
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Collections found in a clone while no workspace is open: one has to be created first. */
  const [orphans, setOrphans] = useState<{ dir: string; collections: string[] } | null>(null);
  /** A cloned workspace while another one is open: open it only if the user says so. */
  const [otherWorkspace, setOtherWorkspace] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void commands.gitRepoName(url).then((n) => current && setName(n));
    return () => {
      current = false;
    };
  }, [url]);

  const browse = async () => {
    const dir = await open({ directory: true, title: "Clone into this folder" });
    if (typeof dir === "string") setParent(dir);
  };

  const clone = async () => {
    setBusy(true);
    setError(null);
    try {
      const cloned = await unwrap(commands.gitClone(url.trim(), parent));
      const { content } = cloned;
      if (content.kind === "workspace" && workspace) {
        setOtherWorkspace(cloned.dir);
      } else if (content.kind === "workspace") {
        await useWorkspace.getState().openWorkspace(cloned.dir);
        toast.success(`Cloned and opened “${folderName(cloned.dir)}”`);
        onClose();
      } else if (content.kind === "collections" && workspace) {
        for (const dir of content.dirs) await useWorkspace.getState().addCollection(dir);
        toast.success(
          content.dirs.length === 1
            ? `Cloned and added “${folderName(content.dirs[0] ?? "")}”`
            : `Cloned and added ${content.dirs.length} collections`,
        );
        onClose();
      } else if (content.kind === "collections") {
        setOrphans({ dir: cloned.dir, collections: content.dirs });
      } else {
        setError(
          `Cloned into ${cloned.dir}, but it has no Frida workspace (frida-workspace.yaml) or collection (collection.yaml, up to two folders deep).`,
        );
      }
    } catch (e) {
      const err = toApiError(e);
      setError(err.hint ? `${err.message} ${err.hint}` : err.message);
    } finally {
      setBusy(false);
    }
  };

  if (orphans) return <NewWorkspaceStep {...orphans} onClose={onClose} />;
  if (otherWorkspace)
    return (
      <>
        <DialogHeader>
          <DialogTitle>The repository is a workspace</DialogTitle>
          <DialogDescription>
            Cloned into <span className="font-mono">{otherWorkspace}</span>. It has its own
            frida-workspace.yaml. Open it instead of “{workspace?.name}”? Your current workspace
            stays in the recent list.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Not now
          </Button>
          <Button
            onClick={() => void useWorkspace.getState().openWorkspace(otherWorkspace).then(onClose)}
          >
            Open workspace
          </Button>
        </DialogFooter>
      </>
    );

  const target = name && parent ? joinPath(parent, name) : null;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (target && !busy) void clone();
      }}
    >
      <DialogHeader>
        <DialogTitle>Clone from git</DialogTitle>
        <DialogDescription>
          Uses your SSH agent or git credential helper; Frida can&apos;t ask for a password.{" "}
          {workspace
            ? `The collections in the repository are added to “${workspace.name}”.`
            : "A workspace in the repository is opened; collections get a new workspace."}
        </DialogDescription>
      </DialogHeader>
      <label className="flex flex-col gap-1 text-sm">
        Repository URL
        <Input
          autoFocus
          className="h-8 font-mono text-xs"
          placeholder="git@github.com:team/api-collections.git"
          spellCheck={false}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setError(null);
          }}
        />
      </label>
      <div className="flex flex-col gap-1 text-sm">
        Clone into
        <div className="flex gap-2">
          <Input
            aria-label="Clone into"
            className="h-8 font-mono text-xs"
            placeholder="Choose a folder"
            spellCheck={false}
            value={parent}
            onChange={(e) => setParent(e.target.value)}
          />
          <Button type="button" size="sm" variant="outline" onClick={() => void browse()}>
            <FolderOpen /> Browse…
          </Button>
        </div>
        {target && (
          <p className="truncate text-xs text-muted-foreground" title={target}>
            New folder: <span className="font-mono">{target}</span>
          </p>
        )}
      </div>
      {error && <p className="text-xs break-words text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!target || busy}>
          {busy ? <Loader2 className="animate-spin" /> : <GitBranch />}
          {busy ? "Cloning…" : "Clone"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * The clone has collections but no workspace, and none is open: create one for them. Its
 * default place is the repository itself, so the team can commit the workspace file.
 */
function NewWorkspaceStep({
  dir,
  collections,
  onClose,
}: {
  dir: string;
  collections: string[];
  onClose: () => void;
}) {
  const [name, setName] = useState(folderName(dir));
  const [folder, setFolder] = useState(dir);
  const [busy, setBusy] = useState(false);

  const browse = async () => {
    const picked = await open({ directory: true, title: "Folder for the new workspace" });
    if (typeof picked === "string") setFolder(picked);
  };

  const create = async () => {
    setBusy(true);
    const ws = useWorkspace.getState();
    await ws.createWorkspace(folder, name.trim());
    // `createWorkspace` shows its own error; only go on when the workspace is open.
    if (useWorkspace.getState().workspace) {
      for (const c of collections) await ws.addCollection(c);
      toast.success(`Created “${name.trim()}” with ${collections.length} collection(s)`);
      onClose();
    }
    setBusy(false);
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && folder && !busy) void create();
      }}
    >
      <DialogHeader>
        <DialogTitle>Create a workspace for the clone</DialogTitle>
        <DialogDescription>
          The repository has {collections.length === 1 ? "a collection" : "collections"} but no
          workspace. Inside the repository, the workspace file can be committed for the team; choose
          another folder to keep it out of git.
        </DialogDescription>
      </DialogHeader>
      <ul className="max-h-32 overflow-auto rounded-md border px-3 py-1.5 font-mono text-xs text-muted-foreground">
        {collections.map((c) => (
          <li key={c} className="truncate" title={c}>
            {c}
          </li>
        ))}
      </ul>
      <label className="flex flex-col gap-1 text-sm">
        Workspace name
        <Input className="h-8" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="flex flex-col gap-1 text-sm">
        Workspace folder
        <div className="flex gap-2">
          <Input
            aria-label="Workspace folder"
            className="h-8 font-mono text-xs"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
          <Button type="button" size="sm" variant="outline" onClick={() => void browse()}>
            <FolderOpen /> Browse…
          </Button>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim() || !folder || busy}>
          {busy && <Loader2 className="animate-spin" />}
          Create workspace
        </Button>
      </DialogFooter>
    </form>
  );
}
