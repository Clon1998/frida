# Frida — Implementation Plan

> **Frida** — *Fast Request Inspector for Developer APIs*.
> A local-first, git-friendly desktop HTTP client (Bruno/Postman alternative) written in Rust.

This document is the source of truth for scope, architecture and milestones. Work through the
milestones in order. Tick the checkboxes as items are completed and keep this file up to date when
decisions change.

---

## 1. Goals and non-goals

### Goals
- Desktop app for **macOS, Linux and Windows**. Client only, no server component, no account, no cloud sync.
- Bruno-like concepts: **Workspaces → Collections → Folders → Requests**.
- Everything a team shares is stored as **plain YAML files in a git repo** (one file per request, clean diffs).
- **Secrets never land in git**. Only their names do. Values live in the OS keychain or come from AWS Secrets Manager.
- First-class **environments**: one global environment layer (workspace) plus a per-collection layer.
- **Variable inspector** that shows every variable a request uses, its resolved value and which layer it came from.
- Built-in **auth**: Basic, Bearer, API key (header/query), OAuth2 (client credentials, auth code + PKCE, password). Combinations such as OAuth2 + API key are supported.
- **Pre/post request scripts and tests** in JavaScript, with an API that is a compatible subset of Bruno's `bru`/`req`/`res`.
- **Importers**: OpenAPI 3.0/3.1 (from file), Bruno collections, curl commands (paste).
- **curl export** for sharing.
- A **small git panel** (status, diff, stage, commit, push, pull, branch switch).
- **AWS integration**: Secrets Manager references as env values, and a Cognito preset for OAuth2.

### Non-goals (for now)
- WebSockets, GraphQL, gRPC, MCP, SSE.
- PAC files (the system proxy is read without PAC; M16 checked this). Enter such a proxy manually.
- Git merge or conflict resolution UI. Conflicts are resolved in the user's normal git tooling.
- Postman import.
- Cloud sync, accounts, telemetry.
- Code signing for Windows and Linux. (macOS signing is done in M13, auto-update is planned as M14.)

---

## 2. Tech stack

| Concern | Choice | Notes |
|---|---|---|
| App shell | **Tauri 2.x** | Rust backend plus a web UI in the system webview. No server. Small binaries. |
| UI | **React + TypeScript + Vite** | Patrick knows React. Keep the UI thin and put all logic in Rust. |
| UI components | Tailwind CSS + shadcn/ui (Radix) | Supports dark and light themes, following the OS. |
| Editors | **CodeMirror 6** | Body, scripts, tests and the read-only response viewer. Add `{{var}}` highlighting and a hover tooltip. |
| UI state | Zustand | |
| Drag and drop | dnd-kit | Sidebar reordering. |
| Rust ↔ TS types | **tauri-specta** (specta) | Generate TS bindings for all commands and models. No hand-written duplicate types. |
| Async runtime | tokio | |
| HTTP | **reqwest** (rustls) + reqwest_cookie_store | Custom CA, an option to skip TLS verification, timeouts. |
| Serialization | serde, serde_yaml (or maintained fork, verify), serde_json | |
| Errors / logging | thiserror (libs), anyhow (app), tracing | |
| File watching | notify | Pick up external changes (git pull, editor edits). |
| Secrets | **keyring** crate | macOS Keychain, Windows Credential Manager, Linux Secret Service. Fall back to a local encrypted file. |
| Scripting | **rquickjs** (QuickJS) | Sandboxed, with time and memory limits. |
| AWS | aws-config + aws-sdk-secretsmanager | Standard credential chain with an explicit profile. |
| Git | **shell out to system `git`** | Reuses the user's SSH keys and credential helpers. |
| History | rusqlite (bundled) | Local only. |
| OpenAPI | evaluate `oas3` / `openapiv3`. Must support 3.0 and 3.1. | Fallback: parse into `serde_json::Value` and walk it. |
| Bruno `.bru` parsing | winnow or nom | Hand-written parser for the block format. |
| curl import | shell-words + custom flag parser | |
| Paths | directories crate | App data and config dirs per OS. |

> Before adding dependencies, check the current versions and maintenance status. The versions above are not pinned on purpose.

---

## 3. Repository layout

```
frida/
├── Cargo.toml                 # cargo workspace
├── CLAUDE.md
├── PLAN.md
├── crates/
│   ├── frida-core/            # domain model, YAML storage, var resolution, request building,
│   │                          # HTTP execution, auth, codegen, importers (openapi, bruno, curl), history
│   ├── frida-script/          # QuickJS sandbox + bru/req/res/test/expect API
│   ├── frida-secrets/         # keychain store + secret provider trait + AWS Secrets Manager provider
│   ├── frida-git/             # thin wrapper over the git CLI
│   └── frida-cli/             # (later) headless runner — create the crate only in the CLI milestone
├── app/
│   ├── src-tauri/             # Tauri commands only: thin glue that calls the crates
│   └── ui/                    # React/TS frontend
├── site/                      # website: landing page + docs/ (Astro Starlight, GitHub Pages)
├── testdata/                  # sample collections, openapi specs, .bru files, curl commands
└── .github/workflows/         # CI (lint, test, build for 3 OSes) + release + site
```

**Rules:**
- `frida-core` and the other crates have **no dependency on Tauri**. This keeps them testable and reusable for the CLI.
- The UI never does HTTP, file I/O or secret access itself. It always calls a Tauri command.
- Secret values cross into the UI only when the user explicitly clicks "reveal". Responses from the inspector mask them by default.

---

## 4. On-disk format

All files carry a `version: 1` field for future migrations. YAML is the canonical format. Unknown fields are
preserved where practical, or at least never cause a crash.

### 4.1 Workspace
```
my-workspace/
├── frida-workspace.yaml
└── environments/              # GLOBAL environments
    ├── dev.yaml
    └── prod.yaml
```
```yaml
# frida-workspace.yaml
version: 1
name: EIP
collections:                   # relative or absolute paths to collection folders
  - path: ./collections/orders-api
  - path: ../other-repo/flight-events
```

### 4.2 Collection
```
orders-api/
├── collection.yaml
├── README.md                  # the collection's docs (Markdown), optional
├── environments/
│   ├── dev.yaml
│   └── prod.yaml
├── .gitignore                 # generated: ignores nothing secret by design, but add local-only files if any
├── get-health.yaml
└── orders/
    ├── folder.yaml
    ├── README.md              # the folder's docs, optional
    ├── get-order.yaml
    └── create-order.yaml
```
```yaml
# collection.yaml
version: 1
id: 7f1c2e4a-...               # stable UUID, used to key local state (tabs, aws profile mapping, secrets)
name: Orders API
vars:
  - { name: apiVersion, value: v2 }
headers:
  - { name: Accept, value: application/json, enabled: true }
auth:
  mode: none                   # see 4.5
scripts:
  pre: ""
  post: ""
tests: ""
settings:
  timeoutMs: 30000
  tls:
    verify: true
    caCertPaths: []            # PEM files, relative to collection or absolute
# no `docs`: the collection's docs are README.md next to this file (decision 2026-12-18)
```
```yaml
# orders/folder.yaml
version: 1
name: Orders
seq: 1
vars: []
headers: []
auth: { mode: inherit }
scripts: { pre: "", post: "" }
tests: ""
```

### 4.3 Request
Request file names are a slug of the name, at most 60 characters (Windows' 260-character path limit). The display name and order come from the file contents.
```yaml
version: 1
name: Get order
seq: 2
method: GET                    # any method incl. custom (PROPFIND etc.)
url: "{{baseUrl}}/orders/:orderId"
params:
  query:
    - { name: expand, value: items, enabled: true }
  path:
    - { name: orderId, value: "{{lastOrderId}}" }
headers:
  - { name: X-Correlation-Id, value: "{{$uuid}}", enabled: true }
body:
  mode: none                   # none | json | xml | text | form-urlencoded | multipart | binary
  json: ""
  xml: ""
  text: ""
  formUrlEncoded: []           # [{name, value, enabled}]
  multipart: []                # [{name, type: text|file, value, enabled}]  file = path
  binaryPath: ""
auth: { mode: inherit }
vars:
  - { name: limit, value: "10", enabled: true }
scripts:
  pre: |
    bru.setVar("ts", Date.now());
  post: |
    bru.setVar("lastOrderId", res.body.id);
tests: |
  test("status is 200", () => expect(res.status).to.equal(200));
settings:
  timeoutMs: null              # null = inherit
docs: |
  Markdown docs for this request.
```
- Query params and the URL are **kept in sync** in the UI. Editing either one updates the other.
- `:name` segments in the URL define path params.
- Query params, path params, headers, vars and form fields can have an optional `description` (what the row is
  for). It is only written when set, so files without descriptions don't change. OpenAPI parameter descriptions and
  Bruno `@description('...')` annotations are imported into it.

### 4.4 Environment (global and collection, same format)
```yaml
version: 1
name: dev
seq: 2                         # optional: position in the environment list (drag to reorder)
color: green                   # optional: highlight color in the UI (e.g. red for prod)
variables:
  - name: baseUrl
    value: https://orders.dev.example.com
  - name: clientId
    value: abc123
  - name: clientSecret
    secret: true               # value stored in the OS keychain, NEVER in this file
  - name: apiKey
    secret: true
    source:
      type: aws-secrets-manager
      secretId: eip/dev/orders-api
      jsonKey: apiKey          # optional: pick a key from a JSON secret string
      region: eu-central-1     # optional: falls back to profile region
```
- **The AWS profile is not stored in the env file**, because profile names differ per user. The mapping
  `(workspace/collection id, env name) → aws profile` lives in **local settings** (see 4.6). The UI asks
  for it the first time a secret needs it.
- Keychain entry key: `frida/{scopeId}/{envName}/{varName}`, where `scopeId` is the collection id or the workspace path hash for global envs.

### 4.5 Auth model
```yaml
auth:
  mode: inherit                # inherit | none | custom
  schemes:                     # only when mode = custom; applied in order, combinable
    - type: oauth2
      grant: client_credentials  # client_credentials | authorization_code | password
      tokenUrl: "{{tokenUrl}}"
      authUrl: ""               # auth code only
      redirectUri: http://127.0.0.1:{port}/callback  # auth code only
      clientId: "{{clientId}}"
      clientSecret: "{{clientSecret}}"
      scope: "orders/read"
      usePkce: true
      username: ""              # password grant
      password: ""
      clientAuth: basic_header  # basic_header | body
      tokenPlacement: { in: header, name: Authorization, prefix: Bearer }
      preset: null              # or: cognito  (see 9.2)
    - type: apikey
      in: header                # header | query
      name: x-api-key
      value: "{{apiKey}}"
    # other types:
    # - type: basic   { username, password }
    # - type: bearer  { token }
```
- Inheritance: request → folder (nearest first) → collection. `inherit` walks up the tree. If nothing
  defines auth, the result is `none`.
- The UI shows a "primary scheme" selector plus a "+ Add API key" option. This covers the common OAuth2 + API key case without a fully generic UI.

### 4.6 Local (non-git) state
Stored in the OS app data dir, never in the repo:
- `settings.json`: recent workspaces, the workspace open when the app quit (opened again on start; cleared by
  "Close workspace"), the last selected collection per workspace (selected again when the
  workspace is opened), active global environment and AWS profile per global env, and the
  `preferences` edited in the Settings dialog (theme, accent color, UI size, editor font size, history size,
  git program, AWS config/credentials files and secret cache time).
- `state/{collectionId}.json`: open tabs, active tab, active environment, AWS profile per env, expanded tree nodes.
- `state/{collectionId}.drafts.json`: unsaved edits of open request, folder and collection tabs (the edited version
  and the version from disk it started from), so they survive a restart. Removed when nothing is unsaved.
- `history.sqlite`: request history.
- Cookie jars per collection, in memory with optional persistence.
- OAuth2 tokens, in memory, optionally persisted in the keychain.
- `aws-secret-profiles.json`: the AWS profile of single secret values (M26), same keys as `env-overrides.json`.
- `aws-secret-sources.json`: AWS sources of single secret values that are only on this machine (M26), same keys.
- `env-overrides.json`: local environment overrides (M24), `{scopeId: {envName: {varName: value}}}` with the same
  scope ids as the keychain (§4.4). Non-secret values only; secrets already live in the keychain.
- Runtime variables (`bru.setVar`), in memory per collection and cleared on app restart. A "Clear runtime vars" button is available.

---

## 5. Variable resolution spec

### 5.1 Precedence (highest wins)
1. **Runtime vars**: set by scripts via `bru.setVar`.
2. **Request vars**.
3. **Folder vars**: nearest folder first, then parents.
4. **Collection environment**: the active one.
5. **Collection vars**.
6. **Global environment**: the active one in the workspace.

Separate namespaces:
- `{{process.env.NAME}}` reads the OS environment.
- `{{$dynamic}}` calls a built-in generator.

### 5.2 Syntax and rules
- `{{name}}` with optional whitespace (`{{ name }}`).
- Values may reference other variables. Resolution is **recursive up to depth 10**, with **cycle detection** (an error that names the cycle).
- Inside its own value, a variable's name means the **next lower definition** (`baseUrl: {{baseUrl}}/v1` in the
  collection environment extends the global environment's `baseUrl`), like `PATH=$PATH:/x` in a shell. Only when no
  lower layer defines it is it a cycle. The report keeps one entry per name: the winning definition with the
  combined value, the lower ones as shadowed. (Added in M18, see the decisions log.)
- Unresolved variables are **left as-is** in the output and reported as warnings. The request is still sendable.
- Interpolation happens in the URL, path and query params, headers, all body modes (including form fields and multipart text values), auth fields and settings where applicable.
- Disabled rows are ignored.

### 5.3 Dynamic variables
`$uuid`, `$timestamp` (unix seconds), `$isoTimestamp`, `$randomInt`, `$randomUUID` (alias), `$randomEmail`,
`$randomAlphaNumeric`. Each occurrence is evaluated freshly per send.

### 5.4 Inspector API
The resolver returns structured data, not just strings:
```rust
pub struct ResolvedVar {
    pub name: String,
    pub value: Option<String>,        // None = unresolved
    pub source: VarSource,            // Runtime | Request | Folder{path} | CollectionEnv{name} | Collection | GlobalEnv{name} | ProcessEnv | Dynamic
    pub is_secret: bool,
    pub shadowed: Vec<(VarSource, Option<String>)>, // lower-priority definitions that lost
    pub used_in: Vec<UsageLocation>,  // Url, Header{name}, Body, Auth, ...
}
```
UI requirements:
- An inspector panel per request lists every variable used, with its value, a source badge, an unresolved warning and shadowed values.
- Secrets are masked, with click-to-reveal.
- Hovering `{{var}}` in any editor shows value, source and whether it is a secret.
- Unresolved variables are underlined in red.
- A quick "Edit" jump opens the variable in its defining layer.

---

## 6. Secrets

- Define a `SecretProvider` trait (async): `get(ref) -> Result<SecretValue>`.
- Implementations:
  - **Keychain**: values entered by the user in the env editor and stored through `keyring`.
  - **AWS Secrets Manager**: see section 9.
- Fallback when no keychain backend is available (headless Linux): an encrypted local file in the app data dir, protected with a user-set master password (argon2 + chacha20poly1305). Show a clear notice when the fallback is active.
- Secret values are **never** written to YAML, logs, history, error messages or curl exports (unless the user explicitly toggles "include secrets" for an export). Add a test that greps serialized YAML for known secret values.
- If a secret variable has no value yet, the env editor shows an "unset" state and the inspector flags it.

---

## 7. HTTP execution

- All methods, including custom ones.
- Request pipeline:
  1. Load the request with its inherited folder and collection data.
  2. Build the variable scope.
  3. Run the collection pre-script, then the folder pre-scripts (outermost first), then the request pre-script.
  4. Resolve variables.
  5. Apply auth (fetch or refresh the OAuth2 token if needed).
  6. Merge headers (collection → folder → request; later wins).
  7. Send.
  8. Run the post-scripts in order request → folder → collection. This matches Bruno's default; verify it.
  9. Run tests.
  10. Write history.
- Settings: timeout (request → folder → collection → global default of 30s), TLS verification toggle, custom CA PEMs (added to the defaults, not replacing them). Redirects are followed by default (max 10) with no UI toggle in v1.
- A cookie jar per collection, with a viewer and clear option per domain or all.
- Cancel in-flight requests from the UI.
- The response captures status, status text, headers, body bytes, size, total time and the final URL.

## 8. Auth details

- **Basic**, **Bearer**, **API key** (header or query).
- **OAuth2**:
  - Client credentials and password grants: a token request to `tokenUrl`.
  - Authorization code + PKCE: start a loopback HTTP server on 127.0.0.1 (a configurable port, or a random one if the provider allows it), open the system browser, receive the code, exchange it for a token, and show a "waiting for browser…" state with a cancel button.
  - Token caching is keyed by (tokenUrl, clientId, scope, grant, user), which allows sharing across requests.
  - Auto-refresh happens before expiry (with a 30s skew). If a refresh token exists, it is used; otherwise the token is fetched again.
  - A token viewer shows the access token (decoded JWT claims if it is a JWT), expiry and scopes, plus "fetch new token" and "clear token" actions.
- **Combinations**: schemes are applied in list order, for example OAuth2 + API key.

## 9. AWS integration

### 9.1 Secrets Manager
- List the profiles from `~/.aws/config` and `~/.aws/credentials`, including SSO profiles.
- Map a profile per environment (global and collection) in local state. The UI prompts for it when needed and it can be changed in the env settings.
- Fetching: use the SDK with the selected profile, then `GetSecretValue`. If `jsonKey` is set, parse the secret string as JSON and pick that key.
- Cache in memory only, with a 15 min TTL (changeable in Settings → AWS). Provide a "refresh secrets" button per env.
- Errors are mapped to actionable messages. For an expired or missing SSO session, show: *"Run `aws sso login --profile X`"* with a copy button, and a **Log in** button that runs it (decision
  2026-12-18).

### 9.2 Cognito preset for OAuth2
- Preset fields: user pool domain prefix (or custom domain), region, client id/secret, scopes.
- The preset fills `tokenUrl` as `https://{domain}.auth.{region}.amazoncognito.com/oauth2/token`, and `authUrl` for the auth code grant.
- The client secret is typically an env secret, either from the keychain or from Secrets Manager.

## 10. Scripting & tests

- Engine: **rquickjs**. Use a fresh context per script execution. Limits: a 10s interrupt timeout and a 128 MB memory limit (both configurable). Enable async support so promises and `await` work with tokio.
- **Before implementing, read Bruno's scripting docs** and implement a compatible subset. Document every supported and unsupported function in `docs/scripting.md`.
- API (minimum):
  - `req`: `getUrl/setUrl`, `getMethod/setMethod`, `getHeader/getHeaders/setHeader/deleteHeader`, `getBody/setBody`, `setTimeout`.
  - `res` (post-script and tests only): `status`, `statusText`, `headers`, `body` (parsed JSON when possible), `responseTime`, `getStatus()`, `getHeader()`, `getBody()`.
  - `bru`: `getVar/setVar/hasVar/deleteVar` (runtime), `getEnvVar/setEnvVar` (in-memory override for the session; `{persist: true}` writes to the env file, but never for secrets), `getGlobalEnvVar/setGlobalEnvVar`, `getCollectionVar`, `getRequestVar`, `getProcessEnv`, `getEnvName`, `sleep(ms)`, `sendRequest(opts)` (async), `setNextRequest(name)` (runner only, a no-op otherwise), `interpolate(str)`.
  - `test(name, fn)` and `expect(...)`: a chai-like subset (`to.equal`, `to.eql`, `to.be.a`, `to.have.property`, `to.include`, `to.be.above/below`, `to.have.status`, `to.be.ok/true/false/null/undefined`, `not`).
  - Helpers: `console.log/warn/error` (go to the script console panel), `btoa/atob`, `crypto` helpers (sha1, sha256, sha512, md5, hmac, randomUUID), `URLSearchParams`, `TextEncoder/TextDecoder`, and a small date library bundled as JS (e.g. dayjs). There is no `require` in v1.
- UI:
  - A script console panel with logs per run.
  - A tests panel with pass/fail and error messages.
  - Script errors are shown clearly with the script location (collection/folder/request, pre/post) and line number.

## 11. Importers & codegen

### 11.1 OpenAPI 3.0 / 3.1 (file only: YAML or JSON)
- Create a collection in a target folder chosen by the user.
- Folders come from the URL paths by default: each static path segment becomes a nested folder (`/legs/resolve/{n}` → `legs/resolve`), path params get none, `/` goes to the root. Optionally by tag instead: tags become folders, untagged operations go to the root, and an operation with multiple tags goes into its first tag. See the decisions log (2026-10-16 OpenAPI grouping).
- Each operation becomes a request: the name is `summary` or `operationId` or `METHOD path`. Path params become `:param`. Query and header params are created disabled unless required.
- The request body uses the example from the spec, or one generated from the schema (handle `$ref`, `allOf/oneOf/anyOf` with a sensible pick, enums, formats; depth-limited).
- `servers[0].url` becomes a `baseUrl` variable in a created `default` collection env. Server variables are resolved to their defaults.
- `securitySchemes` map to collection auth: apiKey → apikey, http basic/bearer → basic/bearer, oauth2 clientCredentials or authorizationCode → oauth2 with URLs pre-filled.
- Only local `$ref`s are resolved; external refs produce a warning.
- Show an import summary listing counts and warnings.

### 11.2 Bruno import
- Input is a Bruno collection folder (`bruno.json`, `collection.bru`, `folder.bru`, `*.bru`, `environments/*.bru`),
  or Bruno's collection zip (a plain copy of that folder, at the zip's root or in one top folder; unpacked into a
  temporary folder with the same checks as Frida archives). Bruno's single-file YAML bundle is not supported yet.
- Write a parser for the `.bru` block format: `meta`, `get/post/...`, `params:query`, `params:path`, `headers`, `body:*`, `auth:*`, `vars:pre-request`, `vars:post-response`, `script:pre-request`, `script:post-response`, `tests`, `docs`, `assert`, `settings`.
- Also check whether current Bruno versions use an additional YAML-based format. If so, support it too.
- Map everything to Frida's YAML. Bruno `assert` blocks are kept as a comment in `tests` with a warning, since declarative assertions come later.
- Bruno secret env vars have no value in the repo. Import them as `secret: true` with no value and list them in the import summary so the user can fill them in.
- Scripts are copied verbatim. A warning lists any `bru.*`/`req.*`/`res.*` calls Frida doesn't support.
- Use real sample `.bru` collections in `testdata/` and snapshot-test the output.

### 11.3 curl
- **Export**: a "Copy as curl" action on a request or tab. There is an option to resolve variables (default on) or keep `{{placeholders}}`. Secrets are masked as `***` unless "include secrets" is explicitly toggled, with a confirmation. The output is multi-line and readable, with options for bash and PowerShell quoting.
- **Import**: pasting a curl command into the URL bar, or using a "New request from curl" dialog. Support `-X`, `-H`, `-d/--data/--data-raw/--data-binary/--data-urlencode`, `-F`, `-u`, `--url`, `-k/--insecure`, `--compressed`, `-G`, `-b/--cookie`, and the `Content-Type` → body mode heuristic.
- Snapshot tests round-trip export → import for a corpus of requests.

## 12. Git panel

- Implemented by shelling out to `git`, using `--porcelain=v2` where available. Detect a missing git binary and a folder that isn't a repo (offer `git init`).
- Features:
  - Current branch with ahead/behind counts (via `fetch` on demand).
  - Changed files list, grouped staged/unstaged with status letters.
  - A diff viewer per file in a git tab (unified or side by side, with syntax highlighting; M12).
  - Stage/unstage per file and all.
  - Commit with a message.
  - Push.
  - Pull (`--ff-only`). If it fails, show git's message and suggest resolving outside Frida.
  - Branch list and switch, blocked when there are uncommitted changes, with a clear message.
  - Remotes: list, add, rename, change the URL, remove (M24). `remote prune` and friends stay out.
  - Clone a repository into a new folder (M24). The URL may not start with `-` and transports like `ext::` are
    refused, so a pasted URL can't run a command.
- Show a live git status indicator per collection (via the file watcher). Each collection can live in its own repo.
- Read-only `git show <rev>:<path>` is allowed for the diff viewer (M12).
- Never run destructive commands such as reset, force push or clean.

## 13. History

- SQLite in the app data dir. Each entry stores a timestamp, collection id, request path, the resolved request (method, URL, headers, body truncated to 1 MB), response meta (status, time, size, headers) and the response body (truncated to 1 MB). Secrets are masked using the known secret values from the current scope.
- Retention: the last 500 entries (configurable). Provide a clear-all option.
- A history sidebar tab supports search. Clicking an entry opens it read-only; "Restore as new request" creates a request from it.

## 14. UI specification

- **Layout**:
  - A left sidebar with tabs for Collections, History and Git.
  - Main area: a request tab bar, a request editor and a response viewer.
  - The request/response split is horizontal or vertical (toggle) and resizable.
  - A status bar shows the active environment, git branch and network status.
- **Sidebar tree**: workspace → collections → folders → requests.
  - Method badges.
  - Drag-and-drop reorders items (writes `seq`) and moves them between folders (moves files).
  - Context menu: new request, new folder, rename, duplicate, delete (with confirmation), copy as curl, reveal in file manager.
- **Tabs**: one per open request. An unsaved-changes dot appears on modified tabs, and a confirmation is shown on close. **Each collection has its own tab set.** Switching the active collection swaps the tab bar and restores the last open tabs (from local state). Middle-click closes a tab.
- **Request editor**:
  - A method dropdown and a URL bar with variable highlighting.
  - A Send button (Ctrl/Cmd+Enter).
  - Sub-tabs: Params, Body, Headers, Auth, Vars, Script, Tests, Docs, Settings.
  - An inspector toggle (right drawer).
- **Environment selectors**: two dropdowns in the top bar, one for global and one for the collection, plus an environment editor dialog with a table: name, value, secret toggle, source (plain/keychain/AWS) and a reveal action.
- **Response viewer**:
  - Status, time and size chips.
  - Tabs: Body (pretty with folding / raw), Headers, Cookies, Timeline (basic: request sent, including resolved headers), Tests, Console.
  - Image preview and HTML preview (in a sandboxed iframe with scripts disabled).
  - A JSONPath filter input.
  - "Save to file" and "Copy".
  - Large bodies (>5 MB) show a truncated view with a "save to file" option.
- **Theme**: dark/light following the OS, with a manual override.
- **Shortcuts**: Ctrl/Cmd+Enter send, Ctrl/Cmd+S save, Ctrl/Cmd+W close tab, Ctrl/Cmd+T new request, Ctrl/Cmd+E environment switcher, Ctrl/Cmd+K quick open (fuzzy search of requests).
- **External changes**: the file watcher reloads the tree. If an open tab has unsaved edits and its file changed on disk, prompt the user to keep their version or reload.

---

## 15. Milestones

Each milestone ends with: all tests green, `cargo clippy -- -D warnings` clean, `cargo fmt` applied,
the UI typechecked and linted, PLAN.md checkboxes updated, and a short summary in `docs/CHANGELOG.md`.

### M0: Scaffold & CI
- [x] Cargo workspace with the crates from §3 (empty but compiling). Tauri 2 app with React/TS/Vite/Tailwind/shadcn.
- [x] tauri-specta wiring: one example command with generated TS bindings.
- [x] GitHub Actions: fmt, clippy, cargo test, UI typecheck and lint and tests, plus a Tauri build matrix (macOS arm64 + x64, Windows x64, Linux x64) uploading artifacts.
- [x] `tracing` logging to a rotating file in the app data dir.

**Acceptance:** `pnpm tauri dev` opens a window on all 3 OSes, and CI produces downloadable builds.
*Status 2026-10-15: done. CI is green on all 4 targets with artifacts. The window was verified on macOS; Windows and Linux are covered by CI builds only, which is accepted for now.*

### M1: Storage, tree, requests, sending
- [x] Domain model + YAML (de)serialization for workspace, collection, folder, request, env (§4), with round-trip tests.
- [x] Open, create and close a workspace. Add an existing collection folder or create a new one.
- [x] Sidebar tree with CRUD, drag-and-drop reordering and moving, and a context menu.
- [x] Tabs per collection, persisted in local state.
- [x] Request editor: method, URL ↔ query params sync, path params, headers, all body modes.
- [x] HTTP execution (§7) without auth, scripts or vars. Timeouts, TLS toggle, custom CA, cancel.
- [x] Response viewer: pretty/raw body, headers, status/time/size, image and HTML preview, save, copy.
- [x] File watcher with reload and a conflict prompt.

**Acceptance:** you can create a collection, add requests, send all methods with each body type against the local test server, and the files on disk look like §4 examples.
*Status 2026-10-15: done. Automated: `tests/sample_workspace.rs` sends every method and body type of
`testdata/sample-workspace` to the test server, and `tests/format_roundtrip.rs` snapshots the files. Manually checked
in the UI; further UI polish is deferred.*

### M2: Environments, variables, secrets, inspector
- [x] Global and collection environments, selectors, and the env editor.
- [x] The resolver (§5) with precedence, recursion, cycle detection, dynamic vars and `process.env`. Extensive unit tests.
- [x] Keychain secrets (§6) with the encrypted-file fallback. Test that secrets never appear in YAML.
- [x] Inspector panel, hover tooltips and unresolved-variable highlighting.
- [x] Cookie jar and viewer.

**Acceptance:** the inspector shows the correct source and shadowing for a fixture that defines the same variable in all 6 layers.
*Status 2026-10-15: implemented. Automated: `crates/frida-core/tests/six_layers.rs` against `testdata/six-layers`;
`tests/vars.rs` covers the resolver. Waiting for a manual pass through the UI (sample workspace, "Variables" folder).*

### M3: Auth
- [x] Basic, bearer, API key, OAuth2 (client credentials, password, auth code + PKCE), combined schemes and inheritance.
- [x] Token cache, auto-refresh, token viewer.

**Acceptance:** integration tests run against a mock OAuth2 server (client credentials + password + auth code with the browser step simulated) and the OAuth2 + API key combination sends both.
*Status 2026-10-15: done (automated): `crates/frida-core/tests/auth.rs` against the mock provider in `frida-testserver`.*

### M4: curl export/import + history
- [x] curl export with the options from §11.3, and curl import (paste + dialog).
- [x] History (§13).

**Acceptance:** a snapshot corpus of curl examples passes, and history entries contain no secret values.
*Status 2026-10-15: done (automated): `tests/curl.rs` (corpus `testdata/curl`, export → import round trip) and
`tests/history.rs` (end-to-end send with secrets; nothing in history or curl).*

### M5: Scripting & tests
- [x] rquickjs sandbox with limits, the API from §10 and `docs/scripting.md`.
- [x] Pre/post script chain across collection, folder and request levels. Tests panel and console panel.

**Acceptance:**
- A fixture collection chains a login request into `bru.setVar` and then an authenticated request.
- An infinite loop script is killed by the timeout.
- `bru.sendRequest` works.
*Status 2026-10-16: done (automated): `crates/frida-core/tests/scripting.rs` (fixture `testdata/scripting`: login →
`bru.setVar` → authenticated request whose folder script awaits `bru.sendRequest`),
`crates/frida-script/tests/sandbox.rs` (endless loop and long `await` stopped, memory limit, line numbers). The
sample workspace has a "Scripting" folder for trying it by hand.*

### M6: OpenAPI import
- [x] §11.1 with the import summary dialog.

**Acceptance:** snapshot tests pass for at least 3 real-world specs (e.g. the Petstore 3.0 and 3.1 examples plus one internal-style spec with security schemes).
*Status 2026-10-16: done (automated): `crates/frida-core/tests/openapi.rs` snapshots four specs in `testdata/openapi`
(OAI Petstore expanded 3.0, OAI Tic Tac Toe 3.1, Swagger Petstore 3.0 JSON, an internal-style 3.1 spec with server
variables, bearer/basic/OAuth2 and per-operation security), checks the tricky mappings and sends an imported request.*

### M7: Git panel
- [x] §12.

**Acceptance:** integration tests run against a temporary repo with a local bare remote, covering status, stage, commit, push, ff-pull, a refused non-ff pull and a blocked branch switch.
*Status 2026-10-16: done (automated): `crates/frida-git/tests/repo.rs` (bare remote + two clones: status, stage,
unstage, diff, commit, push, fetch, ff-pull, refused diverged pull, blocked switch, collection inside a bigger repo,
`git init`). Destructive commands are refused by an allowlist (`crates/frida-git/src/run.rs`, unit-tested).*

### M8: AWS
- [x] Profile discovery, profile mapping per env, the Secrets Manager provider, TTL caching and a refresh action. Actionable SSO errors.
- [x] Cognito OAuth2 preset.

**Acceptance:** unit tests run with a mocked SDK client (or a localstack-style test if feasible), and the UI flow prompts for a profile on first use.
*Status 2026-10-16: done (automated): `crates/frida-secrets/src/aws.rs` (fake fetcher: cache/TTL/refresh, JSON keys,
error classification, profile parsing), `crates/frida-core/tests/aws.rs` (filling AWS secrets, missing profile,
expired SSO), `app/ui/src/components/env/AwsProfileDialog.test.tsx` (first send asks for a profile, saves it and
sends again). Not tested against real AWS here.*

### M9: Bruno import
- [x] §11.2. (Done before M7, see the decisions log.)

**Acceptance:** sample Bruno collections in `testdata/` import with an expected snapshot output and a warnings list.
*Status 2026-10-16: done (automated): `crates/frida-core/tests/bruno.rs` snapshots a hand-written `.bru` collection
(`testdata/bruno/shop`) and Bruno's own YAML test collection, imports Bruno's full `.bru` testbench (227 requests)
with a snapshot of its warnings, and runs an imported collection end to end (login → post-response variable →
inherited bearer auth, converted assertions passing).*

### M10: Release polish
- [x] Tauri bundler output: .dmg, .msi/.exe (NSIS), AppImage and .deb, plus an app icon.
- [x] A release workflow on git tag that attaches artifacts to a GitHub Release.
- [x] Ctrl/Cmd+K quick open, keyboard shortcuts audit, empty states, a basic onboarding screen ("open or create workspace").

*Status 2026-10-16: bundles are built by CI for all four targets (`targets: all`, icon from M0);
`.github/workflows/release.yml` builds on `v*` tags and uploads to a draft release (not run yet: no tag pushed).
Shortcuts: Cmd/Ctrl+Enter, S, W, T (new request), K (quick open), E (environment switcher), J (console), / (list);
Cmd on macOS only, so Ctrl+E/K keep their text-editing meaning there. Code signing is not set up (README explains
the first-start step).*

### M11: Collection runner
- [x] `frida_core::runner`: run the saved requests of a collection or folder in tree order (folders depth-first by
  `seq`), sequentially, with the active environments, one shared session (runtime vars, env overrides) and the
  collection's cookie jar. Optional delay between requests. Cancellable.
- [x] Script control like Bruno: `fri.runner.skipRequest()` (pre) marks the request *skipped*;
  `fri.setNextRequest(name)` jumps to the request with that name; `setNextRequest(null)` and
  `fri.runner.stopExecution()` end the run; `req.getExecutionMode()` is `"runner"`. A loop guard ends runs that
  revisit requests too often (max. 10 × the number of requests).
- [x] Results per request (method, name, status, time, tests, script errors, error, outcome
  passed/failed/error/skipped) streamed to the UI as each one finishes, plus a summary. Responses go to the response
  cache so a result can be opened. The console logs every send; history does not (a run would flood it).
- [x] UI: "Run" in the collection/folder context menu and on their tabs opens a Runner tab (`@runner/<folder>`):
  options, Run/Stop, progress, the results list and the selected result's response. A warning when tabs in the run
  have unsaved changes (the runner uses the saved files).

**Acceptance:** an integration test runs `testdata/scripting` (login → setVar → authenticated request) as a run and
checks the results; unit tests cover the order, skip, setNextRequest jumps, stop, the loop guard and cancel.
*Status 2026-10-16: done (automated): `crates/frida-core/tests/runner.rs` (the `testdata/scripting` login chain as a
run; skip, jump, repeat and stop; loop guard; failed test and unknown jump; cancel), `runner.rs` unit test for the
order, `crates/frida-script/tests/sandbox.rs` for the script controls, `app/ui/src/stores/runner.test.ts`. The UI
was checked in a browser with a mocked backend; a manual run in the app is still open.*

### M12: Feedback round 2 (search, diffs in tabs, Frida archives, UI flow tests)
Decided with Patrick on 2026-10-16 (see the decisions log).
- [x] **Search in bodies** (feedback #3): Cmd/Ctrl+F and a search button in the response body, request body and
  script editors (CodeMirror's search panel, already part of `basicSetup`; styled to the theme), with match count and
  next/previous. The JSONPath filter becomes less prominent: a filter icon next to Pretty/Raw that expands the field;
  it stays open while a filter is set.
- [x] **Git diffs in tabs** (feedback #14/#15): instead of a dialog, "Changes" opens a git tab (`@git/<collection>`)
  with the changed-files list (staged/unstaged) on the left and the selected file's diff on the right; selecting a file
  only swaps the diff. Rendered with **`@codemirror/merge`** (6.12.x, official CodeMirror package, unified view with
  a side-by-side toggle, syntax highlighting for YAML), which needs the old and new text: new read-only commands return
  `HEAD:<path>` / index (`:<path>`) / worktree content via `git show` (read-only, add it to the §12 command list).
  Added/deleted/binary files get a clear placeholder. The raw `git diff` text view is dropped.
  *Done 2026-10-16:* `Repo::file_versions` + `git_file_versions` (replaces `git_diff`; `diff` left the allow-list,
  `show` joined it), `ChangesView`/`DiffView` with `@codemirror/merge` 6.12.2 and `@codemirror/lang-yaml` 6.1.3.
  Revised after feedback: the tab has no file list of its own (the sidebar's git panel is the one list); its
  header steps through the changed files (previous/next, "2/5") and stages or unstages the shown file.
- [x] **Frida archive export/import** (feedback #13): export a workspace, a collection, a folder or a single request
  as a `.zip` that contains the on-disk files in their §4 layout plus `frida-export.yaml`
  (`format: 1`, `kind: workspace|collection|folder|request`, Frida version, export time). Secret values are never
  included, only `secret: true` markers. Import asks for the target (workspace folder, or a collection/folder in the
  tree), checks the manifest, rejects absolute paths and `..` entries, and regenerates collection ids that already
  exist in the workspace. New dependency: the `zip` crate (9.x, default features off + `deflate`), in `frida-core`.
  *Done 2026-10-16:* `frida_core::archive` (`zip` 9.0.4 with only `deflate-flate2-zlib-rs`), commands
  `export_archive`/`preview_archive`/`import_archive` (folders checked against the open workspace), "Export…" in the
  tree, collection and workspace menus, "Import Frida archive…" in the collection menu, the tree and the start screen.
  Archive layout: `frida-export.yaml` + `content/…`; a workspace export moves outside collections to
  `collections/<slug>` and rewrites `frida-workspace.yaml`. Hidden files (`.git`, `.gitignore`, `.DS_Store`) are
  left out. Import refuses `..`/absolute/drive paths, symlinks, >100 MB entries, >500 MB total, >20k entries.
- [x] **UI flow tests with Playwright** (feedback #11): `@playwright/test` (1.64.x) drives the Vite dev server with a
  fake backend: `@tauri-apps/api/mocks` `mockIPC` serving an in-memory workspace, injected only when
  `VITE_E2E=1`, so production builds don't contain it. Core flows: open workspace → open request → edit URL/params →
  send → see the response; create/rename/delete request and folder; environments (add a variable by typing, set active,
  secrets); unsaved-changes close dialog (Save / Don't save / Cancel); OpenAPI import preview; history list; git tab
  (status → diff → stage → commit). Runs in CI on Linux (Chromium). The Rust side keeps its integration tests.
  *Done 2026-10-16:* `app/ui/e2e/*.e2e.ts` (23 flows: request editing, variables, auth, secrets, tabs, runner, archives, curl, response viewer, history, external file changes, branches, shortcuts, settings, folder settings and the first 8), fake backend `app/ui/src/e2e/fakeBackend.ts`, dev server on
  port 5183 so it doesn't clash with `tauri dev`. The fixture fails a test on unhandled commands, page errors and
  error toasts, so the fake can't drift silently. CI job "UI flows (Playwright)". The flows found one real bug: the
  find bar didn't take keyboard focus when opened.

**Acceptance:** search works in all three editors; the git tab replaces the diff dialog; a collection exported and
imported into another workspace loads unchanged (integration test, plus one checking that no secret values are in the
archive and that path traversal entries are rejected); `pnpm e2e` passes locally and in CI.

### M13: macOS data protection keychain + signed releases
Why: the legacy macOS keychain grants access **per item**, so every secret asked for the login password, and unsigned
debug builds lose "Always Allow" on every rebuild. Items in the data protection ("iOS-style") keychain belong to the
app's access group and never prompt. That needs a signed app with a provisioning profile (Patrick has a paid Apple
Developer account). Decided with Patrick on 2026-10-16.

**Needed from Patrick before starting** (not in the repo; CI parts go into GitHub secrets):
- [x] Team ID (10 characters, developer.apple.com → Membership): `Q4XB68D4T7`.
- [x] An explicit App ID `io.github.clon1998.frida` (Certificates, Identifiers & Profiles → Identifiers), no capabilities.
- [x] Certificates in the login keychain: **Apple Development** (local builds) and **Developer ID Application**
  (releases). For CI: the Developer ID certificate exported as `.p12` with a password.
- [x] Provisioning profiles for the App ID: **macOS App Development** (with this Mac registered as a device, using its
  Provisioning UDID from System Information) and **Developer ID**.
  Local copies: `~/.frida-signing/Frida_Dev.provisionprofile` and `Frida_Release.provisionprofile` (keychain
  access groups `Q4XB68D4T7.*`).
- [x] Notarization: an App Store Connect API key (Issuer ID, Key ID, `.p8` file) for CI. Key ID `J6UK53D2C8`;
  the `.p8` stays outside the repo (CI: GitHub secret).

**Work:**
- [x] `frida-secrets`: a `ProtectedStore` on macOS using `keyring`'s Apple store with the `protected` feature
  (`apple-native-keyring-store::protected`, access group `<TeamID>.io.github.clon1998.frida`), behind the
  existing `CachedStore`. Chosen at startup if the protected store works; otherwise the legacy keychain as today.
- [x] Migration (decided: automatic): on the first read of a secret missing from the new store, read the legacy item
  once, write it to the new store and delete the legacy item (one last prompt per old item).
- [x] Tauri bundle config: signing identity, entitlements (application identifier / keychain access group) and the
  embedded provisioning profile (`Contents/embedded.provisionprofile`). Check the current Tauri 2 docs for the exact
  config keys and the CI env variables (`APPLE_CERTIFICATE`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_KEY`, …).
- [x] Release workflow: sign and notarize the macOS builds on `v*` tags.
- [x] `pnpm tauri dev` runs an unbundled binary without the profile, so it can't use the protected store
  (decided): the legacy keychain with all secrets in **one** vault item, so one prompt per run.

**Acceptance:** a signed build stores and reads secrets without any keychain prompt; existing secrets survive
(migrated or clearly asked for again); Windows and Linux behave as before.
*Status 2026-10-17: built. `frida_secrets::{ProtectedStore, VaultStore, MigratingStore}`; `security-framework` used directly
(the `keyring` protected store is a thin layer over it). Signed build: `Entitlements.plist`, `tauri.signed.conf.json`
(profile via `bundle.macOS.files` → `Contents/embedded.provisionprofile`), `app/scripts/build-signed.sh dev|release`.
A dev-signed build was checked on Patrick's Mac: valid signature, entitlements match the profile, and the app logs
"secrets: data protection keychain". Release workflow signs + notarizes when the secrets are set (not run yet).
Migration of real secrets in the signed app checked by Patrick (one last prompt per old secret, none after a
restart). Open: GitHub signing secrets and the first notarized release.*

### M14: Auto-update
Signed releases exist since M13; users should not have to reinstall every version by hand.
- [x] `tauri-plugin-updater` with Tauri's own update signature (a key pair from `tauri signer generate`; the public
  key goes into `tauri.conf.json`, the private key and its password into GitHub secrets
  `TAURI_SIGNING_PRIVATE_KEY`/`..._PASSWORD`). Independent of the Apple signing.
- [x] Release workflow: build the updater artifacts (macOS `.app.tar.gz`, Windows NSIS, Linux AppImage, each with
  its `.sig`) and a `latest.json` manifest, attached to the release. The app reads
  `https://github.com/Clon1998/frida/releases/latest/download/latest.json`, so only **published** releases are
  offered (drafts stay invisible).
- [x] UI: check on start (at most once a day, can be switched off in Settings), then a quiet notice "Frida X is
  available" with the release notes, **Install and restart** and **Later**. Settings → "Check for updates" by hand.
  Unsaved tabs are asked about before restarting (the close dialog). The `.deb` and `.msi` installs show "download
  the new version" instead (the updater can't replace them).
- [x] Never during a run or a send; the download can be cancelled.
- [ ] **Patrick:** generate the update key pair (`cd app && pnpm tauri signer generate -w ~/.frida-signing/frida-updater.key`),
  put the public key into `plugins.updater.pubkey` in `tauri.conf.json`, and the private key (file content) and its
  password into the GitHub secrets `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Back the key
  up: without it, installed copies can never be updated again.

**Acceptance:** an installed 0.2.x finds a published 0.3.0, installs it and restarts into it on macOS (signed) and
Windows; a tampered `latest.json` signature is rejected.
*Status 2026-10-17: built, waiting for the update key and a first release. Commands `check_for_update`,
`install_update`, `cancel_update` (`app/src-tauri/src/commands/update.rs`) on the plugin's Rust API; once-a-day rule
in `frida_core::local_state` (unit-tested); the update dialog and Settings → Updates (`pnpm e2e`: check by hand, save
unsaved tabs, install; switch off). `release.yml` builds and signs updater artifacts and attaches `latest.json`
(`app/scripts/update-manifest.sh`) when `TAURI_SIGNING_PRIVATE_KEY` is set. A test pins the strict updater config.
Note: 0.2.0 has no updater, so 0.2.0 users install 0.3.0 by hand once; the end-to-end check is 0.3.0 → 0.3.1.
Acceptance postponed by Patrick (2026-10-17) until the key exists and releases are cut; M15 started meanwhile.*

### M15: CLI runner (`frida-run`) with JUnit output
Run collections in CI with the same engine as the app's runner (M11).
- [x] New crate `crates/frida-cli`, binary **`frida-run`** (not `frida`: that name belongs to the frida toolkit;
  confirm the name when starting). Uses `frida_core::runner`, no Tauri.
- [x] `frida-run <collection dir> [--folder <path>] [--env <name>] [--global-env <name>] [--var name=value]...
  [--delay <ms>] [--bail] [--reporter cli|junit|json] [--output <file>] [--insecure]`. Exit code 0 when everything
  passed, 1 when a test or script failed, 2 for errors (request not sent, bad arguments).
- [x] Secrets without a keychain: `--secret name=value`, or environment variables `FRIDA_SECRET_<VAR>` (CI secret
  stores inject those), or AWS sources with `AWS_PROFILE` / the usual AWS env credentials. Secret values are
  masked in all output, as in the app.
- [x] Reporters: readable terminal output (one line per request, failures with details), JUnit XML (one testsuite
  per folder, one testcase per request test; errors as `<error>`), JSON (the run results).
- [x] Release: `frida-run` binaries for macOS/Windows/Linux attached to each release; `cargo install --path
  crates/frida-cli` documented. A sample GitHub Actions step in the README.

**Acceptance:** `frida-run testdata/scripting --env dev --reporter junit` against the test server produces valid
JUnit XML that GitHub's test reporting shows; a failing test exits with 1; a secret given via `FRIDA_SECRET_*`
never appears in the output.
*Status 2026-10-17: done (automated): `crates/frida-cli/tests/cli.rs` runs the binary against the test server: JUnit
for `testdata/scripting` (exit 0), a failing test (exit 1) with a `FRIDA_SECRET_*` secret echoed into the test
message, the script log and the JSON report (masked everywhere), `--secret` with JUnit on stdout, errors (exit 2),
`--insecure` against the HTTPS server, `--bail`. Unit tests for arguments, secrets, terminal lines and the JUnit
layout. Whether GitHub shows the report is checked with the first release (`docs/cli.md` has the workflow step).*

### M16: HTTP proxy
Company networks often only allow traffic through a proxy (moved out of the non-goals, see the decisions log).
- [x] Settings → Network: **System proxy** (default: the OS settings and `HTTP(S)_PROXY`/`NO_PROXY`), **No proxy**,
  or **Manual**: proxy URL (`http://`/`https://`/`socks5://`), optional username + password (password in the
  keychain), and a bypass list (`localhost`, `*.internal`, CIDRs).
- [x] Applies to every request Frida makes: sends, OAuth2 token calls, `fri.sendRequest`, and the AWS SDK.
  Per collection: a "Don't use the proxy" switch for local APIs.
- [x] Proxy errors are explained (unreachable proxy, 407 authentication required) with a hint to the settings.
- [x] The console and history show whether a request went through the proxy (never the proxy password).
- [x] PAC files: only if the system proxy needs them and the OS resolves them for us; otherwise still a non-goal.
  *Checked: reqwest's system-proxy support reads only the static HTTP/HTTPS proxies of macOS and Windows (and the
  environment), not PAC; PAC stays a non-goal. With a PAC-only network, enter the proxy under Manual.*
- [x] `frida-testserver` gets a small forward proxy (HTTP + CONNECT, optional Basic auth) for integration tests.

**Acceptance:** with a manual proxy, sends, OAuth2 and scripts go through the test proxy (with and without
authentication); the bypass list and the per-collection switch skip it; a wrong proxy password gives the 407 hint.
*Status 2026-10-17: done (automated): `crates/frida-core/tests/proxy.rs` against `frida_testserver::spawn_proxy`:
plain HTTP and HTTPS (CONNECT) through the proxy, login right/wrong/missing (407 for HTTP and HTTPS), bypass list
and "off", OAuth2 token call plus `fri.sendRequest` plus the send itself, an unreachable proxy, the console's
"via proxy" line. `network.rs` unit tests for bypass rules, URL/credential parsing and the settings.
`frida-cli/tests/cli.rs` for `--proxy` with a login (masked) and `--proxy-bypass`. Playwright: Settings → Network
(manual proxy, login, bypass list, refused URL, password never in settings.json) and the collection switch
surviving tab changes. History migration test for old databases. The per-collection switch itself is three
lines in `commands/http.rs` (`proxy_for`, not unit-tested). AWS through a proxy is not tested against real AWS.*

### M17: More AWS secret sources and per-secret AWS accounts
Patrick hasn't been able to test the AWS integration (M8) against real accounts yet; this milestone ends with that.
- [x] New secret sources next to Secrets Manager:
  - **Cognito app client secret**: `userPoolId` + `clientId` → `DescribeUserPoolClient` → `ClientSecret`. For
    OAuth2 client credentials with Cognito (pairs with the Cognito preset, §9.2).
  - **API Gateway API key**: `apiKeyId` → `GetApiKey(includeValue)` → the key value. For `x-api-key` auth.
  - Both cached like Secrets Manager values (§9.1), with the same actionable errors (SSO login, missing permission:
    `cognito-idp:DescribeUserPoolClient`, `apigateway:GET`).
- [x] **Per-secret AWS account**: a secret source may name an account alias (`account: shared-services`) instead of
  using the environment's profile. Aliases, not profile names, go into the YAML because profile names differ per
  machine; each user maps alias → local profile once (local state, like the environment profile today). The UI asks
  for an unmapped alias on first use.
- [x] Environment editor: source picker "Keychain / Secrets Manager / Cognito client secret / API Gateway key",
  the fields for each, and the account alias.
- [ ] Manual check with Patrick's real AWS accounts: Secrets Manager (incl. JSON key), SSO profile expiry and the
  login hint, a Cognito client secret feeding the OAuth2 preset, an API Gateway key, two accounts in one env.

**Acceptance:** fake-SDK tests for both new sources and the alias mapping; the manual check above passes.
*Status 2026-10-17: built; the manual check with real AWS accounts is open. Fake-SDK tests:
`crates/frida-secrets/src/aws.rs` (per-target caching, region from the pool id, error messages with the missing IAM
permission), `crates/frida-core/tests/aws.rs` (all three sources, account alias mapping, unmapped alias,
alias-only environments, disabled secrets), `format_roundtrip.rs` (YAML of the new sources), the UI
(`AwsProfileDialog.test.tsx`: an unmapped alias asks and resends; Playwright: Cognito source with alias in the
editor and the mapping in Settings → AWS), `frida-cli/tests/cli.rs` (`--aws-account` hint).*

### M18: Feedback round 3
- [x] Deleting the active environment (collection or global) left its name in the picker. Delete clears the
  selection, rename keeps it under the new name, and a selected environment whose file is gone counts as none.
- [x] Composite environments: `baseUrl: {{baseUrl}}/v1` in the collection environment extends the global
  `baseUrl` (§5.2) instead of being a cycle.
- [x] No scrollbar in the tab bar (Windows drew one).
- [x] Middle-click closes tabs (also on Windows, where autoscroll swallowed the click).
- [x] The response pane counts the elapsed time while waiting for a response.
- [x] The JSONPath filter (and Pretty/Raw) stays when the same request is sent again.
- [x] Syntax colors after Bruno's palettes, readable in dark mode (JSON, XML/HTML, JS).

**Acceptance:** resolver tests for the new rule (`crates/frida-core/tests/vars.rs`); Playwright for deleting the
active environment, middle-click and the elapsed time; Vitest for the JSONPath filter across sends.
*Status 2026-10-19: done.*

### M19: Feedback round 4 (auth)
- [x] "Get new token" uses the auth as edited, also in folder and collection tabs (it used the saved values, e.g.
  with the Cognito preset).
- [x] Every request the app sends is in the console: OAuth2 token requests (fetch and refresh, failed ones with the
  provider's answer) and `fri.sendRequest`, masked like the request itself.
- [x] Token viewer: the tokens of the current request/folder/collection first (others folded away), with the
  environment they were fetched in, token URL and expiry; explicit Copy and Decode buttons.
- [x] Renaming a request or folder in its tab is an unsaved change until the tab is saved.

**Acceptance:** `crates/frida-core/tests/auth.rs` (token requests in the console, masked, also when rejected; the
token list marks current tokens with their environment), `tests/console.rs` (`fri.sendRequest` in the console),
Playwright `e2e/auth.e2e.ts` (unsaved auth reaches "Get new token", token list, copy, decode, rename in the tab).
*Status 2026-10-21: done.*

### M20: Feedback round 5
- [x] Opening a workspace selects the collection used last in it, not the first one.
- [x] The app opens the workspace that was open when it quit, instead of the start screen. "Close workspace"
  goes back to starting on the start screen.

**Acceptance:** `crates/frida-core/src/local_state.rs` tests (forgetting a workspace clears both), Vitest
`stores/workspace.test.ts` (reopen with the last collection, only once, a folder that is gone is forgotten),
Playwright `e2e/workflow.e2e.ts` (reopening a workspace selects the collection used last).
*Status 2026-10-23: in progress.*

### M21: Feedback round 6
- [x] The response body's find bar stays open when the request is sent again: the new body is searched with the
  same query right away (matches marked, first one selected), without taking the focus.
- [x] Dragging the scrollbar of a large response body keeps the content under the mouse. The body no longer wraps
  long lines by default; a "Wrap" toggle (remembered per request tab) turns it on.

**Acceptance:** Playwright `e2e/flows.e2e.ts` (the find bar survives sending again; a large body scrolls exactly where
the scrollbar puts it, and the Wrap toggle).
*Status 2026-11-02: done.*

### M22: All collections in the sidebar
- [x] A toggle next to the collection picker lists every collection of the workspace in the sidebar, as sections with
  a sticky, collapsible header (request count while collapsed, "+" and settings on hover, the collection's menu on
  right-click). The active collection is marked and expanded; others start collapsed.
- [x] Working in a section (opening a request, its menus) selects that collection, so tabs, environment, History and
  Git follow. Expanding or collapsing a section doesn't.
- [x] The toggle is remembered (`showAllCollections` in `settings.json`).
- [x] Collections are reordered by dragging a section's header. The order is the `collections:` list in
  `frida-workspace.yaml`, so it is shared through git; the collection picker follows it.

**Acceptance:** `crates/frida-core/src/local_state.rs` tests (older settings load with the toggle off), Vitest
`lib/tree.test.ts` (`countRequests`), Playwright `e2e/workflow.e2e.ts` (all collections: sections, switching, the
toggle is remembered; reordering by drag), `crates/frida-core/tests/storage.rs` (`move_collection`).
*Status 2026-11-02: done.*

### M23: Feedback round 7 (drag and drop, unsaved edits)
- [x] The import dialogs (OpenAPI, Bruno, Frida archive) also take a file or folder dragged onto the window, not only
  one chosen in the file dialog. A wrong file type or several files show an error in the dialog.
- [x] Unsaved edits of open request, folder and collection tabs survive closing the app (like Postman and Bruno):
  they are kept in local state (§4.6) and come back, still unsaved, with the tabs. If the file changed on disk in the
  meantime, the tab shows the conflict banner. The environment editor's edits are not kept (they can hold secret
  values).
- [x] Dropping a file or folder anywhere on the window (no dialog open) opens the matching import with it: `.yaml`,
  `.yml`, `.json` → OpenAPI, `.zip` → Frida archive, a folder → Bruno. An overlay shows while dragging.
- [x] Closing the window or quitting (⌘Q) first writes the open tabs and unsaved edits to local state (§4.6), so
  nothing typed right before quitting is lost. The request files themselves are not saved: edits come back unsaved.
- [x] ⌘⇧T (and "Reopen closed tab" in the tab menu) reopens the last closed tab with its unsaved edits. Ctrl+Tab /
  Ctrl+Shift+Tab switch to the next / previous tab, ⌘1…8 to that tab, ⌘9 to the last one.
- [x] "Import OpenAPI…" also takes a URL (downloaded through the proxy from the settings). Moved from the backlog.

**Acceptance:** `crates/frida-core/src/local_state.rs` tests (drafts round trip, an unreadable draft doesn't lose
the others), `crates/frida-core/tests/openapi.rs` (a spec read from a URL and from a file), Vitest
`stores/tabs.test.ts` (drafts come back after a restart, conflict when the file changed, dropped when the file
already has the edits; reopening closed tabs), `lib/importDrop.test.ts`, `lib/beforeQuit.test.ts`, Playwright
`e2e/flows.e2e.ts` and `e2e/workflow.e2e.ts` (dropping onto the dialogs and onto the window; OpenAPI from a URL;
unsaved edits written to local state, cleared by saving and saved right away on quit; reopening closed tabs and
the tab shortcuts). Manually: "Quit Frida" in `pnpm tauri dev` saves and quits.
*Status 2026-12-16: done.*

### M24: Feedback round 8 (git)
- [x] "Open in Terminal" in the collection menu (picker and section header) and in the Git panel: opens a terminal
  in the collection folder. The terminal app is a preference (Settings → Git); the default is Terminal on
  macOS, Windows Terminal (else PowerShell) on Windows, `$TERMINAL` / `x-terminal-emulator` on Linux.
- [x] Remotes in the Git panel: list, add, edit (name and URL) and remove (with a confirmation). Push without an
  upstream uses `origin`, else the only remote, and says "Add a remote first" when there is none.
- [x] "Clone from git…" on the start screen and in the collection menu (Add collection ▸): URL + parent folder,
  cloned into `<parent>/<repo name>`. Collections (`collection.yaml` at the root or one or two levels down) are
  added to the open workspace, or, from the start screen, to a new workspace the user creates for them. A
  `frida-workspace.yaml` at the root opens as the workspace: right away from the start screen, after asking when
  another workspace is open. Anything else is an error that names what was looked for.
  Credentials come from the user's SSH agent / credential helper (no prompts); an auth failure says so.
- [x] The collection menu groups its entries: **Add collection ▸** (New…, Existing folder…, Clone from git…),
  **Import ▸** (OpenAPI…, Bruno collection…, Frida archive…), then the active collection's own actions (settings,
  export, Open in Terminal, remove).
- [x] Local environment overrides: any non-secret variable can get a value "only on this machine". It is kept in
  local state (§4.6), the YAML keeps the shared value, so personal values never show up as a git diff. The editor
  marks overridden rows and shows the shared value; sending, the runner and the inspector use the override.

**Acceptance:** `crates/frida-git/tests/repo.rs` (remotes: add, rename, set-url, remove; push picks the remote;
clone from a local bare repo, refused URLs), `crates/frida-core` tests (terminal command per OS and preference,
detecting workspace/collections in a cloned folder, overrides: applied, renamed/deleted with the environment,
ignored for secrets), Vitest `GitPanel.test.tsx` (no remote → "Add remote…"), Playwright `e2e/git.e2e.ts` (clone
dialog → workspace opened; remotes dialog; Open in Terminal) and `e2e/envs.e2e.ts` (a local value leaves the file
unchanged). Manually: Open in Terminal on macOS, clone a private repo over SSH.
*Status 2026-12-17: built; the manual checks are open.*

### M25: One tab bar in the "all collections" view (Patrick's review)
- [x] With "Show all collections" on, the tab bar holds the tabs of every collection, in the order they were opened,
  the tooltip naming the collection (the page header shows the path anyway). Clicking a tab selects its collection (environment,
  History and Git follow). Showing one collection keeps the per-collection tab bars (§14).
- [x] Closing the active tab shows its neighbour in the shared bar, also from another collection; "Close others /
  to the left / to the right / saved / all" and the unsaved-changes question work across collections.
- [x] One preview tab in the shared bar; Ctrl+Tab and ⌘1…9 move through all tabs. Turning the view on restores
  the saved tabs of every collection, in the shared order of the last session.

**Acceptance:** Vitest `lib/tabOrder.test.ts` (order across collections, renames and previews keep their place,
neighbour after closing, saved positions), `stores/tabs.test.ts` (the shared order comes back after a restart),
`crates/frida-core/src/local_state.rs` (older state files load without positions); Playwright `e2e/workflow.e2e.ts` (tabs of two collections side by side, clicking a tab
selects its collection, closing shows the neighbour, positions saved).
*Status 2026-12-17: done.*

### M26: AWS secret sources in a dialog (feedback round 9)
- [x] The secrets table shows an AWS source as a one-line summary with **Edit**; a dialog configures it: the type
  (Secrets Manager, Cognito client secret, API Gateway key), its fields, the region, the profile and **Test**.
- [x] ARNs: every id field also takes the full ARN (secret, user pool, API key). The region comes from the ARN unless
  one is set. Stored in the existing fields, so the file format is unchanged; `frida-run` reads them the same way.
- [x] Secrets Manager: an explicit choice between the whole secret (plain) and one field of a JSON secret. **Test**
  reads the secret and offers its field names (never values) to pick from.
- [x] A profile per value, on this machine only (`aws-secret-profiles.json`, §4.6). Order: the value's own profile,
  then the account alias mapping, then the environment's profile. It follows the environment on rename, duplicate,
  move and delete.
- [x] A source per developer: **Saved** in the dialog is "Shared with the team" (the file) or "Only on this
  machine" (`aws-secret-sources.json`, §4.6), e.g. each developer's own API key or Cognito client. A local source
  wins over the file's source and over a keychain value; the file keeps its own (or none) for everyone else.
  `frida-run` ignores local sources. **Remove my source** goes back to the file's.

**Acceptance:** `frida-secrets` tests (ARN parsing for all three services, region from the ARN, JSON field names),
`frida-core` tests (per-value profile wins over alias and environment), local state tests (saved, renamed, deleted),
Playwright (configure each type in the dialog, test and pick a field, per-value profile). Manually: Patrick's real
accounts (an ARN in another region, a JSON field, two profiles in one environment).
*Status 2026-12-17: built; the manual check with real accounts is open.*

### M27: Edit variables in place, AWS login up front (feedback round 10)
- [x] **Log in to AWS** next to the environment picker when a profile that the active environments read secrets
  with has no valid SSO session. It checks every such profile (environment profile, account aliases, per-value
  profiles, global and collection environment) by asking the SDK for credentials only, on environment changes,
  window focus and every 5 minutes. The menu lists each profile with the environments and secrets that use it.
- [x] Every AWS error toast for an expired session (runner, Get new token, …) has a **Log in** action.
- [x] Hovering `{{var}}` shows plain values in an input right away (Patrick's review): Enter saves, Esc cancels, a
  click elsewhere saves a change; clicking into it pins the tooltip so moving the mouse away keeps it. **Go to** opens that place (request/folder/collection Vars, environment Variables or Secrets) and
  flashes the row; an undefined variable can be **added** to the active environment, the request, the collection
  or the global environment.
- [x] The inspector: click a value to edit it (keychain secrets too, typed hidden), go to, add; shadowed definitions link to their place.
- [x] Saved right away, unless the place has unsaved edits open: then the change joins them. A value kept only on
  this machine stays local; a secret from AWS is not edited here (go to its source).

**Acceptance:** `frida-secrets` (credential check errors), `frida-core` (`aws_profiles_in_use`), Vitest
`lib/varTargets.test.ts`, Playwright `e2e/variables.e2e.ts` (hover edit/cancel, add, go to, inspector, AWS login).
*Status 2026-12-21: built; a manual check with real SSO profiles is open.*

### Later (backlog, not scheduled)
- Declarative assertions (Bruno `assert` style).
- OpenAPI re-sync that preserves user edits.
- SSM Parameter Store, SigV4 auth.
- Code signing for Windows. (macOS signing: M13, auto-update: M14.)
- Additional codegen targets (HTTPie, fetch, Java HttpClient, Python).
- Postman import.

---

## 16. Decisions log

Deviations from and clarifications of this plan, newest last.

- **2026-10-15 (M0) tauri-specta RC.** The Tauri 2 line of tauri-specta exists only as release candidates.
  We use `tauri-specta =2.0.0-rc.25` with `specta =2.0.0-rc.25` and `specta-typescript 0.0.12`, pinned with `=`
  as upstream recommends. Upgrade all three together.
- **2026-10-15 (M0) TypeScript 6.0, not 7.** `typescript-eslint` supports only `typescript <6.1`. Revisit when it supports TS 7.
- **2026-10-15 (M0) `frida-core` depends on `specta` directly** (not behind a feature flag), so model types can
  derive `specta::Type` without `cfg_attr` noise. specta is not a Tauri dependency, so the "no Tauri in crates" rule holds.
- **2026-10-15 (M0) `unsafe_code = "deny"` via `[workspace.lints]`** in the root `Cargo.toml` instead of a
  `#![deny(unsafe_code)]` attribute per crate. The effect is the same, and every crate opts in with `[lints] workspace = true`.
- **2026-10-15 (M0) shadcn `cn` package.** Current shadcn/ui imports the `cn` helper from the `cn` npm package
  (by shadcn-ui) instead of a local `lib/utils.ts` with clsx + tailwind-merge. We follow upstream.
- **2026-10-15 (M0) pnpm workspace in `app/`.** `app/package.json` holds the Tauri CLI, and `app/ui` is a workspace
  member. There is a single lockfile at `app/pnpm-lock.yaml`. We respect pnpm's default `minimumReleaseAge`
  (no exclusions), so very fresh releases are skipped for a day.
- **2026-10-15 (M0) Bundle identifier `io.github.clon1998.frida`** (the GitHub-hosted convention). It is like an
  Android `applicationId` and also names the app data dir. If Frida gets its own domain, switch to that domain
  before the first public release, while few users have local data under the old id.
- **2026-10-15 (M0) Logs live in `<app data dir>/logs`**, rotated daily, keeping 7 files. Level via `RUST_LOG` (default `info`).
- **2026-10-15 (M0) TS bindings are regenerated by `cargo test`** (and on every debug start). CI fails if the
  committed `app/ui/src/bindings.ts` is stale.
- **2026-10-15 (M1) YAML crate: `serde-saphyr`.** `serde_yaml` is deprecated, `serde_yml` has a RustSec advisory, and
  `serde_yaml_ng`/`serde_norway` have been stale since 2024 and build on `unsafe-libyaml`. serde-saphyr is pure Rust and
  actively maintained, writes multi-line strings (scripts, docs) as `|` block scalars, and round-trips cleanly.
- **2026-10-15 (M1) Lists are written in block style** (one field per line) rather than the inline `{ name, value }`
  style in the §4 examples. Both parse; block style gives cleaner diffs. `enabled` is always written for key/value rows.
- **2026-10-15 (M1) Folders also get `settings` and `docs`**, needed for timeout inheritance (§7) and symmetry with requests.
- **2026-10-15 (M1) Format safety.** Files with an unknown `version` are rejected with an "update Frida" error before
  full parsing. Unknown fields are ignored, not preserved (preserving them is not practical with typed serde models).
  Writes are atomic (temp file + rename).
- **2026-10-15 (M1) CI**: lint & test on every push/PR (skipping docs-only changes); the 4-OS build matrix only on PRs
  and manual dispatch.
- **2026-10-15 (M1) `crates/frida-testserver`** (not in §3): a dev-only axum echo server with an HTTPS mode using a
  throwaway CA. Used by the HTTP integration tests and for manual testing (`cargo run -p frida-testserver`, port 8787).
- **2026-10-15 (M1) HTTP details.** The URL is the source of truth for the query string when sending (`params.query`
  mirrors it for the UI). A URL without a scheme gets `http://`. A new reqwest client is built per send in M1; connection
  reuse and cookie jars come with M2. reqwest's default system-proxy detection is left on (no proxy UI, per non-goals).
- **2026-10-15 (M1) Optional fields in generated TS.** specta marks `#[serde(default)]` fields as optional in TS (they
  may be missing on input). Values from Rust are always complete, so the UI converts them once with `Complete<T>`
  (`app/ui/src/lib/model.ts`), a type derived from the generated bindings rather than a hand-written copy.
- **2026-10-15 (M1) Editors.** A small CodeMirror 6 wrapper of our own (`components/editor/CodeEditor.tsx`) instead of a
  React wrapper package, to keep control for `{{var}}` decorations in M2. Split panes use `react-resizable-panels`
  (via shadcn Resizable); toasts use `sonner`.
- **2026-10-15 (M1 feedback) "New collection" asks only for a name** and creates `<workspace>/collections/<slug>`.
  "Add existing collection" still picks any folder, e.g. a collection in another repo.
- **2026-10-15 (M1 feedback) Additions not in the original plan:** Bruno-style bulk edit (`name: value` per line,
  `//` = disabled) for query params, headers and form fields; a breadcrumb bar above the request editor (the
  environment selectors from §14 go there in M2).
- **2026-10-15 (M1 feedback) Folder and collection settings open as tabs, like Bruno.** Clicking a folder opens its tab
  (and expands it); the gear next to the collection name opens the collection tab. Both have Headers, Auth, Vars,
  Script, Tests, Docs and Settings sub-tabs, and requests got the missing §14 sub-tabs. Everything is saved to YAML
  now; vars are applied from M2, auth from M3, scripts and tests from M5, and each tab says so. The tab kind is
  derived from the path (`""` collection, `*.yaml` request, otherwise folder), so persisted tab state stays a list of
  paths. Hover "+" buttons on folders and the tree root, and an empty-state with New request / New folder.
- **2026-10-15 (M2) Secret store API.** `frida-secrets` has a synchronous `SecretStore` trait (keychain via `keyring` 4,
  an Argon2id + XChaCha20-Poly1305 encrypted file, and an in-memory store for tests). Callers run it in
  `spawn_blocking`. The async `SecretProvider` for AWS Secrets Manager (§6) is added in M8 on top of it. Keychain
  entries use service `frida` and account `{scopeId}/{env}/{var}`. Global environments use `ws-<sha256(path)[..16]>`
  as scope id.
- **2026-10-15 (M2) Resolver details.** The highest layer that *defines* a name wins; a secret defined there without a
  value is reported as unresolved instead of falling back to a lower layer (so a missing secret is noticed). Depth 10
  means `{{v0}}` may reference down to `{{v10}}`. A variable whose value contains a secret counts as secret too.
  `process.env.*` and `$dynamic` names can't be shadowed by layers. Auth fields are resolved with M3.
- **2026-10-15 (M2) Active environments** are local state: the collection's in `state/{collectionId}.json`
  (`activeEnvironment`), the global one per workspace folder in `settings.json`.
- **2026-10-15 (M2) Environment editor is a tab** (path `@environments`), following the M1 feedback that settings
  should open as tabs rather than dialogs. The URL bar became a single-line CodeMirror editor for `{{var}}` highlighting.
  Key/value table inputs are not highlighted yet (plain inputs).
- **2026-10-15 (M2) Cookies** live in memory per collection and are shown in a "Cookies" sub-tab of the collection
  tab. The response-level "Cookies" tab from §14 is still open.
- **2026-10-15 (M3) Auth details.** Auth replaces a header of the same name set elsewhere. API keys in the query are
  URL-encoded and appended. Token endpoint requests use the collection's TLS settings. Tokens live in memory only (no
  keychain persistence yet). The redirect URI must be `127.0.0.1`/`localhost`; `{port}` picks a free port. The token
  viewer lists all cached tokens. "Get new token" on folders/collections uses their saved settings.
- **2026-10-15 (UI feedback) Table layout and environment picker.** Key/value editors are bordered tables (no
  description column: that would change the on-disk format, pending Patrick's call). One environment button with a
  menu for both scopes replaces the two selects.
- **2026-10-15 Environment colors (on-disk format, additive).** Environments have an optional `color` (a named UI
  color such as `red`), stored in the environment file so a team shares "prod is red". Old files stay valid; the
  field is omitted when unset. Requested by Patrick.
- **2026-10-15 (M4) curl and history details.** Import drops a Content-Type that equals the body mode's default (Frida
  adds it itself), maps `-u` to Basic auth, `-G -d` to query params and `--max-time` to the timeout; `-k` and cookie
  files only produce warnings. Export puts method and URL on the first line and uses `curl.exe` for PowerShell. History
  is per collection in the sidebar, masks resolved secrets *and* auth values (tokens, keys, Basic credentials), records
  failed sends (with the typed request) but not cancelled ones, and keeps 500 entries (`historySize` in settings).
- **2026-10-16 Console panel (addition, requested by Patrick).** A bottom panel (Ctrl/Cmd+J, status bar) logs every
  send of the session like Postman's/Bruno's console: the raw request as sent and the raw response, or the error.
  Secrets are masked (same masking as history), bodies capped at 64 KB, 300 entries kept in memory. Script
  `console.log` output (M5) will go to the same panel. Entries expand to a "Pretty" view (sections like Postman's) or
  a "Raw" view (the whole exchange as HTTP text, request line with path). To show *all* headers like Postman:
  requests get default `User-Agent: frida-http/<version>`, `Accept: */*` and `Accept-Encoding: gzip, deflate, br,
  zstd` unless set; the console records the headers as sent (plus `host`, `cookie`, `content-length`); and the main
  send decompresses bodies itself (flate2/brotli/zstd, already in the tree via reqwest) because reqwest's own
  decompression strips `Content-Encoding`/`Content-Length` from the response headers.

- **2026-10-16 Scripting design (M5).** The `req`/`res`/`bru`/`test`/`expect` API is plain JavaScript
  (`crates/frida-script/src/prelude.js`) over a JSON state; Rust only provides a few native hooks (`sendRequest`,
  `sleep`, `interpolate`, hashes, base64). Each script gets a fresh QuickJS runtime on a blocking thread (QuickJS is
  `!Send`). Pre-request scripts see the unresolved request (Bruno behaviour); changed headers replace the inherited set.
  `bru.setEnvVar` is a session override unless `{ persist: true }` (Bruno persists immediately; we avoid surprise git
  changes), never for secrets. `crypto` is a small built-in helper set instead of `crypto-js`; dayjs is vendored.
  `bru.sendRequest` follows axios (non-2xx rejects). Runtime variables are JSON values (objects allowed, as in Bruno).
  The Tests tab, the response's test count and script `console.log` lines in the console panel complete it. Added
  crates: rquickjs (with `futures`), sha1, md-5, hmac; npm: @codemirror/lang-javascript for script highlighting.

- **2026-10-16 OpenAPI import (M6).** No OpenAPI crate: the spec is read into `serde_json::Value` (YAML via
  serde-saphyr) and walked by hand, one code path for 3.0 and 3.1 (`openapiv3` is 3.0-only; `oas3` is strict about
  real-world mistakes). `serde_json`'s `preserve_order` feature is on so folders and requests keep the spec's order.
  Details beyond §11.1: tag order follows the top-level `tags` list; operation `security` that differs from the API's
  becomes request auth (`[]` → no auth); several alternatives → the first, with a warning; credentials become
  `{{variables}}` in the `default` environment (secrets without value, listed in the summary); implicit OAuth2 and
  cookie API keys/parameters produce warnings; `readOnly` properties are left out of example bodies; XML bodies are
  rendered from the example; non-JSON `+json` types get an explicit `Content-Type` header. The import dialog previews
  the summary before writing, and the target folder defaults to `<workspace>/collections/<title>`.

- **2026-10-16 `fri` scripting object (requested by Patrick).** The scripting object is `fri` (Frida's own name);
  `bru` is the same object under Bruno's name, so Bruno scripts and imported Bruno collections run unchanged. Docs,
  samples and error messages use `fri`. §10's `bru.*` list applies to `fri.*`.

- **2026-10-16 Milestone order (requested by Patrick).** M9 (Bruno import) was done right after M6, before M7;
  then the original order continues (M7, M8, M10).
- **2026-10-16 Bruno import (M9).** Both formats: `.bru` (own block parser following Bruno's grammar) and the YAML
  OpenCollection format (default since Bruno 3.1). Folders and requests keep Bruno's order (folders first, by `seq`).
  Deviation from §11.2: `assert` rows are **converted to tests** (`res.status: eq 200` →
  `test(..., () => expect(res.status).to.eql(200))`, all of Bruno's operators); only rows that can't be converted
  stay as comments with a warning. `vars:post-response` become `fri.setVar(...)` lines at the start of the
  post-response script. GraphQL requests become JSON POST bodies; SPARQL a text body with its content type. Relative
  file paths (multipart, file bodies) become absolute paths into the Bruno collection. Unsupported auth (digest,
  NTLM, AWS SigV4, OAuth1, WSSE, Akamai) and the implicit OAuth2 grant become "none" with a warning; gRPC/WebSocket
  requests are skipped with a warning. Script calls Frida lacks are listed per script; disabled environment
  variables are left out with a warning. The Bruno folder is only read, never changed.

- **2026-10-16 Git panel (M7).** `frida-git` runs the system `git` through one function with an allowlist of
  subcommands (`status`, `add`, `restore --staged`, `rm --cached`, `diff`, `commit`, `fetch`, `push`, `pull`,
  `for-each-ref`, `switch`, `init`, `rev-parse`) and forbidden flags (`--force`, `--hard`, ...); `GIT_TERMINAL_PROMPT=0`
  and timeouts keep it from hanging. Status, "stage all" and file paths are limited to the collection folder, so a
  collection inside a bigger repository doesn't touch other files. Pushing a branch without upstream sets it to
  `origin/<branch>`. Branch switching is refused while *tracked* files have changes (untracked files don't block).
  The status bar shows branch, changed files and ahead/behind; it refreshes on file changes and window focus
  (the watcher ignores `.git`). Diffs open in a dialog with a simple diff highlighter.

- **2026-10-16 AWS (M8).** The SDK sits behind a `SecretFetcher` trait (`frida-secrets::aws`) so tests use a fake.
  The profile per environment is local state (collection state / app settings), never the shared file. Sending
  fetches AWS secrets that aren't cached; the inspector (and curl export) only reads the cache, so typing never
  calls AWS. An environment with AWS secrets but no profile fails the send with `aws_profile_required`; the UI asks
  for a profile and sends again. Errors carry the environment and, for expired SSO, the `aws sso login --profile X`
  command (copy button). Profiles are parsed from the INI files (`AWS_CONFIG_FILE`/`AWS_SHARED_CREDENTIALS_FILE`
  respected). The Cognito preset is a UI helper that fills token/auth URLs from domain + region (stored only as
  `preset: cognito` and the URLs). Added crates: aws-config, aws-sdk-secretsmanager (planned in §2).

- **2026-10-16 Disabled environment variables (on-disk change, requested by Patrick).** Environment variables and
  secrets can be disabled like other rows: `enabled: false` in the environment file (only written when false, so
  existing files are unchanged); disabled variables are ignored when resolving and never fetched from the keychain or
  AWS. Bruno imports keep disabled environment variables (disabled) instead of dropping them. All key/value tables
  (params, headers, form and multipart fields, variables at every level, environment variables/secrets) can be
  reordered by dragging (or with the keyboard); editing the URL keeps disabled query params at their position.

- **2026-10-16 Environment order (on-disk change, approved by Patrick).** Environments can be reordered by dragging
  them in the environment editor. The position is an optional `seq` in each environment file (like requests), only
  written once the list has been ordered, so existing files don't change. Unordered environments (`seq` 0 or missing)
  come after ordered ones, by name. Once a scope is ordered, new and duplicated environments go last. Saving an
  environment keeps the `seq` that is on disk; only `reorder_environments` changes it.

- **2026-10-16 Settings dialog (requested by Patrick).** App settings open as a dialog (gear in the footer and on
  the start screen, Ctrl/Cmd+,), not a tab: they are per machine and must work without a collection. Every change is
  saved and applied at once. Sections: Appearance (theme system/light/dark, accent color, UI size via the root font
  size, editor font size), Git (program path, checked with `git --version`), AWS (config and credentials file,
  secret cache time, "forget fetched secrets"), History (entries to keep). Stored as `preferences` in
  `settings.json`; the old top-level `theme` and `historySize` (never editable) are dropped. Rust clamps values to
  allowed ranges. The git path is a process-wide setting in `frida-git`; AWS files go to the SDK via
  `EnvConfigFiles` (`aws-runtime`, already a dependency of aws-config, now listed directly).

- **2026-10-16 Remaining §14 response viewer items.** The JSONPath filter is built: a field next to Pretty/Raw,
  filtered in Rust (`frida_core::jsonpath`, crate `serde_json_path`, RFC 9535; filter expressions are parsed, never
  run as code) on the cached full body, so typing doesn't send megabytes through IPC. One match shows the value,
  several or none an array; Copy copies what is shown. The **Timeline** tab is not built: the console panel shows the
  request as sent (resolved headers, body) and the response, which covers it. The **network status** in the status
  bar is dropped: a failed send already says what went wrong, and online/offline says nothing about a given API.

- **2026-10-16 OpenAPI grouping by path (requested by Patrick).** Tag-only folders were too flat compared with
  Postman and Bruno. The OpenAPI import has a "Folders from" choice: *URL paths* (default, nested folders per static
  segment) or *tags* (the previous behaviour). `OpenApiGrouping` is passed to `preview_openapi`/`import_openapi`.
  The importer also orders a combined requirement so the primary scheme (e.g. OAuth2) comes first and API keys follow,
  as the auth editor expects (§4.5).

- **2026-10-16 Pinned workspaces (requested by Patrick).** The workspace menu and the start screen show pinned
  workspaces first, then at most 5 recent ones (10 are still remembered). Entries can be pinned/unpinned and removed
  from the list: on hover in the menu (a right-click menu inside an open dropdown fights Radix for focus), by
  right-click on the start screen. `pinnedWorkspaces` is new in the local `settings.json` (§4.6); no repo format change.

- **2026-10-16 M12 scope (decided with Patrick).** From the second feedback round, the bugs were fixed right away and
  four features were planned as M12: diffs use `@codemirror/merge` (chosen over `@git-diff-view/react` and
  `diff2html`: we already ship CodeMirror, so it's small and matches the theme); Frida archives are a zip of the
  on-disk YAML plus a manifest (not a second single-file format); Playwright tests run against Vite with a mocked IPC
  (`tauri-driver` doesn't support macOS).

- **2026-10-16 Keychain read cache.** Every inspection (while typing) read every active secret from the OS keychain;
  on macOS each read can show an access prompt, and an ad-hoc signed debug build loses "Always Allow" on every
  rebuild, which flooded the user with prompts. The app now wraps the keychain in `frida_secrets::CachedStore`: each
  secret is read at most once per run, failed/denied reads are remembered too, and `set`/`delete` update the cache.
  Values stay in process memory only (never written anywhere); edits made outside Frida show up after a restart.

- **2026-10-16 Copy and move environments (requested by Patrick).** An environment's context menu has "Copy to
  clipboard" (its YAML, secret values never included, so secrets arrive "unset"), "Copy to ▸" and "Move to ▸"
  (global ↔ collection, collection → another collection; secret values go along through the keychain, never a
  file). "Paste…" in the editor adds a copied environment. A taken name gets a number (`dev 2`). Moving the active
  environment clears the selection where it was. Commands: `environment_yaml`, `paste_environment`,
  `transfer_environment`; core: `storage::add_environment`, `secrets::transfer_environment`. No on-disk change.

- **2026-10-17 Param descriptions (on-disk change, approved by Patrick).** `KeyValue` and `PathParam` get an optional
  `description` (`skip_serializing_if` empty, so existing files are unchanged byte for byte). Tables show a
  "Descriptions" column (on automatically when a row has one; path params always). Imported from OpenAPI parameter
  descriptions and Bruno `@description` annotations (`.bru`) / `description` (Bruno YAML). Editing the URL keeps
  descriptions by param name, also from the saved request when a param vanishes while the URL is being typed.
  Collection, folder and request docs already existed (Docs tab). In the UI's `Complete<T>`, `description` stays
  optional because Rust leaves empty ones out.

- **2026-10-17 M14–M17 planned (decided with Patrick).** Next: auto-update (M14), a CLI runner with JUnit output (M15),
  an HTTP proxy (M16, moved out of the non-goals) and more AWS sources with per-secret accounts (M17). Not needed for
  now: declarative assertions, Postman import, OpenAPI re-sync, more codegen targets. AWS profiles are per
  environment today; per-secret accounts use aliases so the YAML stays machine-independent.

- **2026-10-17 Auto-update (M14).** Deviations from the plan: (1) **every** installer updates itself, not only
  `.app`/NSIS/AppImage: `tauri-plugin-updater` 2.14 looks up `{os}-{arch}-{installer}` keys, so `latest.json` has
  entries for `.deb`, `.rpm` and `.msi` too (the plan expected a "download it yourself" notice for those). (2) The UI
  uses Frida's own commands on the plugin's Rust API instead of the plugin's JS package: no npm dependency, types via
  tauri-specta, and the busy check and cancel live in Rust. (3) `requireSignedVersion` is on from the start (no older
  updater release exists that would need re-signing): the signature also covers the version, so an altered manifest
  can't serve an old release as a new one. (4) Updater artifacts are enabled by a release-only config overlay
  (`tauri.updater.conf.json`), so local and CI builds don't need the private key. (5) The plugin brings rustls'
  `ring` backend next to reqwest's `aws-lc-rs`; the app installs `aws-lc-rs` as the process default at startup and the
  test server names its provider, otherwise rustls can't choose and panics. Release notes in `latest.json` are the
  draft's notes at build time; edits made before publishing don't reach it (rerun the manifest job if needed).
  Development builds never check on their own and can't install.

- **2026-10-17 CLI runner (M15).** Binary name `frida-run` as planned. Arguments with `clap` 4.6 (derive), the
  standard Rust CLI parser. Additions to the planned flags: `--workspace` (global environments; default: the
  nearest `frida-workspace.yaml` above the collection), `--aws-profile` (default `AWS_PROFILE`, else `default`, so
  plain AWS env credentials work), `-v/--verbose` (script `console.log` to stderr). `FRIDA_SECRET_<name>` also
  matches the upper-case form (`FRIDA_SECRET_CLIENTSECRET`), since Windows and many CI systems are
  case-insensitive or upper-case only; a given secret wins over its AWS source. `--var` sets runtime variables (the
  top layer). Core changes: `Session::skip_tls_verify` (for `--insecure`, applied to the collection the pipeline
  loads, so requests, token calls and `fri.sendRequest` all follow it) and `frida_core::mask` is public so the CLI
  masks like history and the console (plus each send's auth values). JUnit XML is written by hand (no XML crate).
  With `--reporter junit|json` and no `--output`, progress lines go to stderr so stdout is only the report. Exit 2
  also for Ctrl+C, a `setNextRequest` loop or an unknown request name; `--bail` stops after the first failed or
  unsent request. Release archives are named without the version (`frida-run-<target>.tar.gz`) for stable
  `releases/latest/download` URLs. The auth code grant prints the sign-in URL instead of opening a browser.

- **2026-10-17 HTTP proxy (M16).** The proxy settings travel on `PreparedRequest` (`proxy: ProxySettings`, set
  from `Session::proxy`), so the send, OAuth2 token calls, "Get new token" and `fri.sendRequest` all build their
  client with it in one place (`build_client`). Manual mode uses `reqwest::Proxy::custom` with Frida's own bypass
  matcher (`frida_core::network::Bypass`: hosts, `*.domain`/`.domain`, IPs, CIDRs; ports ignored), so Frida
  knows per URL whether the proxy is used: console entries and history get `proxy: "via proxy <url>"` (new
  nullable `proxy` column, added to old databases on open). The default bypass list is `localhost, 127.0.0.1,
  ::1`. New `SendError::Proxy`/`ProxyAuth` (`ErrorCode::Proxy`) with hints; a 407 is detected both as a response
  (plain HTTP) and as a failed CONNECT (HTTPS); "unsuccessful tunnel" (proxy reached, server not) stays a
  connect error. **The per-collection switch is local state** (`state/<id>.json` `bypassProxy`, set at once by
  `set_collection_bypass_proxy`), not `collection.yaml`: the proxy is per machine too, so this needs no
  on-disk format change. The password lives in the keychain (`app/network/proxyPassword`), is read only for a
  manual proxy with a username, and the built settings are cached until the settings or the password change.
  **AWS**: the SDK's default client ignores proxies, so `frida-secrets` builds it with `aws-smithy-http-client`
  (already in the tree; `Builder::build_with_connector_fn` + `ConnectorBuilder::proxy_config`, a hook the crate
  marks `doc(hidden)`); System mode means `HTTPS_PROXY`/`NO_PROXY` there (the SDK can't read OS settings),
  SOCKS proxies fall back to the environment for AWS. SOCKS5 for requests via reqwest's `socks` feature (not
  covered by an integration test). The per-collection switch doesn't affect AWS calls. CLI: `--proxy URL` (login
  in the URL, masked), `--proxy-bypass`, `--no-proxy`; default is the environment.

- **2026-10-17 Auth test audit (asked by Patrick).** Every auth method now has an end-to-end test against the
  mock provider (`crates/frida-core/tests/auth.rs`): Basic, Bearer and query API keys as the server sees them,
  "no auth" overriding the collection, OAuth2 token placement in another header and in the query, authorization
  code with and without PKCE (checked in the browser URL), refetch without a refresh token, fallback after a
  rejected refresh, "Get new token" and "Clear", plus `frida-run` with OAuth2 and a secret from
  `FRIDA_SECRET_*`. The mock got the clients `no-refresh` and `refresh-fails`. The audit found a leak: OAuth2
  tokens and other auth values printed by a post-response script were not masked in the script log (console,
  `frida-run -v`); the pipeline now masks them too (`Pipeline::sensitive`). The Cognito preset has no Rust logic
  (it only fills URLs in the UI; `cognito.test.ts`).

- **2026-10-17 More AWS sources (M17).** Official SDK crates (`aws-sdk-cognitoidentityprovider`,
  `aws-sdk-apigateway`, chosen by Patrick over hand-signed requests): same credentials, SSO, proxy and errors as
  Secrets Manager. `frida-secrets` reads an `AwsTarget` (secret, Cognito client secret, API key) instead of a bare
  secret id; the cache key and the error messages use it. New source types `cognito-client-secret`
  (`userPoolId`, `clientId`) and `api-gateway-key` (`apiKeyId`), and an optional `account` on every AWS source
  (additive format change, approved in the plan; only written when set). The Cognito region defaults to the pool
  id's prefix. The alias → profile mapping is per machine in `settings.json` (`awsAccounts`), shared by all
  workspaces (an alias names an AWS account, not a workspace). An unmapped alias fails a send with
  `aws_account_required`; the profile dialog asks and sends again. Secrets with an alias don't need the
  environment's profile, so the profile picker only shows when some AWS secret has no alias. CLI:
  `--aws-account alias=profile`. `ApiError.aws` is boxed (clippy `result_large_err` after adding `account`). The
  UI's `Complete<T>` now drops keys typed `?: never` (tauri-specta's markers for the other variants of a tagged
  enum), which `-?` had made impossible to satisfy. Fixed on the way: double-clicking a profile in the dialog did
  nothing (stale state).

- **2026-10-18 Website (asked by Patrick).** A landing page with quick start, downloads and the docs, at
  <https://clon1998.github.io/frida/>, in `site/` in this repository (docs and code change in the same PR).
  **Astro + Starlight** on **GitHub Pages**, chosen over a hand-written React app on own hosting: static HTML (fast,
  indexable), docs sidebar, search (Pagefind) and dark mode built in, free hosting. A separate pnpm project, so
  the app's dependencies are unaffected. `docs/` stays the single source: `scripts/sync-docs.mjs` turns it into
  pages at build time (title from the `# heading`, links rewritten). Download buttons read the latest release from
  the GitHub API at build time; `site.yml` rebuilds on `release: published`. Screenshots come from the real UI
  against the e2e fake backend (`app/ui/e2e/site-screenshots.e2e.ts`, skipped in the normal e2e run), in light
  and dark, with the fake's placeholder names replaced in the DOM before each shot.
  Same day: **MIT license** (Patrick's choice; `LICENSE`, `license` in the workspace `Cargo.toml`, which Tauri also
  uses for the bundles), and pages for people evaluating Frida: `docs/security.md`, `teams.md`, `migrating.md`
  (Postman/Bruno), `faq.md` (requirements: macOS 11+, the binary's minimum; limitations), `SECURITY.md` (private
  vulnerability reports) and issue templates. A link preview card (`og.png`) is generated with the screenshots.

- **2026-10-19 (M18, decided with Patrick) A variable's own name inside its value means the next lower
  definition.** Wanted: `baseUrl: {{baseUrl}}/v1` in the collection environment on top of the global environment's
  `baseUrl`; before, that was a cycle. Chosen over explicit scopes (`{{global.baseUrl}}`): no new syntax, works for
  every layer (folders too) and with Bruno imports. Scoped names could still be added later. The resolver keeps the
  layer index of each variable being expanded and starts the lookup for the same name one layer below it; a lower
  definition used this way isn't reported separately (it appears as shadowed). A lower secret without a value is an
  error, not a fallback further down. Syntax colors: Bruno's current palettes (`themes/{light,dark}` in its repo)
  as `--syntax-*` theme variables; `@codemirror/language` and `@lezer/highlight` became direct dependencies at the
  versions already in the lockfile (two copies of `@codemirror/language` would break highlighting).

- **2026-10-21 (M19) Everything the app sends goes to the console; token viewer context.** The send functions take
  one callback, `on_console: &(dyn Fn(ConsoleEvent) + Send + Sync)`, for script logs and HTTP exchanges besides the
  request itself (OAuth2 token requests, `fri.sendRequest`); the request itself is still logged by the caller from
  the result. Token requests are built before sending so the console shows what went out; the client secret,
  password, Basic header and returned tokens are masked. `fri.sendRequest` entries are collected by the script
  host and passed on after the script, like its logs (the callback can't move to the script's thread). AWS SDK
  calls are not in the console (they aren't requests the user wrote). Tokens remember the active environments when
  fetched (`dev · shared`); `list_oauth2_tokens` takes the item's context (like `inspect_request`) and marks the
  tokens it would use. "Get new token" and the token list take the auth as edited (`auth`), which replaces the saved
  auth of the request, folder or collection. Renaming in a tab is a draft change; saving writes the document and
  then renames the file (`rename_item`), so the sidebar's Rename stays a direct file operation.
  Confirmed with Patrick: inherited auth always comes from the *saved* folder/collection, never from unsaved
  edits in another open tab (only the item's own tab uses its unsaved auth).

- **2026-10-23 (M20) Remember the last workspace and collection (requested by Patrick).** Both are local state in
  `settings.json` (§4.6), no repo format change: `lastOpenWorkspace` is set by `open_workspace` and cleared by
  `close_workspace` and "Remove from list"; `activeCollections` maps a workspace folder to its last selected
  collection (`set_active_collection`, checked against the open workspace). On start the UI loads the settings and
  opens `lastOpenWorkspace`; while it does, neither start screen nor shell is shown (no flash), but the start screen
  still renders right away while settings load. A folder that can't be opened shows the error and is cleared, so it
  isn't retried on every start. When the workspace list refreshes, the collection selected in this session wins over
  the remembered one, then the first usable collection.

- **2026-11-02 (M21) Response body doesn't wrap by default.** CodeMirror draws only the visible lines and
  estimates the height of the others. Wrapped lines can only be estimated, so as they are drawn CodeMirror corrects
  the scroll position by a few hundred pixels. WebKit applies a scrollbar drag as deltas, so these corrections added
  up and the content ran ahead of the mouse. Unwrapped lines all have the same height, so the estimate is exact
  (measured: 0 px drift vs. 100–750 px per jump). Request body and script editors still wrap: they are small and
  are typed in.

- **2026-11-02 (M22) All collections in the sidebar (requested by Patrick).** Patrick picked stacked sections with
  sticky headers over a collection rail and a plain Bruno-style tree. Tabs, environments, History and Git stay per
  collection: the list only changes how you get to a collection, and working in one selects it. Expanding a section
  doesn't select it, so you can look into another collection without the tab bar switching. The toggle is local state
  (`showAllCollections` in `settings.json`, §4.6), no repo format change. Which sections are expanded is kept for the
  session only. Collections that can't be loaded are left out of the list (the picker still shows them as missing).
- **2026-11-02 (M22) The collection order is shared.** Reordering rewrites the `collections:` list in
  `frida-workspace.yaml` (format unchanged, only the order), so the team sees the same order and the move shows up as
  a small diff. Chosen over a per-machine order in `settings.json`, which would have left the file alone but given
  everyone their own order. Moving a collection to where it already is doesn't rewrite the file.

- **2026-12-16 (M23) Unsaved edits are kept across restarts (requested by Patrick).** They go into a new local file
  `state/{collectionId}.drafts.json` (§4.6), next to the tab state, never into the repo. A separate file so the tab
  state stays small and a draft that can't be read (e.g. after a model change) only loses itself: drafts are read one
  by one. Each draft keeps the version from disk it started from, so a file changed while the app was closed
  (git pull) shows the existing conflict banner instead of one side silently winning. Drafts hold only what saving
  would write to the request/folder/collection YAML anyway; the environment editor (secret values) is left out.
  Written with the tab state, 500 ms after the last change, and once more on quit (next entry).
- **2026-12-16 (M23) File drops use Tauri's webview drag-drop event.** The HTML `drop` event in a webview has no
  file paths, and the import commands need paths. While an import dialog is open, a drop anywhere on the window
  counts (the dialog is modal). Without a dialog open, the drop opens the matching import, chosen by the name
  (`.zip`, `.yaml`/`.yml`/`.json`, no extension = Bruno folder); the UI can't look at the file, so the import's
  preview is the real check. Only in an open workspace; the start screen ignores drops.
- **2026-12-16 (M23) Quitting waits for the UI to write its local state.** Closing the window is held back
  (`prevent_close`) and Rust emits `quit-requested`; the UI writes the tab state and drafts (not the request files),
  then calls `quit_app`. After 3 s Rust quits anyway, so a
  hung UI can't keep the app open. On macOS ⌘Q can't be held back (`applicationWillTerminate` ends the app), so the
  default menu's native Quit is replaced by our own "Quit Frida" item with the same shortcut. Restarting for an
  update (`restart`) and quitting from the Dock or at shutdown aren't intercepted; the 500 ms autosave covers those.
- **2026-12-16 (M23) OpenAPI from a URL is downloaded by Rust**, like every other request, through the proxy from
  the settings, with a 30 s timeout and a 20 MB limit. The UI never fetches anything itself. The same commands take
  a file path or an `http(s)://` URL; external `$ref`s are still not followed.

- **2026-12-17 (M24) Per-user environment values are local overrides (requested by Patrick's team).** Teams keep
  environments in git, but some values are personal (username, local port, own tenant) or were typed in as plain
  values. Editing them changed the shared file, so everyone saw a diff. Patrick picked local overrides: an override
  replaces a variable's value inside its environment (§5.1 is unchanged), lives in `env-overrides.json` (§4.6) and
  never touches the YAML, so the file stays the shared template. Rejected: `git update-index --skip-worktree`
  (invisible, breaks pulls when the file changes upstream), gitignored `*.local.yaml` files (on-disk format change,
  duplicated environments) and forks/branches per user (users can't create repos, branches are clumsy). Only
  existing, non-secret variables can be overridden. The CLI runner ignores overrides (it runs in CI; `--var` covers
  local runs).
- **2026-12-17 (M24) Clone and remotes join the git command set (§12).** `clone` gets the URL after `--` and a
  refused-transport check; `remote` is limited to listing, `add`, `rename`, `set-url` and `remove`. Removing a remote
  deletes no commits (only its remote-tracking refs), so it is allowed after a confirmation in the UI. Clone uses a
  10 minute timeout instead of the 2 minutes of fetch/push.
- **2026-12-17 (M24) Clone lives in the collection menu, not the workspace menu (Patrick's review).** Git is per
  collection (§12): a repository holds one or more collections, the workspace is a personal list of paths. So with
  a workspace open, cloning adds collections; a repository that is itself a workspace is only opened after asking.
  The start screen keeps "Clone from git…" for both cases. The collection menu had grown to ten entries, so adding
  and importing moved into submenus.
- **2026-12-17 (M25) One tab bar in the "all collections" view (Patrick's review).** Replaces M22's "tabs stay per
  collection" for that view: switching collections replaced the whole tab bar, which felt like losing your place.
  Tabs are still stored and persisted per collection (`state/{collectionId}.json`, drafts), so turning the view off
  gives every collection its own bar back. The shared order is kept in the tabs store (`order`, updated in the one
  place tabs change). For restarts, each collection's state saves its tabs' positions in that order
  (`tabRanks`, parallel to `openTabs`, §4.6); restoring sorts by them, collection by collection. No new file, and
  older state files simply have no positions. The active tab's collection is the active collection, so the environment picker, History and Git always
  match the tab you look at. "Reopen closed tab" stays per collection (the active one).
- **2026-12-17 (M24) "Open in Terminal" starts a fixed program with the folder as its only argument** (or working
  directory), never through a shell, so a folder name can't inject a command.
- **2026-12-17 (M26) AWS sources get a dialog; ARNs and per-value profiles stay out of the format.** The inline
  fields (up to five per cell) confused Patrick's team. ARNs go into the existing id fields (`secretId`,
  `userPoolId`, `apiKeyId`), which Rust parses at fetch time, so files written before M26 stay valid and `frida-run`
  needs no change. The per-value profile is personal (profile names differ per machine), so it is local state; the
  account alias stays for teams that want one shared name. **Test** never sends secret values to the UI, only
  whether reading worked and, for JSON secrets, the field names.
- **2026-12-17 (M26) An AWS source can be per developer (Patrick's team).** Some values are one per team (a
  third party's single API key), others one per developer (own API key, own Cognito client). Like M24's local
  values, the dialog offers "Shared with the team" or "Only on this machine"; the local source lives in
  `aws-secret-sources.json` and wins over the file's source and over a keychain value. The file can stay at
  `secret: true` (each developer brings their own) or hold a shared default. Chosen over per-user files in the
  repo, which would put everyone's key ids into git.
- **2026-12-18 (feedback) Collection and folder docs are `README.md` files** (were `docs:` in `collection.yaml` /
  `folder.yaml`), so git hosts show them next to the requests. Reading prefers `README.md` and still accepts an
  old `docs:`; the next save writes `README.md` and drops `docs:` (no bulk migration, so diffs only touch what the
  user edits). A README is rewritten only when its text changed (it keeps its bytes otherwise), and emptying the
  docs in Frida deletes it. Creating or importing a collection never deletes or overwrites an existing README
  (the folder may be a repo with its own). Requests keep `docs:` in their file (a request is one file). The Docs
  tab got a Markdown preview (`react-markdown` + `remark-gfm`, raw HTML not rendered, links open in the browser
  through the `open_link` command, which only allows http(s) and mailto).
- **2026-12-18 (feedback) Frida runs `aws sso login` on request** (was: never, only a copy button). An expired SSO
  session now shows **Log in** next to the command, in the response pane and in the AWS source dialog's Test. It
  runs the AWS CLI's `aws sso login --profile X` (no shell, the profile as its own argument), which opens the
  browser; Frida waits up to 5 minutes and then sends or tests again. Chosen over the SSO device flow in Rust
  (`aws-sdk-ssooidc`), which would mean reimplementing the CLI's token cache. The CLI is looked up on the PATH and
  in Homebrew's and the AWS installer's folders, since apps started from the Dock get a short PATH. Also, the SSO
  portal's "UnauthorizedException: Session token not found or invalid" now counts as an expired session.

- **2026-12-21 (M27) The login check asks AWS for credentials, not for the token file.** Reading
  `~/.aws/sso/cache` can't tell whether an expired access token still refreshes (sso-session profiles), so it
  would nag hourly. `provide_credentials()` for the profile is the real answer, costs one SSO portal call per
  profile, and never reads a secret. A failed check for another reason (offline) doesn't show the button.
- **2026-12-21 (M27) In-place edits save right away** (like Postman and Bruno), except into a place with unsaved
  edits, where they join the draft so the tab and the file can't disagree.

## 17. Testing strategy

- **Unit tests** in each crate cover the resolver, YAML round-trips, auth header building, curl gen/parse, `.bru` parser and OpenAPI mapping.
- **Snapshot tests** use `insta` for importers and codegen.
- **Integration tests** for HTTP use a local mock server (`wiremock` or `axum` test server) for all methods, body types, TLS with a self-signed CA, timeouts, cookies and OAuth2 flows.
- **Git tests** use temp dirs plus a local bare remote.
- **UI**: Vitest for stores and utilities, plus a small Playwright or WebDriver smoke test later (optional).
- Fixtures live in `testdata/`.
