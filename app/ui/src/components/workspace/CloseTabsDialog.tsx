import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useDialogs } from "@/stores/dialogs";
import { isDirty, isDocument, tabTitle, useTabs } from "@/stores/tabs";

/**
 * "Save changes before closing?" with Save, Don't save and Cancel, like an IDE. Opened by
 * `closeTabsAsking` (tab close button, context menu, Cmd/Ctrl+W).
 */
export function CloseTabsDialog() {
  const request = useDialogs((s) => s.closeTabs);
  const closeDialog = useDialogs((s) => s.close);
  const byCollection = useTabs((s) => s.byCollection);
  const [saving, setSaving] = useState(false);
  const groups = request?.groups ?? [];

  /** The unsaved tabs being closed, with their collection. */
  const dirty = groups.flatMap(({ dir, paths }) =>
    (byCollection[dir]?.tabs ?? [])
      .filter((t) => paths.includes(t.path) && isDirty(t))
      .map((tab) => ({ dir, tab })),
  );
  // The environment editor keeps its edits in its own component, so it is saved there.
  const envDirty = dirty.some(({ tab }) => tab.kind === "environments");

  const discard = () => {
    for (const { dir, paths } of groups) useTabs.getState().closeTabs(dir, paths);
    closeDialog();
  };

  const saveAndClose = async () => {
    setSaving(true);
    const store = useTabs.getState();
    for (const { dir, tab } of dirty) if (isDocument(tab)) await store.save(dir, tab.path);
    setSaving(false);
    // `save` shows its own error; tabs that are still unsaved (failed, or the environment
    // editor) stay open so nothing is lost.
    for (const { dir, paths } of groups) {
      const after = useTabs.getState().byCollection[dir]?.tabs ?? [];
      const closable = paths.filter((p) => {
        const tab = after.find((t) => t.path === p);
        return !tab || !isDirty(tab);
      });
      useTabs.getState().closeTabs(dir, closable);
    }
    closeDialog();
  };

  const names = dirty.map(({ tab }) => tabTitle(tab));
  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && closeDialog()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {names.length === 1 ? `Save changes to "${names[0]}"?` : "Save changes?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {names.length === 1
              ? "Your changes will be lost if you don't save them."
              : `${names.length} tabs have unsaved changes: ${names.join(", ")}.`}
            {envDirty &&
              " Environment changes are saved in the environment editor; that tab stays open."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" className="sm:mr-auto" onClick={closeDialog}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={discard}>
            Don&apos;t save
          </Button>
          <Button autoFocus disabled={saving} onClick={() => void saveAndClose()}>
            Save
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
