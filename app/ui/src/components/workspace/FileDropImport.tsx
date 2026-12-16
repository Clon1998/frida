import { FileDown } from "lucide-react";
import { toast } from "sonner";
import { dropKindOf } from "@/lib/importDrop";
import { useDialogs } from "@/stores/dialogs";
import { useActiveCollection } from "@/stores/workspace";
import { useFileDrop } from "./useFileDrop";

/**
 * Drop an OpenAPI file, a Bruno collection folder or a Frida archive anywhere on the window
 * (PLAN.md M23): the matching import dialog opens with it. While a file is dragged over the
 * window, an overlay says what can be dropped.
 */
export function FileDropImport() {
  const dir = useActiveCollection()?.dir ?? null;
  const dragging = useFileDrop(
    (paths) => {
      const [path] = paths;
      if (paths.length !== 1 || !path) {
        toast.error("Drop one file or folder at a time to import it.");
        return;
      }
      const kind = dropKindOf(path);
      const dialogs = useDialogs.getState();
      if (kind === "archive") dialogs.openArchiveImport(dir, "", path);
      else if (kind) dialogs.openCollectionImport(kind, path);
      else
        toast.error("Frida can't import this file.", {
          description: IMPORTABLE,
        });
    },
    // An open dialog handles drops itself (the import dialogs), or isn't about files at all.
    () => document.querySelector('[role="dialog"], [role="alertdialog"]') === null,
  );

  if (!dragging) return null;
  return (
    <div
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
      data-testid="drop-overlay"
    >
      <div className="flex max-w-md flex-col items-center gap-2 rounded-lg border-2 border-dashed border-primary bg-background p-8 text-center">
        <FileDown className="size-8 text-primary" />
        <p className="font-medium">Drop to import</p>
        <p className="text-sm text-muted-foreground">{IMPORTABLE}</p>
      </div>
    </div>
  );
}

const IMPORTABLE =
  "OpenAPI files (.yaml, .yml, .json), Bruno collection folders and Frida archives (.zip).";
