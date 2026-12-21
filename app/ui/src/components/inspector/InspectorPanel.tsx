import { AlertTriangle, ArrowRight, Eye, EyeOff, Pencil, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { commands, type ResolvedVar, type ResolveReport } from "@/bindings";
import { VariableEditForm } from "@/components/editor/VariableTooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { showError, unwrap } from "@/lib/api";
import { targetLabel, targetOf, type VarTarget } from "@/lib/varTargets";
import { displayValue, sourceLabel, usageLabel } from "@/lib/vars";
import { addTargets, goToVariable, saveVariable, secretEditable } from "@/stores/varActions";
import { cn } from "cn";

interface InspectorPanelProps {
  dir: string;
  /** The request whose variables are shown. */
  path: string;
  report: ResolveReport | null;
  onClose: () => void;
}

/**
 * Every variable the request uses: its value, where it came from, what it shadows and where
 * it is used (PLAN.md §5.4). Secrets are masked until revealed. Each one can be edited where it
 * is defined, or opened there ("Go to"); an undefined one can be added (PLAN.md M27).
 */
export function InspectorPanel({ dir, path, report, onClose }: InspectorPanelProps) {
  return (
    <aside className="flex h-full flex-col border-l bg-muted/20">
      <div className="flex h-9 items-center justify-between border-b px-3">
        <span className="text-sm font-medium">Variables</span>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={onClose}
          aria-label="Close inspector"
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2 text-xs">
        {report?.errors.map((error) => (
          <p
            key={error}
            className="mb-2 flex gap-1.5 rounded-md bg-destructive/10 p-2 text-destructive"
          >
            <AlertTriangle className="size-3.5 shrink-0" /> {error}
          </p>
        ))}
        {report && report.vars.length === 0 && (
          <p className="p-2 text-muted-foreground">
            This request uses no variables. Write <code>{"{{name}}"}</code> anywhere to use one.
          </p>
        )}
        {report?.vars.map((v) => (
          <VariableCard
            key={v.name}
            dir={dir}
            path={path}
            variable={v}
            // The value as written where it is defined (`{{host}}/api`), to edit.
            raw={report.available?.find((a) => a.name === v.name)?.value ?? null}
          />
        ))}
      </div>
    </aside>
  );
}

function VariableCard({
  dir,
  path,
  variable: v,
  raw,
}: {
  dir: string;
  path: string;
  variable: ResolvedVar;
  raw: string | null;
}) {
  const [revealed, setRevealed] = useState<string | null>(null);
  /** The edit form: where it saves to (several: adding, the user picks). */
  const [editing, setEditing] = useState<VarTarget[] | null>(null);
  const target = targetOf(v.source, dir, path);
  const env = target?.kind === "env" ? target : null;

  // A secret can get a new value here only if it is a keychain secret; one from AWS is
  // changed in its source dialog ("Go to").
  const [secretCanEdit, setSecretCanEdit] = useState(false);
  useEffect(() => {
    if (!v.isSecret || !env) return;
    let cancelled = false;
    void secretEditable(env, v.name).then((ok) => !cancelled && setSecretCanEdit(ok));
    return () => {
      cancelled = true;
    };
    // `env` is derived from `v.source`, which this depends on through its JSON.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.isSecret, v.name, JSON.stringify(v.source)]);

  const canEdit = target !== null && (!v.isSecret || secretCanEdit);
  const canAdd = v.source === null && !v.name.startsWith("process.env.") && !v.name.startsWith("$");

  const toggleReveal = async () => {
    if (revealed !== null) {
      setRevealed(null);
      return;
    }
    if (!env) return;
    try {
      setRevealed((await unwrap(commands.revealSecret(env.scope, env.env, v.name))) ?? "");
    } catch (e) {
      showError(e);
    }
  };

  return (
    <div className="mb-2 rounded-md border bg-background p-2">
      {/* Wraps in a narrow drawer: the source badge moves under the name. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 font-mono font-semibold break-all">{v.name}</span>
        {v.isSecret && <Badge variant="outline">secret</Badge>}
        <Badge className="ml-auto" variant={v.resolved ? "secondary" : "destructive"}>
          {sourceLabel(v.source)}
        </Badge>
      </div>
      {editing ? (
        <VariableEditForm
          className="-mx-2 w-auto"
          name={v.name}
          initial={v.isSecret ? "" : (raw ?? v.value ?? "")}
          secret={v.isSecret}
          targets={editing}
          onSave={(t, value) => saveVariable(dir, t, v.name, value, v.isSecret)}
          onClose={() => setEditing(null)}
        />
      ) : (
        <div className="mt-1 flex items-start gap-1">
          {/* Clicking the value edits it, where that is possible. */}
          <span
            className={cn(
              "flex-1 font-mono break-all",
              !v.resolved && "text-destructive",
              v.masked && revealed === null && "text-muted-foreground",
              canEdit && "cursor-text rounded-sm hover:bg-accent",
            )}
            role={canEdit ? "button" : undefined}
            tabIndex={canEdit ? 0 : undefined}
            aria-label={canEdit ? `Value of ${v.name}, click to edit` : undefined}
            title={canEdit && target ? `Click to edit in ${targetLabel(target)}` : undefined}
            onClick={() => canEdit && target && setEditing([target])}
            onKeyDown={(e) => {
              if (canEdit && target && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                setEditing([target]);
              }
            }}
          >
            {revealed ?? displayValue(v)}
          </span>
          {v.masked && env && (
            <Button
              variant="ghost"
              size="icon"
              className="size-5"
              aria-label={revealed === null ? "Reveal" : "Hide"}
              onClick={() => void toggleReveal()}
            >
              {revealed === null ? <Eye /> : <EyeOff />}
            </Button>
          )}
          {canEdit && target && (
            <Button
              variant="ghost"
              size="icon"
              className="size-5"
              aria-label={`Edit ${v.name}`}
              title={`Edit in ${targetLabel(target)}`}
              onClick={() => setEditing([target])}
            >
              <Pencil />
            </Button>
          )}
          {target && (
            <Button
              variant="ghost"
              size="icon"
              className="size-5"
              aria-label={`Go to ${v.name}`}
              title={`Go to ${targetLabel(target)}`}
              onClick={() => void goToVariable(dir, target, v.name, v.isSecret)}
            >
              <ArrowRight />
            </Button>
          )}
          {canAdd && (
            <Button
              variant="ghost"
              size="xs"
              className="-my-0.5"
              onClick={() => setEditing(addTargets(dir, path))}
            >
              <Plus /> Add
            </Button>
          )}
        </div>
      )}
      {v.shadowed.length > 0 && (
        <div className="mt-1.5 border-t pt-1.5">
          <span className="text-muted-foreground">Overrides</span>
          {v.shadowed.map((s, i) => {
            const shadowedIn = targetOf(s.source, dir, path);
            return (
              <div
                key={i}
                className="flex gap-2 text-muted-foreground line-through decoration-muted-foreground/50"
              >
                {shadowedIn ? (
                  <button
                    type="button"
                    className="shrink-0 hover:text-foreground hover:underline"
                    title={`Go to ${targetLabel(shadowedIn)}`}
                    onClick={() => void goToVariable(dir, shadowedIn, v.name, s.isSecret)}
                  >
                    {sourceLabel(s.source)}:
                  </button>
                ) : (
                  <span className="shrink-0">{sourceLabel(s.source)}:</span>
                )}
                <span className="truncate font-mono">
                  {s.isSecret ? "••••••••" : (s.value ?? "unset")}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-1.5 text-muted-foreground">
        Used in: {v.usedIn.map(usageLabel).join(", ")}
      </div>
    </div>
  );
}
