import { open } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { commands, type ImportSummary, type OpenApiGrouping } from "@/bindings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { FileDropZone } from "@/components/workspace/FileDropZone";
import { toApiError, unwrap } from "@/lib/api";
import { dropKindOf, OPENAPI_EXTENSIONS } from "@/lib/importDrop";
import { useDialogs } from "@/stores/dialogs";
import { type ImportKind, useWorkspace } from "@/stores/workspace";

type Step =
  | { kind: "pick" }
  | { kind: "preview"; file: string; summary: ImportSummary }
  | { kind: "done"; summary: ImportSummary };

const TEXTS: Record<
  ImportKind,
  { title: string; intro: string; choose: string; dropHint: string }
> = {
  openapi: {
    title: "Import OpenAPI",
    intro: "Creates a new collection from an OpenAPI 3.0 or 3.1 file (YAML or JSON).",
    choose: "Choose file…",
    dropHint: "or drop the file here",
  },
  bruno: {
    title: "Import Bruno collection",
    intro:
      "Creates a new collection from a Bruno collection folder (.bru files or the YAML format) or Bruno's collection zip. The Bruno files are not changed.",
    choose: "Choose folder…",
    dropHint: "or drop the folder or .zip here",
  },
};

/**
 * "Import OpenAPI…" / "Import Bruno collection…": choose the source, see what it will create,
 * choose where, import, then see the summary (counts, secrets to fill in, warnings).
 * PLAN.md §11.1 and §11.2.
 */
export function ImportCollectionDialog() {
  const request = useDialogs((s) => s.collectionImport);
  const close = useDialogs((s) => s.close);
  return (
    <Dialog open={request !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted only while open, so every import starts fresh. */}
        {request && <ImportFlow kind={request.kind} source={request.source} onClose={close} />}
      </DialogContent>
    </Dialog>
  );
}

function ImportFlow({
  kind,
  source,
  onClose,
}: {
  kind: ImportKind;
  /** A file or folder dropped onto the window: previewed right away. */
  source?: string;
  onClose: () => void;
}) {
  const importCollection = useWorkspace((s) => s.importCollection);
  const texts = TEXTS[kind];
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // OpenAPI only: folders from the URL paths (like Postman and Bruno) or from the tags.
  const [grouping, setGrouping] = useState<OpenApiGrouping>("paths");
  // OpenAPI only: a spec URL to download instead of a file.
  const [url, setUrl] = useState("");
  // Opened with a dropped file: its preview is loading right away.
  const [loading, setLoading] = useState(source !== undefined);

  /** `file`: a path, or for OpenAPI also an `http(s)://` URL (downloaded by Rust). */
  const loadPreview = (file: string, grouping: OpenApiGrouping) =>
    unwrap(
      kind === "openapi" ? commands.previewOpenapi(file, grouping) : commands.previewBruno(file),
    )
      .then((summary) => setStep({ kind: "preview", file, summary }))
      .catch((e: unknown) => setError(toApiError(e).message))
      .finally(() => setLoading(false));

  const preview = async (file: string, grouping: OpenApiGrouping) => {
    setError(null);
    setLoading(true);
    await loadPreview(file, grouping);
  };

  // Opened by dropping a file onto the window: show its preview right away.
  useEffect(() => {
    if (source) void loadPreview(source, "paths");
    // Only once, for the file the dialog was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickFile = async () => {
    const file =
      kind === "openapi"
        ? await open({
            title: "Choose an OpenAPI file",
            filters: [{ name: "OpenAPI", extensions: OPENAPI_EXTENSIONS }],
          })
        : await open({ directory: true, title: "Choose the Bruno collection folder" });
    if (typeof file !== "string") return;
    await preview(file, grouping);
  };

  /** Bruno only: the zip of "Share → Bruno Collection (ZIP)". */
  const pickZip = async () => {
    const file = await open({
      title: "Choose the Bruno collection zip",
      filters: [{ name: "Bruno collection zip", extensions: ["zip"] }],
    });
    if (typeof file === "string") await preview(file, grouping);
  };

  /** A file or folder dragged onto the window: the same as choosing it. */
  const dropFile = (paths: string[]) => {
    const [file] = paths;
    if (paths.length !== 1 || !file) {
      setError(`Drop a single ${kind === "openapi" ? "file" : "folder or .zip"}.`);
      return;
    }
    if (kind === "openapi" && dropKindOf(file) !== "openapi") {
      setError("That isn't an OpenAPI file. Drop a .yaml, .yml or .json file.");
      return;
    }
    void preview(file, grouping);
  };

  const pickTarget = async () => {
    const dir = await open({ directory: true, title: "Folder for the new collection" });
    if (typeof dir === "string") setTarget(dir);
  };

  const runImport = async (file: string) => {
    setBusy(true);
    setError(null);
    try {
      setStep({ kind: "done", summary: await importCollection(kind, file, target, grouping) });
    } catch (e) {
      setError(toApiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{step.kind === "done" ? "Imported" : texts.title}</DialogTitle>
        <DialogDescription>
          {step.kind === "pick" && texts.intro}
          {step.kind === "preview" && step.file}
          {step.kind === "done" && `“${step.summary.collectionName}” was added to the workspace.`}
        </DialogDescription>
      </DialogHeader>

      {step.kind === "pick" && (
        <FileDropZone
          label={texts.choose}
          dropHint={texts.dropHint}
          onChoose={() => void pickFile()}
          onDrop={dropFile}
        />
      )}

      {step.kind === "pick" && kind === "bruno" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">or a collection exported as a zip</span>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void pickZip()}>
            Choose .zip…
          </Button>
        </div>
      )}

      {step.kind === "pick" && kind === "openapi" && (
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void preview(url.trim(), grouping);
          }}
        >
          <span className="text-muted-foreground">or from a URL</span>
          <Input
            className="h-8 min-w-0 flex-1"
            aria-label="OpenAPI URL"
            placeholder="https://api.example.com/openapi.yaml"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={loading || !/^https?:\/\/\S+$/.test(url.trim())}
          >
            {loading ? "Downloading…" : "Load"}
          </Button>
        </form>
      )}

      {step.kind !== "pick" && <SummaryView summary={step.summary} done={step.kind === "done"} />}

      {step.kind === "preview" && kind === "openapi" && (
        <div className="flex items-center gap-2 text-sm">
          <p className="font-medium">Folders from</p>
          <Select
            value={grouping}
            onValueChange={(value) => {
              const next = value as OpenApiGrouping;
              setGrouping(next);
              void preview(step.file, next);
            }}
          >
            <SelectTrigger size="sm" className="w-56" aria-label="Folders from">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="paths">URL paths (/legs/resolve → legs › resolve)</SelectItem>
              <SelectItem value="tags">Tags (one folder per tag)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {step.kind === "preview" && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">Save the collection in</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">
              {target ?? "collections/ in the workspace (default)"}
            </code>
            <Button variant="outline" size="sm" onClick={() => void pickTarget()}>
              Choose…
            </Button>
            {target && (
              <Button variant="ghost" size="sm" onClick={() => setTarget(null)}>
                Default
              </Button>
            )}
          </div>
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      <DialogFooter>
        {step.kind === "preview" ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void runImport(step.file)}>
              Import
            </Button>
          </>
        ) : (
          <Button variant={step.kind === "done" ? "default" : "ghost"} onClick={onClose}>
            {step.kind === "done" ? "Done" : "Cancel"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function SummaryView({ summary, done }: { summary: ImportSummary; done: boolean }) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        <span className="font-medium">{summary.collectionName}</span>: {summary.requests} requests
        {summary.folders > 0 && ` in ${summary.folders} folders`}
        {summary.environments > 0 && `, ${summary.environments} environment(s)`}
        {summary.baseUrl && (
          <>
            , base URL <code className="text-xs">{summary.baseUrl}</code> in a <code>default</code>{" "}
            environment
          </>
        )}
        .
      </p>
      {summary.secretsToFill.length > 0 && (
        <p className="flex gap-2">
          <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            {done ? "Fill in" : "Will need"} these secrets in the environment editor:{" "}
            {summary.secretsToFill.map((s) => (
              <code key={s} className="mr-1 text-xs">
                {s}
              </code>
            ))}
          </span>
        </p>
      )}
      {summary.warnings.length > 0 && (
        <div className="max-h-48 overflow-auto rounded-md border bg-warning/5 p-2">
          <p className="mb-1 flex items-center gap-1 font-medium text-warning">
            <AlertTriangle className="size-4" /> {summary.warnings.length} warnings
          </p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            {summary.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
