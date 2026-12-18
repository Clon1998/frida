import { CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { type ApiError, type AwsSourceCheck, commands, type EnvScope } from "@/bindings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toApiError, unwrap } from "@/lib/api";
import { type AwsSource, KINDS, newSource, sourceSummary } from "@/lib/awsSource";
import { useWorkspace } from "@/stores/workspace";
import { cn } from "cn";
import { AwsLogin } from "./AwsLogin";
import { useAwsProfiles } from "./useAwsProfiles";

const DEFAULT = "__default__";

/**
 * Configures where an AWS-backed secret comes from (PLAN.md M26): the kind, its ids (or ARNs),
 * the region, the profile that reads it on this machine and the shared account alias, with a
 * "Test" that reads it once. The source goes into the environment draft (saved with it), the
 * profile into local state right away.
 */
export function AwsSourceDialog({
  open,
  onOpenChange,
  scope,
  environment,
  variable,
  source,
  local,
  fileSource,
  profile,
  onDone,
  onRemoveLocal,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: EnvScope;
  /** The environment's saved name (profiles are kept under it). */
  environment: string;
  variable: string;
  source: AwsSource;
  /** The source is (or will be) only on this machine, not in the file. */
  local: boolean;
  /** What the file says, for the explanation of "only on this machine". */
  fileSource: AwsSource | null;
  /** This value's own profile on this machine, if any. */
  profile: string | null;
  onDone: (source: AwsSource, profile: string | null, local: boolean) => void;
  /** Shown when editing a source that is only on this machine: go back to the file's. */
  onRemoveLocal?: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Taller than the smallest window (800×500): the dialog scrolls, the footer stays. */}
      <DialogContent className="sm:max-w-xl">
        {/* Mounted only while open, so it starts from the row's current source each time. */}
        {open && (
          <SourceForm
            scope={scope}
            environment={environment}
            variable={variable}
            initial={source}
            initialLocal={local}
            fileSource={fileSource}
            initialProfile={profile}
            onCancel={() => onOpenChange(false)}
            onDone={(s, p, l) => {
              onDone(s, p, l);
              onOpenChange(false);
            }}
            onRemoveLocal={
              onRemoveLocal &&
              (() => {
                onRemoveLocal();
                onOpenChange(false);
              })
            }
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SourceForm({
  scope,
  environment,
  variable,
  initial,
  initialLocal,
  fileSource,
  initialProfile,
  onCancel,
  onDone,
  onRemoveLocal,
}: {
  scope: EnvScope;
  environment: string;
  variable: string;
  initial: AwsSource;
  initialLocal: boolean;
  fileSource: AwsSource | null;
  initialProfile: string | null;
  onCancel: () => void;
  onDone: (source: AwsSource, profile: string | null, local: boolean) => void;
  onRemoveLocal?: () => void;
}) {
  const [source, setSource] = useState<AwsSource>(initial);
  const [local, setLocal] = useState(initialLocal);
  const [ownProfile, setOwnProfile] = useState<string | null>(initialProfile);
  // A JSON field was asked for: also true while the field name is still empty.
  const [pickField, setPickField] = useState(
    initial.type === "aws-secrets-manager" && (initial.jsonKey ?? null) !== null,
  );
  const profiles = useAwsProfiles();
  const accounts = useWorkspace((s) => s.settings?.awsAccounts) ?? {};
  const [envProfile, setEnvProfile] = useState<string | null>(null);
  const [check, setCheck] = useState<
    | { state: "idle" }
    | { state: "running" }
    | { state: "ok"; result: AwsSourceCheck; profile: string }
    | { state: "failed"; error: ApiError }
  >({ state: "idle" });

  useEffect(() => {
    void unwrap(commands.getAwsProfile(scope, environment)).then(setEnvProfile, () => {});
  }, [scope, environment]);

  // `{ ...source, field }` keeps the type: each branch below only sets fields of its own kind.
  const set = (patch: Partial<AwsSource>) => {
    setSource((s) => ({ ...s, ...patch }) as AwsSource);
    setCheck({ state: "idle" });
  };
  const optional = (value: string) => value.trim() || null;

  const alias = source.account?.trim() || null;
  /** The profile reading this value when nothing is chosen for it, and why. */
  const fallback = alias
    ? { profile: accounts[alias] ?? null, why: `the profile for the account “${alias}”` }
    : { profile: envProfile, why: "the environment's profile" };
  const effectiveProfile = ownProfile ?? fallback.profile;

  /** The ids are filled in: enough to test (which also lists a JSON secret's fields). */
  const canTest =
    source.type === "aws-secrets-manager"
      ? source.secretId.trim() !== ""
      : source.type === "cognito-client-secret"
        ? source.userPoolId.trim() !== "" && source.clientId.trim() !== ""
        : source.apiKeyId.trim() !== "";
  const complete =
    canTest &&
    (source.type !== "aws-secrets-manager" || !pickField || (source.jsonKey ?? "").trim() !== "");

  const result = (): AwsSource =>
    source.type === "aws-secrets-manager"
      ? { ...source, jsonKey: pickField ? optional(source.jsonKey ?? "") : null }
      : source;

  const test = async () => {
    setCheck({ state: "running" });
    try {
      const checked = await unwrap(
        commands.checkAwsSource(scope, environment, variable, result(), ownProfile),
      );
      setCheck({ state: "ok", result: checked, profile: effectiveProfile ?? "" });
    } catch (e) {
      setCheck({ state: "failed", error: toApiError(e) });
    }
  };

  const fields = check.state === "ok" ? check.result.fields : [];

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) onDone(result(), ownProfile, local);
      }}
    >
      <DialogHeader>
        <DialogTitle>
          AWS source of <code className="font-mono">{variable || "this secret"}</code>
        </DialogTitle>
        <DialogDescription>
          The environment file only says where the value is. Everyone reads it with their own AWS
          profile; the value is never written to disk.
        </DialogDescription>
      </DialogHeader>

      {/* Where the source itself is saved: for everyone, or only for me (PLAN.md M26). */}
      <fieldset className="flex flex-col gap-1.5 text-sm">
        <legend className="mb-1.5 text-sm font-medium">Saved</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="saved" checked={!local} onChange={() => setLocal(false)} />
          Shared with the team, in the environment file
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="saved" checked={local} onChange={() => setLocal(true)} />
          Only on this machine, e.g. your own API key or app client
        </label>
        {local && (
          <p className="ml-6 text-xs text-muted-foreground">
            {fileSource
              ? `Teammates keep the file's source (${sourceSummary(fileSource)}). `
              : "Teammates enter their own value, or set up their own source. "}
            frida-run on CI ignores sources that are only on your machine.
          </p>
        )}
      </fieldset>

      {/* The kind, as a row of choices: all three visible, the difference explained below. */}
      <div role="radiogroup" aria-label="Kind" className="grid gap-2 sm:grid-cols-3">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            role="radio"
            aria-checked={source.type === k.value}
            onClick={() => {
              if (source.type === k.value) return;
              setSource(newSource(k.value, source));
              setPickField(false);
              setCheck({ state: "idle" });
            }}
            className={cn(
              "rounded-md border px-3 py-2 text-left text-sm",
              source.type === k.value
                ? "border-primary bg-primary/5 font-medium"
                : "text-muted-foreground hover:bg-accent",
            )}
          >
            {k.label}
          </button>
        ))}
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">
        {KINDS.find((k) => k.value === source.type)?.hint}
      </p>

      {source.type === "aws-secrets-manager" && (
        <>
          <Field label="Secret name or ARN">
            <Input
              autoFocus
              className="font-mono text-xs"
              spellCheck={false}
              placeholder="shop/dev/orders-db or arn:aws:secretsmanager:…"
              value={source.secretId}
              onChange={(e) => set({ secretId: e.target.value })}
            />
          </Field>
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-1.5 text-sm font-medium">Value</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="value"
                checked={!pickField}
                onChange={() => {
                  setPickField(false);
                  setCheck({ state: "idle" });
                }}
              />
              The whole secret (plain text)
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="value"
                checked={pickField}
                onChange={() => {
                  setPickField(true);
                  setCheck({ state: "idle" });
                }}
              />
              One field of a JSON secret
            </label>
            {pickField && (
              <div className="ml-6 flex flex-col gap-2">
                <Input
                  aria-label="Field"
                  className="font-mono text-xs"
                  spellCheck={false}
                  placeholder="password"
                  value={source.jsonKey ?? ""}
                  onChange={(e) => set({ jsonKey: e.target.value })}
                />
                {fields.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    Test lists the secret&apos;s fields to choose from.
                  </p>
                )}
              </div>
            )}
          </fieldset>
        </>
      )}

      {source.type === "cognito-client-secret" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="User pool id or ARN">
            <Input
              autoFocus
              className="font-mono text-xs"
              spellCheck={false}
              placeholder="eu-central-1_AbC123"
              value={source.userPoolId}
              onChange={(e) => set({ userPoolId: e.target.value })}
            />
          </Field>
          <Field label="App client id">
            <Input
              className="font-mono text-xs"
              spellCheck={false}
              placeholder="4tq1example"
              value={source.clientId}
              onChange={(e) => set({ clientId: e.target.value })}
            />
          </Field>
        </div>
      )}

      {source.type === "api-gateway-key" && (
        <Field label="API key id or ARN">
          <Input
            autoFocus
            className="font-mono text-xs"
            spellCheck={false}
            placeholder="a1b2c3d4e5 or arn:aws:apigateway:…:/apikeys/…"
            value={source.apiKeyId}
            onChange={(e) => set({ apiKeyId: e.target.value })}
          />
        </Field>
      )}

      <Field label="Region (optional)">
        <Input
          className="font-mono text-xs"
          spellCheck={false}
          placeholder={
            source.type === "cognito-client-secret"
              ? "from the ARN or the user pool id"
              : "from the ARN, else the profile's"
          }
          value={source.region ?? ""}
          onChange={(e) => set({ region: optional(e.target.value) })}
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Profile on this machine"
          hint="Not saved in the file: profile names differ from person to person."
        >
          <Select
            value={ownProfile ?? DEFAULT}
            onValueChange={(v) => {
              setOwnProfile(v === DEFAULT ? null : v);
              setCheck({ state: "idle" });
            }}
          >
            <SelectTrigger aria-label="Profile on this machine" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT}>
                {fallback.profile
                  ? `${fallback.profile} (${fallback.why})`
                  : `Default: ${fallback.why}`}
              </SelectItem>
              {(profiles ?? []).map((p) => (
                <SelectItem key={p.name} value={p.name}>
                  {p.name}
                  {p.sso ? " · SSO" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field
          label="Account alias (optional, shared)"
          hint="Saved in the file. Each teammate maps it to one of their profiles once."
        >
          <Input
            spellCheck={false}
            placeholder="shared-services"
            value={source.account ?? ""}
            onChange={(e) => set({ account: optional(e.target.value) })}
          />
        </Field>
      </div>

      <CheckResult
        check={check}
        pickField={pickField}
        jsonKey={source.type === "aws-secrets-manager" ? source.jsonKey : null}
        onPick={(field) => set({ jsonKey: field })}
        onRetry={() => void test()}
      />

      {/* Stays in view while the form scrolls in a short window. */}
      <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 border-t bg-background px-6 py-3 sm:justify-between">
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!canTest || check.state === "running"}
            onClick={() => void test()}
          >
            {check.state === "running" && <Loader2 className="animate-spin" />}
            Test
          </Button>
          {onRemoveLocal && (
            <Button
              type="button"
              variant="ghost"
              title={
                fileSource
                  ? "Use the file's source again"
                  : "Go back to entering the value (keychain)"
              }
              onClick={onRemoveLocal}
            >
              Remove my source
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={!complete}>
            Done
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

/** What "Test" found: success with the region and JSON fields to pick, or the error and fix. */
function CheckResult({
  check,
  pickField,
  jsonKey,
  onPick,
  onRetry,
}: {
  check:
    | { state: "idle" }
    | { state: "running" }
    | { state: "ok"; result: AwsSourceCheck; profile: string }
    | { state: "failed"; error: ApiError };
  pickField: boolean;
  jsonKey: string | null;
  onPick: (field: string) => void;
  /** Tests again, after logging in. */
  onRetry: () => void;
}) {
  if (check.state === "ok") {
    const { result, profile } = check;
    return (
      <div className="flex flex-col gap-2 rounded-md border border-success/40 bg-success/5 px-3 py-2 text-sm">
        <p className="flex items-center gap-2">
          <CheckCircle2 className="size-4 shrink-0 text-success" />
          Read with the profile <code className="font-mono text-xs">{profile}</code>
          {result.region ? (
            <>
              {" "}
              in <code className="font-mono text-xs">{result.region}</code>
            </>
          ) : null}
          .
        </p>
        {result.fields.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">
              {pickField ? "Fields:" : "It is JSON with the fields:"}
            </span>
            {result.fields.map((f) => (
              <button
                key={f}
                type="button"
                disabled={!pickField}
                aria-pressed={pickField && jsonKey === f}
                onClick={() => onPick(f)}
                className={cn(
                  "rounded border px-1.5 py-0.5 font-mono text-xs",
                  pickField && jsonKey === f
                    ? "border-primary bg-primary/10"
                    : pickField
                      ? "hover:bg-accent"
                      : "opacity-70",
                )}
              >
                {f}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  if (check.state === "failed") {
    const { error } = check;
    return (
      <div className="flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
        <p className="text-destructive">{error.message}</p>
        {error.hint && <p className="text-xs text-muted-foreground">{error.hint}</p>}
        {error.aws && (
          <AwsLogin
            profile={error.aws.loginProfile}
            command={error.aws.fixCommand}
            onLoggedIn={onRetry}
          />
        )}
      </div>
    );
  }
  return null;
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      {label}
      {children}
      {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}
