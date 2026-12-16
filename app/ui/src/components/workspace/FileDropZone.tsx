import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { useFileDrop } from "./useFileDrop";

/**
 * The "Choose file…" button of the import dialogs, which also takes a file dropped onto the
 * window (see {@link useFileDrop}; the dialogs are modal, so a drop anywhere counts). It is
 * highlighted while a file is dragged over the window.
 */
export function FileDropZone({
  label,
  dropHint,
  onChoose,
  onDrop,
}: {
  /** The button text, e.g. "Choose file…". */
  label: string;
  /** e.g. "or drop the file here". */
  dropHint: string;
  onChoose: () => void;
  onDrop: (paths: string[]) => void;
}) {
  const dragging = useFileDrop(onDrop);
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
