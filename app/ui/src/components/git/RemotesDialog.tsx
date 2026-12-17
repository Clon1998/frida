import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Remote } from "@/bindings";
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
import { useGit } from "@/stores/git";

/**
 * The remotes of a collection's repository (PLAN.md §12, M24): add one, change a name or URL,
 * or remove one. Removing a remote keeps every commit and local branch.
 */
export function RemotesDialog({
  dir,
  open,
  onOpenChange,
}: {
  dir: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted only while open, so the form starts empty each time. */}
        {open && <Remotes dir={dir} />}
      </DialogContent>
    </Dialog>
  );
}

function Remotes({ dir }: { dir: string }) {
  const remotes = useGit((s) => s.byCollection[dir]?.remotes ?? []);
  const run = useGit((s) => s.run);
  /** The remote being edited, or `null` while the form adds a new one. */
  const [editing, setEditing] = useState<Remote | null>(null);
  // The first remote is usually "origin".
  const [name, setName] = useState(remotes.length === 0 ? "origin" : "");
  const [url, setUrl] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);

  const startAdding = () => {
    setEditing(null);
    setName("");
    setUrl("");
  };

  const submit = async () => {
    const ok = editing
      ? await run(dir, {
          kind: "updateRemote",
          originalName: editing.name,
          name: name.trim(),
          url: url.trim(),
        })
      : await run(dir, { kind: "addRemote", name: name.trim(), url: url.trim() });
    if (ok) startAdding();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Remotes</DialogTitle>
        <DialogDescription>
          Where Fetch, Pull and Push go. Credentials come from your SSH agent or git credential
          helper.
        </DialogDescription>
      </DialogHeader>

      {remotes.length === 0 ? (
        <p className="text-sm text-muted-foreground">This repository has no remote yet.</p>
      ) : (
        <ul className="divide-y rounded-md border text-sm">
          {remotes.map((r) =>
            // Asked in the row, not in a second dialog on top of this one: stacked modals could
            // swallow an Escape while closing and leave this dialog blocked.
            removing === r.name ? (
              <li key={r.name} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1">
                  Remove <span className="font-medium">{r.name}</span>? Commits and branches stay.
                </span>
                <Button variant="outline" size="sm" onClick={() => setRemoving(null)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setRemoving(null);
                    if (editing?.name === r.name) startAdding();
                    void run(dir, { kind: "removeRemote", name: r.name });
                  }}
                >
                  Remove
                </Button>
              </li>
            ) : (
              <li key={r.name} className="flex items-center gap-2 px-3 py-1.5">
                <span className="shrink-0 font-medium">{r.name}</span>
                <span
                  className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                  title={r.url}
                >
                  {r.url}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`Edit ${r.name}`}
                  title="Edit"
                  onClick={() => {
                    setEditing(r);
                    setName(r.name);
                    setUrl(r.url);
                  }}
                >
                  <Pencil />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`Remove ${r.name}`}
                  title="Remove"
                  onClick={() => setRemoving(r.name)}
                >
                  <Trash2 />
                </Button>
              </li>
            ),
          )}
        </ul>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-sm font-medium">{editing ? `Edit “${editing.name}”` : "Add a remote"}</p>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,3fr)] gap-2">
          <Input
            aria-label="Remote name"
            placeholder="origin"
            className="h-8"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            aria-label="Remote URL"
            placeholder="git@github.com:team/repo.git"
            className="h-8 font-mono text-xs"
            spellCheck={false}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <DialogFooter>
          {editing && (
            <Button type="button" variant="outline" size="sm" onClick={startAdding}>
              Cancel edit
            </Button>
          )}
          <Button type="submit" size="sm" disabled={!name.trim() || !url.trim()}>
            {editing ? "Save remote" : "Add remote"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
