import { ArrowRight, Loader2, Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sameTarget, targetLabel, type VarTarget } from "@/lib/varTargets";
import { cn } from "cn";

/** Hover over `{{name}}`: its value and source, and what can be done with it (PLAN.md M27). */
export function VariableHover({
  name,
  value,
  source,
  goToLabel,
  onGoTo,
  onEdit,
  onAdd,
}: {
  name: string;
  value: string;
  source: string;
  /** e.g. "Collection env dev"; with `onGoTo`. */
  goToLabel?: string;
  onGoTo?: () => void;
  onEdit?: () => void;
  onAdd?: () => void;
}) {
  return (
    <div className="cm-var-tooltip">
      <div className="cm-var-tooltip-name">{name}</div>
      <div className="cm-var-tooltip-value">{value}</div>
      {source && <div className="cm-var-tooltip-source">{source}</div>}
      {(onEdit || onGoTo || onAdd) && (
        <div className="-mx-1 mt-1 flex flex-wrap gap-1">
          {onEdit && (
            <Button size="xs" variant="ghost" onClick={onEdit}>
              <Pencil /> Edit
            </Button>
          )}
          {onAdd && (
            <Button size="xs" variant="ghost" onClick={onAdd}>
              <Plus /> Add variable
            </Button>
          )}
          {onGoTo && (
            <Button size="xs" variant="ghost" onClick={onGoTo} title={`Open ${goToLabel}`}>
              <ArrowRight /> Go to {goToLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Changes a variable's value where it is defined, or adds an undefined one to a chosen place
 * (several `targets`). Enter saves, Escape or a click elsewhere cancels. Used in the editors'
 * edit tooltip and in the inspector.
 */
export function VariableEditForm({
  name,
  initial,
  targets,
  secret = false,
  onSave,
  onClose,
  className,
}: {
  name: string;
  initial: string;
  /** Where it is saved; more than one: the user picks (adding a new variable). */
  targets: VarTarget[];
  /** A secret: typed hidden, never prefilled. */
  secret?: boolean;
  onSave: (target: VarTarget, value: string) => Promise<boolean>;
  onClose: () => void;
  className?: string;
}) {
  const [value, setValue] = useState(initial);
  const [target, setTarget] = useState(targets[0]);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  // A click outside cancels, like closing a popover.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!formRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [onClose]);

  const submit = async () => {
    if (!target || saving) return;
    setSaving(true);
    const ok = await onSave(target, value);
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <form
      ref={formRef}
      className={cn("flex w-80 max-w-full flex-col gap-2 p-2 text-xs", className)}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="font-mono font-semibold break-all">{`{{${name}}}`}</div>
      {targets.length > 1 && (
        <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Add to">
          <span className="text-muted-foreground">Add to</span>
          {targets.map((t) => (
            <Button
              key={JSON.stringify(t)}
              type="button"
              size="xs"
              role="radio"
              aria-checked={target !== undefined && sameTarget(t, target)}
              variant={target !== undefined && sameTarget(t, target) ? "secondary" : "ghost"}
              onClick={() => setTarget(t)}
            >
              {targetLabel(t)}
            </Button>
          ))}
        </div>
      )}
      <Input
        ref={inputRef}
        className="h-7 font-mono text-xs"
        type={secret ? "password" : "text"}
        aria-label="Value"
        placeholder={secret ? "New secret value" : "Value"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto text-muted-foreground">
          {targets.length === 1 && target ? `In ${targetLabel(target)}` : ""}
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={saving}>
          {saving && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </div>
    </form>
  );
}
