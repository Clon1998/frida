import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useDialogs } from "@/stores/dialogs";
import { useTabs } from "@/stores/tabs";
import { useWorkspace } from "@/stores/workspace";

/**
 * "Remove collection…" from the collection's menus: takes it out of the workspace, and with
 * "Also delete its folder" deletes the files from disk too (off by default).
 */
export function RemoveCollectionDialog() {
  const request = useDialogs((s) => s.collectionRemoval);
  const close = useDialogs((s) => s.close);
  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        {/* Mounted only while open, so the checkbox always starts unchecked. */}
        {request && <RemoveCollection dir={request.dir} name={request.name} />}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RemoveCollection({ dir, name }: { dir: string; name: string }) {
  const removeCollection = useWorkspace((s) => s.removeCollection);
  const [deleteFiles, setDeleteFiles] = useState(false);

  const confirm = () =>
    void removeCollection(dir, deleteFiles).then(() => {
      // Removed (not refused): its open tabs go too, unsaved edits included.
      const left = useWorkspace.getState().workspace?.collections.some((c) => c.dir === dir);
      if (!left) useTabs.getState().forgetCollection(dir);
    });

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {deleteFiles ? "Delete" : "Remove"} “{name}”?
        </AlertDialogTitle>
        <AlertDialogDescription>
          {deleteFiles
            ? "The collection is removed from the workspace and its folder is deleted from disk. This can't be undone."
            : "The collection is removed from the workspace. Its files stay on disk, so you can add it again later."}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          className="mt-0.5"
          checked={deleteFiles}
          onCheckedChange={(checked) => setDeleteFiles(checked === true)}
        />
        <span className="min-w-0">
          Also delete its folder
          <span className="block text-xs break-all text-muted-foreground">{dir}</span>
        </span>
      </label>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          className={deleteFiles ? "bg-destructive text-white hover:bg-destructive/90" : undefined}
          onClick={confirm}
        >
          {deleteFiles ? "Delete" : "Remove"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
