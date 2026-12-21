import { arrayMove } from "@dnd-kit/sortable";
import { Ban, ClipboardPaste, Copy, Eye, EyeOff, Laptop, Lock, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { commands, type EnvScope } from "@/bindings";
import { CellInput, GridCell, GridRow, GridTable } from "@/components/request/GridTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDialog } from "@/components/workspace/ConfirmDialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AwsProfilePicker } from "./AwsProfilePicker";
import { AwsSourceDialog } from "./AwsSourceDialog";
import {
  AWS_KIND_LABEL,
  type AwsSource,
  newSource,
  sourceId,
  sourceSummary,
} from "@/lib/awsSource";
import { type EnvActions, type EnvTarget, EnvironmentList } from "./EnvironmentList";
import { useRowHighlight } from "@/components/request/useRowHighlight";
import { useRowIds } from "@/components/request/useRowIds";
import { NameDialog } from "@/components/workspace/NameDialog";
import { showError, toApiError, unwrap } from "@/lib/api";
import { forDisk, secretOps } from "@/lib/envs";
import {
  type EnvDraft,
  type EnvEntry,
  type EnvModel,
  type EnvVar,
  envDraftKey,
  scopeOf,
  useEnvs,
} from "@/stores/envs";
import { useSubTab } from "@/stores/subTabs";
import { useActiveCollection, useWorkspace } from "@/stores/workspace";
import { ENV_COLORS } from "@/lib/envColors";
import { cn } from "cn";

type ScopeKind = "global" | "collection";

const NO_PENDING: Record<string, string> = {};

/** `record` without `key`. */
const without = (record: Record<string, string>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/**
 * The environment editor tab (PLAN.md §14): global and collection environments, their
 * variables, and secret values, which go to the OS keychain and never into the YAML file.
 */
export function EnvironmentsEditor({ dir }: { dir: string }) {
  const collection = useActiveCollection();
  const backend = useEnvs((s) => s.backend);
  const kind = useEnvs((s) => s.editorScope);
  const setKind = useEnvs((s) => s.setEditorScope);
  const entries = useEnvs((s) => (kind === "global" ? s.global : s.collection));
  const selected = useEnvs((s) => s.editorSelected[kind]);
  const setSelectedIn = useEnvs((s) => s.setEditorSelected);
  const setSelected = (name: string | null) => setSelectedIn(kind, name);
  const [creating, setCreating] = useState(false);
  const [pasting, setPasting] = useState(false);
  const scope = scopeOf(kind, dir);

  // Keep a valid selection when the list or the scope changes.
  const current = entries.find((e) => e.environment.name === selected) ?? entries[0] ?? null;

  const create = async (name: string) => {
    try {
      await unwrap(commands.createEnvironment(scope, name));
      await useEnvs.getState().load(dir);
      setSelected(name);
    } catch (e) {
      showError(e);
    }
  };

  /** Copies the saved environment `name` (with its secret values) and selects the copy. */
  const duplicate = async (name: string) => {
    try {
      const copy = await unwrap(commands.duplicateEnvironment(scope, name));
      await useEnvs.getState().load(dir);
      setSelected(copy);
      toast.success(`Duplicated as "${copy}"`);
    } catch (e) {
      showError(e);
    }
  };

  const workspace = useWorkspace((s) => s.workspace);
  /** Global for collection environments; the collections (this one first) for global ones. */
  const targets: EnvTarget[] =
    kind === "collection"
      ? [
          { label: "Global (workspace)", scope: { kind: "global" } },
          ...(workspace?.collections ?? [])
            .filter((c) => c.error === null && c.dir !== dir)
            .map((c) => ({ label: c.name, scope: scopeOf("collection", c.dir) })),
        ]
      : (workspace?.collections ?? [])
          .filter((c) => c.error === null)
          .sort((a, b) => (a.dir === dir ? -1 : b.dir === dir ? 1 : 0))
          .map((c) => ({
            label: c.dir === dir ? `${c.name} (this collection)` : c.name,
            scope: scopeOf("collection", c.dir),
          }));

  const actions: EnvActions = {
    duplicate: (name) => void duplicate(name),
    copyToClipboard: (name) =>
      void (async () => {
        try {
          await navigator.clipboard.writeText(await unwrap(commands.environmentYaml(scope, name)));
          toast.success(`Copied "${name}"`, {
            description:
              "Paste it into another collection's environments. Secret values are not included.",
          });
        } catch (e) {
          showError(e);
        }
      })(),
    transfer: (name, target, mode) =>
      void (async () => {
        try {
          const added = await unwrap(commands.transferEnvironment(scope, name, target.scope, mode));
          await useEnvs.getState().load(dir);
          if (mode === "move" && current?.environment.name === name) setSelected(null);
          // Global ↔ this collection: both are in this editor, so offer to go there.
          const here: ScopeKind | null =
            target.scope.kind === "global"
              ? "global"
              : target.scope.dir === dir
                ? "collection"
                : null;
          toast.success(
            `${mode === "copy" ? "Copied" : "Moved"} "${name}" to ${target.label}` +
              (added !== name ? ` as "${added}"` : ""),
            here
              ? {
                  action: {
                    label: "Show",
                    onClick: () => {
                      setKind(here);
                      setSelectedIn(here, added);
                    },
                  },
                }
              : undefined,
          );
        } catch (e) {
          showError(e);
        }
      })(),
  };

  const paste = async (yaml: string) => {
    const name = await unwrap(commands.pasteEnvironment(scope, yaml));
    await useEnvs.getState().load(dir);
    setSelected(name);
    toast.success(`Added "${name}"`);
  };

  const locked = backend !== null && !backend.keychain && !backend.unlocked;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
        <Tabs value={kind} onValueChange={(v) => setKind(v as ScopeKind)}>
          <TabsList>
            <TabsTrigger value="collection">
              <span className="max-w-48 truncate">Collection: {collection?.name}</span>
            </TabsTrigger>
            <TabsTrigger value="global">Global (workspace)</TabsTrigger>
          </TabsList>
        </Tabs>
        <p className="text-xs text-muted-foreground">
          Collection values override global ones. Secrets are stored in{" "}
          {backend?.keychain === false ? "an encrypted file" : "the OS keychain"}, never in git.
        </p>
      </div>

      {locked ? (
        <UnlockForm fileExists={backend.fileExists} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className="flex w-52 shrink-0 flex-col gap-1 border-r p-2">
            <EnvironmentList
              dir={dir}
              scope={scope}
              entries={entries}
              selected={current?.environment.name ?? null}
              onSelect={setSelected}
              targets={targets}
              actions={actions}
            />
            {entries.length === 0 && (
              <p className="px-2 py-1 text-xs text-muted-foreground">No environments yet.</p>
            )}
            <Button size="sm" variant="outline" className="mt-1" onClick={() => setCreating(true)}>
              <Plus /> New environment
            </Button>
            <Button
              size="sm"
              variant="ghost"
              title="Add an environment copied with “Copy to clipboard”"
              onClick={() => setPasting(true)}
            >
              <ClipboardPaste /> Paste…
            </Button>
          </aside>
          <div className="min-w-0 flex-1 overflow-auto p-3">
            {current && (
              // `key` remounts the form, resetting its state, when another environment is
              // selected or the saved file changes (after a save, or a git pull).
              <EnvForm
                key={`${kind}:${JSON.stringify(current)}`}
                dir={dir}
                scope={scope}
                entry={current}
                onRenamed={setSelected}
                onDuplicate={() => void duplicate(current.environment.name)}
              />
            )}
          </div>
        </div>
      )}

      <PasteEnvironmentDialog open={pasting} onOpenChange={setPasting} onPaste={paste} />
      <NameDialog
        open={creating}
        title="New environment"
        label="Name"
        onOpenChange={setCreating}
        onConfirm={(name) => void create(name)}
      />
    </div>
  );
}

/**
 * "Paste…": a box to paste an environment into (Ctrl/Cmd+V). A dialog instead of reading the
 * clipboard directly, which the webview may only allow after a system prompt.
 */
function PasteEnvironmentDialog({
  open,
  onOpenChange,
  onPaste,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPaste: (yaml: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const close = (next: boolean) => {
    if (!next) {
      setText("");
      setError(null);
    }
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Paste environment</DialogTitle>
          <DialogDescription>
            Paste an environment copied with &ldquo;Copy to clipboard&rdquo; (Ctrl/Cmd+V). If the
            name is taken, it gets a number.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          aria-label="Environment"
          className="h-48 font-mono text-xs"
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button
            disabled={!text.trim()}
            onClick={() =>
              void onPaste(text).then(
                () => close(false),
                (e) => setError(toApiError(e).message),
              )
            }
          >
            Add environment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UnlockForm({ fileExists }: { fileExists: boolean }) {
  const unlock = useEnvs((s) => s.unlock);
  const [password, setPassword] = useState("");
  return (
    <form
      className="m-auto flex w-80 flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void unlock(password).then((ok) => ok && setPassword(""));
      }}
    >
      <Lock className="mx-auto size-6 text-muted-foreground" />
      <p className="text-center text-muted-foreground">
        No OS keychain is available, so secrets are kept in an encrypted file.{" "}
        {fileExists ? "Enter your master password to unlock it." : "Choose a master password."}
      </p>
      <Input
        type="password"
        autoFocus
        placeholder="Master password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Button type="submit" disabled={password.length === 0}>
        {fileExists ? "Unlock" : "Create secret file"}
      </Button>
    </form>
  );
}

interface EnvFormProps {
  dir: string;
  scope: EnvScope;
  entry: EnvEntry;
  onRenamed: (name: string) => void;
  onDuplicate: () => void;
}

type SourceKind = "keychain" | AwsSource["type"];

/** Edits one environment. Changes are kept here until "Save". */
function EnvForm({ dir, scope, entry, onRenamed, onDuplicate }: EnvFormProps) {
  const original = entry.environment;
  const draftKey = envDraftKey(scope, original.name);
  const stored = useEnvs((s) => s.editorDrafts[draftKey]);
  const setStored = useEnvs((s) => s.setEditorDraft);
  const draft = stored?.draft ?? original;
  /** Secret values typed in this session, by variable name. */
  const pending = stored?.pending ?? NO_PENDING;
  /** Values only for this machine (PLAN.md M24), as edited. */
  const overrides = stored?.overrides ?? entry.overrides;
  const overridesChanged = (o: Record<string, string> | undefined) =>
    o !== undefined && JSON.stringify(o) !== JSON.stringify(entry.overrides);
  /** Keeps an entry in the store only while something differs from the saved environment. */
  const store = (next: EnvDraft) => {
    const changed =
      JSON.stringify(next.draft) !== JSON.stringify(original) ||
      Object.keys(next.pending).length > 0 ||
      overridesChanged(next.overrides);
    setStored(draftKey, changed ? next : null);
  };
  /** Changes the variables and/or the overrides (both at once, so one edit is one store write). */
  const edit = (
    change: (current: { draft: EnvModel; overrides: Record<string, string> }) => {
      draft?: EnvModel;
      overrides?: Record<string, string>;
    },
  ) => {
    const current = useEnvs.getState().editorDrafts[draftKey];
    const base = {
      draft: current?.draft ?? original,
      overrides: current?.overrides ?? entry.overrides,
    };
    const next = change(base);
    store({
      draft: next.draft ?? base.draft,
      pending: current?.pending ?? {},
      overrides: next.overrides ?? current?.overrides,
    });
  };
  const setDraft = (change: EnvModel | ((d: EnvModel) => EnvModel)) =>
    edit(({ draft: d }) => ({ draft: typeof change === "function" ? change(d) : change }));
  const setPending = (
    change: Record<string, string> | ((p: Record<string, string>) => Record<string, string>),
  ) => {
    const current = useEnvs.getState().editorDrafts[draftKey];
    const base = current?.pending ?? {};
    store({
      draft: current?.draft ?? original,
      pending: typeof change === "function" ? change(base) : change,
      overrides: current?.overrides,
    });
  };
  /** Secret values the user revealed, by variable name. */
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  /** The AWS profile chosen for single values on this machine (PLAN.md M26), by name. */
  const [ownProfiles, setOwnProfiles] = useState<Record<string, string>>({});
  /** AWS sources only on this machine (PLAN.md M26), by name: they win over the file's. */
  const [localSources, setLocalSources] = useState<Record<string, AwsSource>>({});
  /**
   * The open AWS source dialog: the row (its index in `draft.variables`), the source shown and
   * whether it is (to be) only on this machine. Choosing an AWS kind opens it without changing
   * the row; Done decides where the source goes.
   */
  const [sourceDialog, setSourceDialog] = useState<{
    index: number;
    source: AwsSource;
    local: boolean;
  } | null>(null);
  useEffect(() => {
    void unwrap(commands.getAwsSecretProfiles(scope, original.name)).then(setOwnProfiles, () => {});
    void unwrap(commands.getAwsSecretSources(scope, original.name)).then(
      (sources) => setLocalSources(sources as Record<string, AwsSource>),
      () => {},
    );
  }, [scope, original.name]);
  const saveLocalSource = async (variable: string, source: AwsSource | null) => {
    try {
      await unwrap(commands.setAwsSecretSource(scope, original.name, variable, source));
      setLocalSources((p) => {
        const rest = Object.fromEntries(Object.entries(p).filter(([name]) => name !== variable));
        return source ? { ...rest, [variable]: source } : rest;
      });
      // The resolved values (inspector, sends) change with the source.
      useEnvs.setState((st) => ({ version: st.version + 1 }));
    } catch (e) {
      showError(e);
    }
  };
  const saveOwnProfile = async (variable: string, profile: string | null) => {
    try {
      await unwrap(commands.setAwsSecretProfile(scope, original.name, variable, profile));
      setOwnProfiles((p) => {
        const rest = Object.fromEntries(Object.entries(p).filter(([name]) => name !== variable));
        return profile ? { ...rest, [variable]: profile } : rest;
      });
    } catch (e) {
      showError(e);
    }
  };
  const [deleting, setDeleting] = useState(false);
  /** Like Bruno: plain variables and secrets are edited on separate tabs. */
  const [view, setView] = useSubTab(`env:${JSON.stringify(scope)}:${original.name}`, "vars");
  const keychain = useEnvs((s) => s.backend?.keychain !== false);

  const dirty =
    JSON.stringify(draft) !== JSON.stringify(original) ||
    Object.keys(pending).length > 0 ||
    overridesChanged(stored?.overrides);

  /**
   * "Only on this machine": the value moves into a local override and the file keeps its saved
   * value, so a value typed by mistake into the shared file doesn't end up in git. Off again:
   * the override is dropped and the file's value applies.
   */
  const toggleOverride = (index: number, v: EnvVar) =>
    edit(({ draft: d, overrides: o }) => {
      if (o[v.name] !== undefined) return { overrides: without(o, v.name) };
      // A variable new in this edit goes into the file empty: a template for teammates.
      const saved = original.variables.find((x) => x.name === v.name && !x.secret);
      const fileValue = saved ? saved.value : "";
      return {
        overrides: { ...o, [v.name]: v.value ?? "" },
        draft: {
          ...d,
          variables: d.variables.map((x, i) => (i === index ? { ...x, value: fileValue } : x)),
        },
      };
    });

  const updateVar = (index: number, patch: Partial<EnvVar>) =>
    setDraft((d) => {
      if (index === d.variables.length) {
        const added: EnvVar = {
          name: "",
          value: "",
          secret: false,
          source: null,
          enabled: true,
          ...patch,
        };
        return { ...d, variables: [...d.variables, added] };
      }
      return { ...d, variables: d.variables.map((v, i) => (i === index ? { ...v, ...patch } : v)) };
    });

  const reveal = async (name: string) => {
    if (revealed[name] !== undefined) {
      setRevealed((r) => Object.fromEntries(Object.entries(r).filter(([key]) => key !== name)));
      return;
    }
    try {
      const value = await unwrap(commands.revealSecret(scope, original.name, name));
      setRevealed((r) => ({ ...r, [name]: value ?? "" }));
    } catch (e) {
      showError(e);
    }
  };

  const save = async () => {
    try {
      const names = draft.variables.map((v) => v.name.trim()).filter(Boolean);
      if (new Set(names).size !== names.length) {
        toast.error("Variable names must be unique within an environment.");
        return;
      }
      const cleaned = { ...draft, variables: draft.variables.filter((v) => v.name.trim()) };
      await unwrap(commands.saveEnvironment(scope, original.name, forDisk(cleaned)));
      // After the file: the backend keeps only overrides of variables the file has.
      if (overridesChanged(stored?.overrides)) {
        await unwrap(commands.setEnvOverrides(scope, cleaned.name, overrides));
      }
      const ops = secretOps(original, cleaned, pending);
      for (const { variable, value } of ops.set) {
        await unwrap(commands.setSecret(scope, cleaned.name, variable, value));
      }
      for (const variable of ops.delete) {
        await unwrap(commands.deleteSecret(scope, cleaned.name, variable));
      }
      if (cleaned.name !== original.name) onRenamed(cleaned.name);
      await useEnvs.getState().load(dir);
      // Only now: dropping the draft before the reload would briefly show the old values.
      setStored(draftKey, null);
      setRevealed({});
      toast.success(`Saved "${cleaned.name}"`);
    } catch (e) {
      showError(e);
    }
  };

  // Ctrl/Cmd+S saves, like in request tabs. A ref so the listener always calls the latest
  // `save` (which sees the current draft) without re-registering on every keystroke.
  const saveRef = useRef<() => void>(() => {});
  useEffect(() => {
    saveRef.current = () => {
      if (dirty) void save();
    };
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const remove = async () => {
    try {
      await unwrap(commands.deleteEnvironment(scope, original.name));
      setStored(draftKey, null);
      await useEnvs.getState().load(dir);
    } catch (e) {
      showError(e);
    }
  };

  const secrets = view === "secrets";
  // Rows of the current tab with their position in `draft.variables`; the extra row adds a new
  // variable of this tab's kind at the end.
  const rows = [
    ...draft.variables.map((v, index) => ({ v, index })).filter(({ v }) => v.secret === secrets),
    {
      v: {
        name: "",
        value: secrets ? null : "",
        secret: secrets,
        source: null,
        enabled: true,
      } as EnvVar,
      index: draft.variables.length,
    },
  ];
  const secretCount = draft.variables.filter((v) => v.secret).length;
  // Stable row ids per tab (variables and secrets are separate lists), see useRowIds.
  const varIds = useRowIds(draft.variables.length - secretCount);
  const secretIds = useRowIds(secretCount);
  const rowIds = secrets ? secretIds : varIds;
  // "Go to" a variable flashes its row; the sub-tab key names this editor (see `editorKey`).
  const highlightRef = useRowHighlight(
    `env:${JSON.stringify(scope)}:${original.name}`,
    rows.slice(0, -1).map(({ v }) => (v.enabled ? v.name : "")),
  );

  return (
    <div ref={highlightRef} className="flex max-w-6xl flex-col gap-3">
      {/* Wraps in a narrow pane: name and colors first, the buttons move to the next line. */}
      <div className="flex flex-wrap items-end gap-x-2 gap-y-3">
        <label className="flex w-64 max-w-full flex-col gap-1 text-sm">
          Name
          <Input
            className="h-8"
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
        </label>
        <div className="flex flex-col gap-1 text-sm">
          Color
          <div className="flex min-h-8 flex-wrap items-center gap-1">
            <button
              type="button"
              title="No color"
              aria-label="No color"
              onClick={() => setDraft((d) => ({ ...d, color: null }))}
              className={cn(
                "flex size-5 items-center justify-center rounded-full text-muted-foreground hover:text-foreground",
                draft.color === null && "text-foreground ring-2 ring-ring ring-offset-1",
              )}
            >
              <Ban className="size-5" />
            </button>
            {ENV_COLORS.map((c) => (
              <button
                key={c.name}
                type="button"
                title={c.name}
                aria-label={c.name}
                onClick={() => setDraft((d) => ({ ...d, color: c.name }))}
                className={cn(
                  "size-5 rounded-full",
                  c.dot,
                  draft.color === c.name && "ring-2 ring-ring ring-offset-1",
                )}
              />
            ))}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!dirty}
            onClick={() => {
              setStored(draftKey, null);
            }}
          >
            Revert
          </Button>
          <Button size="sm" disabled={!dirty} title="Save (Ctrl/Cmd+S)" onClick={() => void save()}>
            Save
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title={dirty ? "Duplicate (copies the saved version)" : "Duplicate"}
            aria-label="Duplicate environment"
            onClick={onDuplicate}
          >
            <Copy />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Delete environment"
            onClick={() => setDeleting(true)}
          >
            <Trash2 />
          </Button>
        </div>
      </div>

      <Tabs value={view} onValueChange={setView}>
        <TabsList>
          <TabsTrigger value="vars">Variables ({draft.variables.length - secretCount})</TabsTrigger>
          <TabsTrigger value="secrets">Secrets ({secretCount})</TabsTrigger>
        </TabsList>
      </Tabs>
      {/* Secrets with an account alias use that account's profile (Settings → AWS). */}
      {draft.variables.some((v) => v.secret && v.source && !v.source.account) && (
        <AwsProfilePicker scope={scope} environment={original.name} />
      )}
      {!secrets && (
        <p className="-mt-1 text-xs text-muted-foreground">
          Values are saved in the environment file and shared through git. For your own values
          (username, local URL), use <Laptop className="inline size-3.5 align-text-bottom" /> to
          keep them on this machine only: the file keeps the shared value.
        </p>
      )}
      {secrets && (
        <p className="-mt-1 text-xs text-muted-foreground">
          Secret values are stored in {keychain ? "the OS keychain" : "an encrypted file"} on this
          machine. Only the names are saved in the environment file, so teammates see which secrets
          they need to fill in. A secret can also come from AWS: a Secrets Manager secret, a Cognito
          app client secret or an API Gateway key (choose it as the source).
        </p>
      )}

      <GridTable
        reorder={{
          ids: rowIds.ids,
          onMove: (from, to) => {
            rowIds.move(from, to);
            // Rows are this tab's variables only; move within them, keep the others in place.
            setDraft((d) => {
              const positions = rows.slice(0, -1).map((r) => r.index);
              const moved = arrayMove(
                positions.map((i) => d.variables[i]),
                from,
                to,
              );
              const variables = [...d.variables];
              positions.forEach((pos, k) => {
                const v = moved[k];
                if (v) variables[pos] = v;
              });
              return { ...d, variables };
            });
          },
        }}
        columns={[
          { label: "", width: "2.25rem" },
          // Secrets need room for the source and its fields (AWS ids are long).
          { label: secrets ? "Secret" : "Variable", width: secrets ? "22%" : "30%" },
          ...(secrets ? [{ label: "Source", width: "13.5rem" }] : []),
          { label: "Value" },
          { label: "", width: "2.25rem" },
        ]}
      >
        {rows.map(({ v, index }, rowIndex) => {
          const isNew = index === draft.variables.length;
          const wasSet = entry.setSecrets.includes(v.name);
          /** This machine's own AWS source (PLAN.md M26), else the file's. */
          const localSource = localSources[v.name];
          const awsSource = localSource ?? v.source ?? null;
          const shown = revealed[v.name];
          return (
            <GridRow
              key={isNew ? rowIds.addId : rowIds.ids[rowIndex]}
              muted={!v.enabled}
              sortIndex={isNew ? undefined : rowIndex}
            >
              <GridCell center>
                <Checkbox
                  className="align-middle"
                  checked={v.enabled}
                  disabled={isNew}
                  onCheckedChange={(checked) => updateVar(index, { enabled: checked === true })}
                  aria-label="Enabled"
                />
              </GridCell>
              <GridCell>
                <CellInput
                  placeholder={isNew ? (secrets ? "Add secret" : "Add variable") : "name"}
                  value={v.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    // A renamed variable keeps its local value.
                    const local = overrides[v.name];
                    edit(({ draft: d, overrides: o }) => ({
                      draft: {
                        ...d,
                        variables:
                          index === d.variables.length
                            ? [
                                ...d.variables,
                                {
                                  name,
                                  value: v.value,
                                  secret: secrets,
                                  source: null,
                                  enabled: true,
                                },
                              ]
                            : d.variables.map((x, i) =>
                                i === index ? { ...x, name, secret: secrets } : x,
                              ),
                      },
                      overrides:
                        local === undefined ? undefined : { ...without(o, v.name), [name]: local },
                    }));
                  }}
                />
              </GridCell>
              {secrets && localSource && (
                <GridCell>
                  {/* Only on this machine: changed through the dialog (Edit…), not here. */}
                  <div className="flex h-8 items-center gap-2 px-3 text-sm">
                    <span className="truncate">AWS · {AWS_KIND_LABEL[localSource.type]}</span>
                    <Badge
                      variant="outline"
                      className="shrink-0"
                      title="This source is only on this machine; the file keeps its own"
                    >
                      local
                    </Badge>
                  </div>
                </GridCell>
              )}
              {secrets && !localSource && (
                <GridCell>
                  <Select
                    value={(v.source?.type ?? "keychain") satisfies SourceKind}
                    disabled={isNew}
                    onValueChange={(kind: SourceKind) => {
                      if (kind === "keychain") {
                        updateVar(index, { source: null });
                        return;
                      }
                      // An AWS source needs its ids: the dialog asks, and its Done decides
                      // whether the source goes into the file or stays on this machine.
                      setSourceDialog({
                        index,
                        source: newSource(kind, v.source ?? null),
                        local: false,
                      });
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="h-8 w-full rounded-none border-0 shadow-none"
                      aria-label="Secret source"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="keychain">
                        {keychain ? "Keychain" : "Local file"}
                      </SelectItem>
                      {(Object.keys(AWS_KIND_LABEL) as AwsSource["type"][]).map((k) => (
                        <SelectItem key={k} value={k}>
                          AWS · {AWS_KIND_LABEL[k]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </GridCell>
              )}
              <GridCell>
                {v.secret && awsSource ? (
                  <div className="flex min-w-0 items-center gap-2 pr-1 pl-3">
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-xs"
                      title={sourceId(awsSource)}
                    >
                      {sourceSummary(awsSource)}
                    </span>
                    {ownProfiles[v.name] && (
                      <Badge
                        variant="outline"
                        className="shrink-0"
                        title="The AWS profile for this value, on this machine only"
                      >
                        {ownProfiles[v.name]}
                      </Badge>
                    )}
                    {awsSource.account && (
                      <Badge
                        variant="secondary"
                        className="shrink-0"
                        title="Account alias: each person maps it to one of their profiles"
                      >
                        {awsSource.account}
                      </Badge>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 shrink-0"
                      aria-label={`Edit the AWS source of ${v.name}`}
                      onClick={() =>
                        setSourceDialog({
                          index,
                          source: awsSource,
                          local: localSource !== undefined,
                        })
                      }
                    >
                      Edit…
                    </Button>
                  </div>
                ) : v.secret ? (
                  <div className="flex items-center gap-1 pr-1">
                    <CellInput
                      type={shown !== undefined ? "text" : "password"}
                      // Secret values are keyed by name, so a new secret needs its name first.
                      disabled={isNew}
                      placeholder={
                        isNew ? "enter a name first" : wasSet ? "•••••••• (stored)" : "unset"
                      }
                      value={pending[v.name] ?? shown ?? ""}
                      onChange={(e) => setPending((p) => ({ ...p, [v.name]: e.target.value }))}
                    />
                    {!isNew && !wasSet && pending[v.name] === undefined && (
                      <Badge variant="outline">unset</Badge>
                    )}
                    {wasSet && pending[v.name] === undefined && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        aria-label={shown !== undefined ? "Hide value" : "Reveal value"}
                        onClick={() => void reveal(v.name)}
                      >
                        {shown !== undefined ? <EyeOff /> : <Eye />}
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-1 pr-1">
                    {overrides[v.name] !== undefined ? (
                      <CellInput
                        aria-label={`${v.name} on this machine`}
                        placeholder="value on this machine"
                        title={`Only on this machine. The file has: ${v.value || "(empty)"}`}
                        value={overrides[v.name]}
                        onChange={(e) =>
                          edit(({ overrides: o }) => ({
                            overrides: { ...o, [v.name]: e.target.value },
                          }))
                        }
                      />
                    ) : (
                      <CellInput
                        placeholder="value"
                        value={v.value ?? ""}
                        onChange={(e) => updateVar(index, { value: e.target.value })}
                      />
                    )}
                    {overrides[v.name] !== undefined && (
                      <Badge
                        variant="outline"
                        className="shrink-0"
                        title={`The file keeps: ${v.value || "(empty)"}`}
                      >
                        local
                      </Badge>
                    )}
                    {!isNew && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className={cn(
                          "size-7 shrink-0",
                          overrides[v.name] === undefined && "text-muted-foreground",
                        )}
                        aria-label="Only on this machine"
                        aria-pressed={overrides[v.name] !== undefined}
                        title={
                          overrides[v.name] !== undefined
                            ? "Use the file's value again"
                            : "Only on this machine: keep this value out of the file (and git)"
                        }
                        disabled={!v.name.trim()}
                        onClick={() => toggleOverride(index, v)}
                      >
                        <Laptop />
                      </Button>
                    )}
                  </div>
                )}
              </GridCell>
              <GridCell center>
                {!isNew && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label="Remove variable"
                    onClick={() => {
                      rowIds.remove(rowIndex);
                      edit(({ draft: d, overrides: o }) => ({
                        draft: { ...d, variables: d.variables.filter((_, i) => i !== index) },
                        overrides: o[v.name] === undefined ? undefined : without(o, v.name),
                      }));
                    }}
                  >
                    <Trash2 />
                  </Button>
                )}
              </GridCell>
            </GridRow>
          );
        })}
      </GridTable>

      {(() => {
        const v = sourceDialog ? draft.variables[sourceDialog.index] : undefined;
        const name = v?.name ?? "";
        return (
          <AwsSourceDialog
            open={sourceDialog !== null && v !== undefined}
            onOpenChange={(o) => !o && setSourceDialog(null)}
            scope={scope}
            environment={original.name}
            variable={name}
            source={sourceDialog?.source ?? newSource("aws-secrets-manager", null)}
            local={sourceDialog?.local ?? false}
            fileSource={v?.source ?? null}
            profile={ownProfiles[name] ?? null}
            onDone={(source, profile, local) => {
              if (!sourceDialog || !v) return;
              if (local) {
                // The file stays as it is; this machine reads `source` instead.
                void saveLocalSource(name, source);
              } else {
                updateVar(sourceDialog.index, { source });
                if (localSources[name]) void saveLocalSource(name, null);
              }
              if (profile !== (ownProfiles[name] ?? null)) void saveOwnProfile(name, profile);
            }}
            onRemoveLocal={
              localSources[name] && sourceDialog?.local
                ? () => void saveLocalSource(name, null)
                : undefined
            }
          />
        );
      })()}
      <ConfirmDialog
        open={deleting}
        title={`Delete environment "${original.name}"?`}
        description="The environment file and its stored secret values will be deleted."
        confirmLabel="Delete"
        destructive
        onOpenChange={setDeleting}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
