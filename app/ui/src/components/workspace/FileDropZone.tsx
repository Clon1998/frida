import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FileUp } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

/**
 * Files or folders dragged from the OS onto the window. Calls `onDrop` with their paths and
 * returns whether something is being dragged over the window right now.
 *
 * Tauri handles OS drops itself (the HTML `drop` event has no file paths in a webview), so this
 * listens to the webview's drag-drop event. The whole window is the drop target: the import
 * dialogs that use it are modal, so there is nothing else a drop could mean.
 */
function useFileDrop(onDrop: (paths: string[]) => void, enabled = true) {
  const [dragging, setDragging] = useState(false);
  const handleDrop = useEffectEvent((paths: string[]) => {
    if (enabled) onDrop(paths);
  });

  useEffect(() => {
    let webview;
    try {
      webview = getCurrentWebview();
    } catch {
      return; // not running in Tauri (unit tests)
    }
    let stop: (() => void) | undefined;
    let unmounted = false;
    void webview
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") setDragging(true);
        else if (payload.type === "leave") setDragging(false);
        else {
          setDragging(false);
          handleDrop(payload.paths);
        }
      })
      .then((unlisten) => {
        if (unmounted) unlisten();
        else stop = unlisten;
      });
    return () => {
      unmounted = true;
      stop?.();
    };
  }, []);

  return dragging && enabled;
}

/**
 * The "Choose file…" button of the import dialogs, which also takes a file dropped onto the
 * window (see {@link useFileDrop}). It is highlighted while a file is dragged over the window.
 */
export function FileDropZone({
  label,
  dropHint,
  onChoose,
  onDrop,
  enabled = true,
}: {
  /** The button text, e.g. "Choose file…". */
  label: string;
  /** e.g. "or drop the file here". */
  dropHint: string;
  onChoose: () => void;
  onDrop: (paths: string[]) => void;
  enabled?: boolean;
}) {
  const dragging = useFileDrop(onDrop, enabled);
  return (
    <Button
      variant="outline"
      className={cn(
        "h-auto w-full flex-col gap-1 border-dashed py-6",
        dragging && "border-primary bg-primary/5",
      )}
      data-dragging={dragging || undefined}
      onClick={onChoose}
    >
      <span className="flex items-center gap-2">
        <FileUp /> {label}
      </span>
      <span className="text-xs font-normal text-muted-foreground">{dropHint}</span>
    </Button>
  );
}
