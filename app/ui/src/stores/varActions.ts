import { toast } from "sonner";
import { commands, type EnvScope, type KeyValue } from "@/bindings";
import { showError, unwrap } from "@/lib/api";
import { forDisk } from "@/lib/envs";
import { type Complete, fromRust } from "@/lib/model";
import { editorKey, targetLabel, updateRow, type VarTarget } from "@/lib/varTargets";
import { envDraftKey, type EnvVar, normalizeEnv, useEnvs } from "./envs";
import { useSubTabs } from "./subTabs";
import { ENVIRONMENTS_TAB, isDirty, isDocument, useTabs } from "./tabs";
import { useUi } from "./ui";

/**
 * "Go to" and "Edit" for a variable, from the hover tooltip in the editors and from the
 * inspector (PLAN.md §5.4, M27): they open, or change, the place that defines it.
 */

/**
 * Opens the editor of `target` on its variables and flashes the row of `name`. A secret
 * opens the environment's Secrets tab.
 */
export async function goToVariable(dir: string, target: VarTarget, name: string, secret = false) {
  const key = editorKey(target, dir);
  const tabs = useTabs.getState();
  switch (target.kind) {
    case "request":
    case "folder":
      useSubTabs.getState().set(key, "vars");
      await tabs.openTab(dir, target.path);
      break;
    case "collection":
      useSubTabs.getState().set(key, "vars");
      await tabs.openTab(dir, "");
      break;
    case "env": {
      const kind = target.scope.kind;
      const envs = useEnvs.getState();
      envs.setEditorScope(kind);
      envs.setEditorSelected(kind, target.env);
      useSubTabs.getState().set(key, secret ? "secrets" : "vars");
      await tabs.openTab(dir, ENVIRONMENTS_TAB);
      break;
    }
  }
  useUi.getState().highlightRow(key, name);
}

/**
 * Whether the secret `name` of an environment can get a new value here: only a keychain
 * secret. One read from AWS (a source in the file or only on this machine) is changed in its
 * source dialog instead.
 */
export async function secretEditable(target: VarTarget, name: string): Promise<boolean> {
  if (target.kind !== "env") return false;
  try {
    const [list, local] = await Promise.all([
      unwrap(commands.listEnvironments(target.scope)),
      unwrap(commands.getAwsSecretSources(target.scope, target.env)),
    ]);
    const env = list.find((e) => e.environment.name === target.env)?.environment;
    const variable = env?.variables?.find((v) => v.name.trim() === name && v.enabled !== false);
    return variable?.secret === true && !variable.source && !(name in local);
  } catch {
    return false;
  }
}

/** Where a variable that isn't defined yet can be added, most specific first. */
export function addTargets(dir: string, requestPath: string | null): VarTarget[] {
  const { activeCollection, activeGlobal } = useEnvs.getState();
  return [
    ...(activeCollection
      ? [
          {
            kind: "env" as const,
            scope: { kind: "collection" as const, dir },
            env: activeCollection,
          },
        ]
      : []),
    ...(requestPath ? [{ kind: "request" as const, path: requestPath }] : []),
    { kind: "collection" as const },
    ...(activeGlobal
      ? [{ kind: "env" as const, scope: { kind: "global" as const }, env: activeGlobal }]
      : []),
  ];
}

/**
 * Sets `name` to `value` where `target` defines it (or adds it there). It is saved right
 * away, unless that place has unsaved edits open: then the change joins them, to be saved
 * with them. A plain environment value kept only on this machine stays there; a secret goes
 * to the keychain. Returns whether it worked (errors are shown).
 */
export async function saveVariable(
  dir: string,
  target: VarTarget,
  name: string,
  value: string,
  secret = false,
): Promise<boolean> {
  try {
    const outcome =
      target.kind === "env"
        ? await saveEnvValue(dir, target.scope, target.env, name, value, secret)
        : await saveDocValue(dir, target, name, value);
    const where = targetLabel(target);
    if (outcome === "draft") {
      toast.info(`Changed {{${name}}} in the unsaved edits of ${where}`, {
        description: "Save there to keep it.",
      });
    } else {
      toast.success(`Saved {{${name}}} in ${where}`);
    }
    // The inspector and the editors' highlighting resolve again.
    useEnvs.setState((s) => ({ version: s.version + 1 }));
    return true;
  } catch (e) {
    showError(e);
    return false;
  }
}

type KeyValueRow = Complete<KeyValue>;

/** A request's, a folder's or the collection's vars. */
async function saveDocValue(
  dir: string,
  target: Exclude<VarTarget, { kind: "env" }>,
  name: string,
  value: string,
): Promise<"saved" | "draft"> {
  const change = (vars: KeyValueRow[]) =>
    updateRow(vars, name, (row) => ({ ...row, value }), { name, value, enabled: true });
  const path = target.kind === "collection" ? "" : target.path;

  const tabs = useTabs.getState();
  const tab = tabs.byCollection[dir]?.tabs.find((t) => t.path === path);
  if (tab && isDocument(tab)) {
    // Open in a tab: edit it there, so the tab and the file can't disagree.
    const hadEdits = isDirty(tab);
    tabs.updateDraft(dir, path, (doc) => ({ ...doc, vars: change(doc.vars) }));
    if (hadEdits) return "draft";
    await tabs.save(dir, path);
    return "saved";
  }
  switch (target.kind) {
    case "request": {
      const request = fromRust(await unwrap(commands.readRequest(dir, path)));
      await unwrap(commands.saveRequest(dir, path, { ...request, vars: change(request.vars) }));
      break;
    }
    case "folder": {
      const folder = fromRust(await unwrap(commands.readFolder(dir, path)));
      await unwrap(commands.saveFolder(dir, path, { ...folder, vars: change(folder.vars) }));
      break;
    }
    case "collection": {
      const collection = fromRust(await unwrap(commands.readCollection(dir)));
      await unwrap(commands.saveCollection(dir, { ...collection, vars: change(collection.vars) }));
      break;
    }
  }
  return "saved";
}

/** An environment's value, local override or keychain secret. */
async function saveEnvValue(
  dir: string,
  scope: EnvScope,
  envName: string,
  name: string,
  value: string,
  secret: boolean,
): Promise<"saved" | "draft"> {
  const info = (await unwrap(commands.listEnvironments(scope))).find(
    (e) => e.environment.name === envName,
  );
  if (!info) throw new Error(`The environment "${envName}" no longer exists.`);
  const saved = normalizeEnv(info.environment);
  const added: EnvVar = { name, value, secret: false, source: null, enabled: true };
  const withValue = (variables: EnvVar[]) =>
    updateRow(variables, name, (v) => ({ ...v, value }), added);

  // Unsaved edits in the environment editor: the change joins them.
  const key = envDraftKey(scope, envName);
  const envs = useEnvs.getState();
  const stored = envs.editorDrafts[key];
  if (stored) {
    const overrides = stored.overrides ?? info.overrides;
    if (secret) {
      envs.setEditorDraft(key, { ...stored, pending: { ...stored.pending, [name]: value } });
    } else if (overrides[name] !== undefined) {
      envs.setEditorDraft(key, { ...stored, overrides: { ...overrides, [name]: value } });
    } else {
      const draft = { ...stored.draft, variables: withValue(stored.draft.variables) };
      envs.setEditorDraft(key, { ...stored, draft });
    }
    return "draft";
  }

  if (secret) {
    await unwrap(commands.setSecret(scope, envName, name, value));
  } else if (info.overrides[name] !== undefined) {
    // Kept on this machine only (PLAN.md M24): the shared file stays as it is.
    await unwrap(commands.setEnvOverrides(scope, envName, { ...info.overrides, [name]: value }));
  } else {
    const env = { ...saved, variables: withValue(saved.variables) };
    await unwrap(commands.saveEnvironment(scope, envName, forDisk(env)));
  }
  if (envs.dir === dir) await envs.load(dir);
  return "saved";
}
