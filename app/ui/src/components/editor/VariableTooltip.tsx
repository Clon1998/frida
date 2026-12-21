import { ArrowRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sameTarget, targetLabel, type VarTarget } from "@/lib/varTargets";
import { cn } from "cn";

/** "Go to" the place that defines a variable. */
export interface GoTo {
  /** e.g. "Collection env dev". */
  label: string;
  onClick: () => void;
}

/**
 * Hover over `{{name}}` (PLAN.md M27): its source and, where it can be changed, its value in a
 * field right away (an undefined one: where to add it). Otherwise the value as text. "Go to"
 * opens the place that defines it.
 */
export function VariableHover({
  name,
  value,
  source,
  edit,
  goTo,
  onEngage,
  onClose,
}: {
  name: string;
  /** Shown when there is nothing to edit (secrets, process env, dynamic). */
  value: string;
  source: string;
  edit?: {
    initial: string;
    targets: VarTarget[];
    onSave: (target: VarTarget, value: string) => Promise<boolean>;
  };
  goTo?: GoTo;
  /** The user started editing: the tooltip must now stay open (see `variables.ts`). */
  onEngage: () => void;
  onClose: () => void;
}) {
  return (
    <div className="cm-var-tooltip">
      <div className="cm-var-tooltip-name">{name}</div>
      {edit ? (
        <>
          {source && <div className="cm-var-tooltip-source">{source}</div>}
          <VariableEditForm
            className="w-72 px-0 pb-0"
            name={name}
            initial={edit.initial}
            targets={edit.targets}
            onSave={edit.onSave}
            onClose={onClose}
            inline={{ goTo, onEngage }}
          />
        </>
      ) : (
        <>
          <div className="cm-var-tooltip-value">{value}</div>
          {source && <div className="cm-var-tooltip-source">{source}</div>}
          {goTo && (
            <div className="-mx-1 mt-1">
              <GoToButton goTo={goTo} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function GoToButton({ goTo }: { goTo: GoTo }) {
  return (
    <Button type="button" size="xs" variant="ghost" onClick={goTo.onClick}>
      <ArrowRight /> Go to {goTo.label}
    </Button>
  );
}

/**
 * Changes a variable's value where it is defined, or adds an undefined one to a chosen place
 * (several `targets`). Enter saves, Escape cancels.
 *
 * Two looks: in the inspector a form with Cancel and Save that a click elsewhere cancels;
 * `inline` (the hover tooltip) just the field with "Go to", where a click elsewhere saves a
 * changed value.
 */
export function VariableEditForm({
  name,
  initial,
  targets,
  secret = false,
  onSave,
  onClose,
  inline,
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
  /** In the hover: no focus until clicked, `onEngage` on the first focus. */
  inline?: { goTo?: GoTo; onEngage: () => void };
  className?: string;
}) {
  const [value, setValue] = useState(initial);
  const [target, setTarget] = useState(targets[0]);
  const [saving, setSaving] = useState(false);
  /** The user is working in the form (always, outside the hover). */
  const [engaged, setEngaged] = useState(!inline);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // A hover doesn't take the focus: the user may be typing in the editor below it.
    if (inline) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async () => {
    if (!target || saving) return;
    setSaving(true);
    const ok = await onSave(target, value);
    setSaving(false);
    if (ok) onClose();
  };

  // A click elsewhere ends editing: saves a changed value in the hover, cancels otherwise.
  // Added again when the value changes, so it always sees the current one. `pointerdown` on the
  // window, in the capture phase: parts of the app stop `mousedown` before it reaches the document.
  useEffect(() => {
    if (!engaged) return;
    const onDown = (e: PointerEvent) => {
      if (formRef.current?.contains(e.target as Node)) return;
      if (inline && value !== initial) void submit();
      else onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  });

  return (
    <form
      ref={formRef}
      className={cn("flex w-80 max-w-full flex-col gap-2 p-2 text-xs", className)}
      onFocus={(e) => {
        // Only the field pins the hover: pinning moves the tooltip's DOM, which would swallow
        // a click on "Go to" or on a target that is just being pressed.
        if (!inline || (e.target as Node) !== inputRef.current) return;
        setEngaged(true);
        inline.onEngage();
      }}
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
      {!inline && <div className="font-mono font-semibold break-all">{`{{${name}}}`}</div>}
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
      {inline ? (
        <div className="-mx-1 flex flex-wrap items-center gap-1">
          {inline.goTo && <GoToButton goTo={inline.goTo} />}
          <span className="ml-auto px-1 text-muted-foreground">
            {saving ? <Loader2 className="size-3 animate-spin" /> : "Enter saves · Esc cancels"}
          </span>
        </div>
      ) : (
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
      )}
    </form>
  );
}
