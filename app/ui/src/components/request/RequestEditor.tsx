import { Loader2, Send, SquareTerminal } from "lucide-react";
import { useSubTab } from "@/stores/subTabs";
import { toast } from "sonner";
import { commands } from "@/bindings";
import { showError, unwrap } from "@/lib/api";
import { fromRust } from "@/lib/model";
import { useDialogs } from "@/stores/dialogs";
import { useUi } from "@/stores/ui";
import { useEffect } from "react";
import { CodeEditor } from "@/components/editor/CodeEditor";
import { VariablesContext } from "@/components/editor/variables";
import { useInspection } from "@/components/inspector/useInspection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { RequestModel as Request } from "@/lib/model";
import { queryParamsFromUrl, syncPathParams, urlWithQueryParams } from "@/lib/url";
import { type RequestTab, useTabs } from "@/stores/tabs";
import { ConflictBanner } from "@/components/doc/ConflictBanner";
import { AuthEditor } from "@/components/doc/AuthEditor";
import { DocsSection } from "@/components/doc/Markdown";
import { ScriptsSection, TestsNote, TextSection, VarsSection } from "@/components/doc/sections";
import type { Auth } from "@/bindings";
import { BodyEditor } from "./BodyEditor";
import { KeyValueTable } from "./KeyValueTable";
import { MethodSelect } from "./MethodSelect";
import { PathParamsTable } from "./PathParamsTable";

interface RequestEditorProps {
  dir: string;
  tab: RequestTab;
}

export function RequestEditor({ dir, tab }: RequestEditorProps) {
  const [subTab, setSubTab] = useSubTab(`request:${dir}:${tab.path}`, "params");
  const updateDraft = useTabs((s) => s.updateDraft);
  const send = useTabs((s) => s.send);
  const cancel = useTabs((s) => s.cancel);
  const request = tab.draft;
  const sending = tab.requestId !== null;
  const { report, variables } = useInspection(dir, tab.path, request);
  // The inspector drawer and its button live in the app shell; share the report with them.
  useEffect(() => {
    useUi.getState().setReport(report);
    return () => useUi.getState().setReport(null);
  }, [report]);
  const openCurlExport = useDialogs((s) => s.openCurlExport);

  /** Pasting a curl command into the URL bar turns this request into it (PLAN.md §11.3). */
  const pasteCurl = (text: string) => {
    if (!/^\s*curl(\.exe)?\s/.test(text)) return false;
    void unwrap(commands.importCurl(text)).then((result) => {
      const imported = fromRust(result.request);
      // Keep this request's identity (name, order, docs); take everything curl describes.
      update((r) => ({
        ...r,
        method: imported.method,
        url: imported.url,
        params: imported.params,
        headers: imported.headers,
        body: imported.body,
        auth: imported.auth.mode === "custom" ? imported.auth : r.auth,
        settings: imported.settings.timeoutMs ? imported.settings : r.settings,
      }));
      toast.success("Imported curl command", {
        description: result.warnings.length ? result.warnings.join("\n") : undefined,
      });
    }, showError);
    return true;
  };

  const update = (change: (r: Request) => Request) =>
    updateDraft<RequestTab>(dir, tab.path, change);

  // The URL is the source of truth for enabled query params and the list of path params.
  const setUrl = (url: string) =>
    update((r) => ({
      ...r,
      url,
      // The saved version is passed too, so typing a URL (during which a param can vanish
      // for a moment) doesn't lose saved descriptions.
      params: {
        query: queryParamsFromUrl(url, r.params.query, tab.original.params.query),
        path: syncPathParams(url, r.params.path, tab.original.params.path),
      },
    }));

  return (
    // Every editor below (URL, body, scripts, key/value cells) gets variable highlighting and
    // `{{` autocompletion from this.
    <VariablesContext.Provider value={variables}>
      <div className="flex h-full flex-col">
        <ConflictBanner dir={dir} tab={tab} />

        {/* In a narrow request pane (container query) Send shows only its icon, and below a
            minimum URL width the row wraps so the URL gets its own line. */}
        <div className="@container flex flex-wrap items-center gap-2 border-b p-2">
          <MethodSelect
            value={request.method}
            onChange={(method) => update((r) => ({ ...r, method }))}
          />
          {/* The editor floats over the content below, so it can grow downwards while editing
            without moving anything (see the single-line theme in CodeEditor). */}
          <div className="relative h-9 min-w-28 flex-1">
            <CodeEditor
              singleLine
              className="absolute inset-x-0 top-0 z-20 min-h-9 rounded-md border bg-background px-1 py-1.5 has-[.cm-focused]:shadow-md has-[.cm-focused]:ring-2 has-[.cm-focused]:ring-ring/40"
              placeholder="https://api.example.com/orders/:orderId"
              value={request.url}
              pathParams
              onChange={setUrl}
              onEnter={() => void send(dir, tab.path)}
              onPasteText={pasteCurl}
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            // Hidden in very narrow panes; also in the tab's and the tree's right-click menu.
            className="hidden size-9 shrink-0 @sm:inline-flex"
            title="Copy as curl"
            aria-label="Copy as curl"
            onClick={() => openCurlExport(dir, tab.path)}
          >
            <SquareTerminal />
          </Button>
          {sending ? (
            <Button
              variant="outline"
              aria-label="Cancel"
              onClick={() => void cancel(dir, tab.path)}
            >
              <Loader2 className="animate-spin" />
              <span className="hidden @md:inline">Cancel</span>
            </Button>
          ) : (
            <Button
              aria-label="Send"
              title="Send (Ctrl/Cmd+Enter)"
              onClick={() => void send(dir, tab.path)}
            >
              <Send />
              <span className="hidden @md:inline">Send</span>
            </Button>
          )}
        </div>

        <div className="flex min-h-0 flex-1">
          <Tabs value={subTab} onValueChange={setSubTab} className="min-h-0 min-w-0 flex-1 gap-0">
            <TabsList className="mx-2 mt-2">
              <TabsTrigger value="params">Params</TabsTrigger>
              <TabsTrigger value="body">Body</TabsTrigger>
              <TabsTrigger value="headers">
                Headers
                {request.headers.length > 0 && (
                  <span className="text-muted-foreground">({request.headers.length})</span>
                )}
              </TabsTrigger>
              <TabsTrigger value="auth">Auth</TabsTrigger>
              <TabsTrigger value="vars">Vars</TabsTrigger>
              <TabsTrigger value="script">Script</TabsTrigger>
              <TabsTrigger value="tests">Tests</TabsTrigger>
              <TabsTrigger value="docs">Docs</TabsTrigger>
              <TabsTrigger value="settings">Settings</TabsTrigger>
            </TabsList>

            <TabsContent value="params" className="overflow-auto p-3">
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">Query</h3>
              <KeyValueTable
                rows={request.params.query}
                onChange={(query) =>
                  update((r) => ({
                    ...r,
                    url: urlWithQueryParams(r.url, query),
                    params: { ...r.params, query },
                  }))
                }
              />
              <h3 className="mt-4 mb-2 text-xs font-medium text-muted-foreground">Path</h3>
              <PathParamsTable
                params={request.params.path}
                onChange={(path) => update((r) => ({ ...r, params: { ...r.params, path } }))}
              />
            </TabsContent>

            <TabsContent value="body" className="min-h-0 p-3">
              <BodyEditor
                body={request.body}
                onChange={(body) => update((r) => ({ ...r, body }))}
              />
            </TabsContent>

            <TabsContent value="headers" className="overflow-auto p-3">
              <KeyValueTable
                rows={request.headers}
                onChange={(headers) => update((r) => ({ ...r, headers }))}
                namePlaceholder="Header"
              />
            </TabsContent>

            <TabsContent value="auth" className="overflow-auto p-3">
              <AuthEditor
                auth={request.auth as Auth}
                canInherit
                context={{ dir, path: tab.path, request }}
                // `as`: the editor works with the generated type; see AuthEditor for why.
                onChange={(auth) => update((r) => ({ ...r, auth: auth as Request["auth"] }))}
              />
            </TabsContent>

            <TabsContent value="vars" className="overflow-auto p-3">
              <VarsSection
                highlightKey={`request:${dir}:${tab.path}`}
                vars={request.vars}
                onChange={(vars) => update((r) => ({ ...r, vars }))}
              />
            </TabsContent>

            <TabsContent value="script" className="min-h-0 p-3">
              <ScriptsSection
                scripts={request.scripts}
                onChange={(scripts) => update((r) => ({ ...r, scripts }))}
              />
            </TabsContent>

            <TabsContent value="tests" className="min-h-0 p-3">
              <TextSection
                value={request.tests}
                note={<TestsNote />}
                examples="tests"
                language="javascript"
                onChange={(tests) => update((r) => ({ ...r, tests }))}
              />
            </TabsContent>

            <TabsContent value="docs" className="min-h-0 p-3">
              <DocsSection
                value={request.docs}
                note="Markdown, saved in the request file."
                onChange={(docs) => update((r) => ({ ...r, docs }))}
              />
            </TabsContent>

            <TabsContent value="settings" className="overflow-auto p-3">
              <label className="flex max-w-sm flex-col gap-1 text-sm">
                Timeout (ms)
                <Input
                  type="number"
                  min={1}
                  className="h-8"
                  placeholder="Inherit from folder / collection (default 30000)"
                  value={request.settings.timeoutMs ?? ""}
                  onChange={(e) => {
                    const value =
                      e.target.value === "" ? null : Math.max(1, Number(e.target.value));
                    update((r) => ({ ...r, settings: { ...r.settings, timeoutMs: value } }));
                  }}
                />
              </label>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </VariablesContext.Provider>
  );
}
