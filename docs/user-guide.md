# User guide

How Frida is organised and how its main features work. For the file layout on disk see
[file-format.md](file-format.md), for scripts and tests see [scripting.md](scripting.md).

## Concepts

```
Workspace                 frida-workspace.yaml + global environments
└── Collection            collection.yaml + collection environments (often one per API, one per repo)
    ├── Folder            folder.yaml (nested folders allowed)
    │   └── Request       <slug>.yaml
    └── Request
```

- A **workspace** is a folder that lists collections. A collection can live inside the workspace folder or
  anywhere else, for example in the git repo of the API it describes.
- **Collections**, **folders** and **requests** form the sidebar tree. Collections and folders can define headers,
  auth, variables, scripts, tests and settings that everything below them inherits.
- The sidebar shows one collection at a time; pick another with the menu at the top. The **Show all collections**
  button next to it lists every collection instead, each with a collapsible header that stays on top while you
  scroll. In this view all collections share **one tab bar**: tabs stay open side by side in the order you opened
  them (hover a tab to see its collection). Opening a request or clicking its tab selects its collection, so the
  environment, History and Git follow. With one collection shown, each collection keeps its own tabs instead.
  Drag a collection's header to reorder the list; the order is saved in `frida-workspace.yaml`, so your team sees it
  too.
- **Remove collection…** (the collection menu, or right-click the collection) takes a collection out of the
  workspace; its files stay on disk, so you can add it again. Tick **Also delete its folder** to delete the files
  too, which can't be undone.
- Everything is a plain YAML file. Commit the collection to git and your team gets the same requests, with clean
  diffs. Nothing machine-specific (open tabs, AWS profiles, history, secret values) goes into those files.

Click a request to open it in a tab. Click a folder, or the gear next to a collection's name, to open its settings
as a tab. Each collection has its own set of tabs, which come back the next time you open it.

Every collection, folder and request has a **Docs** tab: Markdown with an **Edit** and a **Preview** view (tables,
task lists and links like on GitHub; links open in your browser). A collection's or folder's docs are its
`README.md`, so they show up when you browse the repo on GitHub or GitLab, and a README you write outside Frida
shows up in the tab.

## Sending requests

- Pick a method (custom ones such as `PROPFIND` work), type the URL and press **Cmd/Ctrl+Enter** or Enter in the
  URL bar.
- Query params and the URL stay in sync: edit either one. `:name` segments in the URL become path params.
- Body modes: JSON, XML, text, form-urlencoded, multipart (text fields and files) and a binary file.
- Tables (params, headers, form fields, variables) have a **bulk edit** mode (`name: value` per line, `//` at the
  start disables a row), rows can be dragged into order and get an optional description.
- **Settings** per request, folder or collection: timeout (inherited, 30 s by default), TLS verification and extra
  CA certificates (PEM files, added to the system's).
- A slow request can be cancelled. Redirects are followed (up to 10).

The response viewer shows status, time and size, and has tabs for the body (pretty or raw, with search and a
JSONPath filter), headers, cookies and test results. Images are previewed. HTML is previewed in a sandboxed frame
with scripts disabled. **Save** writes the body to a file.

The **console** (Cmd/Ctrl+J) logs every request Frida sends, as it went over the wire: the resolved request, all
headers, the response and any script `console.log` output. Besides the request itself that includes OAuth2 token
requests (also failed ones, with the provider's answer) and `fri.sendRequest` calls from scripts, named after the
request they were made for (`Get order › OAuth2 token (client_credentials)`). Secret values are shown as `***`.

Renaming a request or folder by clicking its name in the tab header is an edit like any other: it is saved (and the
file renamed to match) with Cmd/Ctrl+S. **Rename** in the sidebar renames the file right away.

## Environments and variables

Write `{{name}}` anywhere: URL, params, headers, bodies, auth fields. While typing `{{`, the editor suggests the
variables in scope. Hovering a variable shows its value and where it comes from; unknown ones are underlined in red.

### Where a value comes from

When the same name is defined in several places, the highest layer wins:

| # | Layer | Where it is edited |
|---|---|---|
| 1 | Runtime variables | Set by scripts (`fri.setVar`), in memory until the app restarts |
| 2 | Request variables | The request's **Vars** tab |
| 3 | Folder variables | The folder's **Vars** tab (nearest folder first) |
| 4 | Collection environment | The active collection environment |
| 5 | Collection variables | The collection's **Vars** tab |
| 6 | Global environment | The active global (workspace) environment |

The **variables inspector** (the drawer on the right of a request) lists every variable the request uses, its
resolved value, the layer it came from and the values it shadowed. Click a value (or the pencil) to change it where
it is defined (a secret from the keychain too); the arrow opens that place and highlights the row. A variable that
isn't defined yet can be added to the active environment, the request, the collection or the global environment.

Hovering `{{name}}` in any field shows its value in an input you can change right there (secrets are only shown
masked): **Enter** saves, **Esc** cancels, and clicking elsewhere saves a changed value. **Go to …** opens the place
that defines it; for an undefined variable, pick where to add it. Changes are saved right away, unless that place
has unsaved edits open; then they join them.

Some names are always available:

- `{{process.env.NAME}}` reads an environment variable of the operating system.
- `{{$uuid}}`, `{{$timestamp}}` (unix seconds), `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}`,
  `{{$randomAlphaNumeric}}`: generated fresh on every send.

Values can refer to other variables (`{{baseUrl}}/v2`). Frida follows such chains up to 10 levels deep and reports
a cycle instead of looping. A variable that can't be resolved stays as `{{name}}` in the request and shows a warning;
the request can still be sent.

A variable can build on a lower layer's value of the same name: with `baseUrl: https://api.example.com` in the
global environment and `baseUrl: {{baseUrl}}/v1` in the collection environment, `{{baseUrl}}` is
`https://api.example.com/v1`. Inside its own value, a variable's name always means the next lower definition (like
`PATH=$PATH:/opt/bin` in a shell), so a folder can add `{{baseUrl}}/admin` on top. If no lower layer defines it,
that's reported as a cycle.

### Environments

Each workspace has **global** environments and each collection has its own. Choose the active ones with the
environment button in the breadcrumb bar (or **Cmd/Ctrl+E**); the selection is per machine. The environment editor
opens as a tab: add variables, mark them as secret, give an environment a color (prod in red helps), reorder,
duplicate, copy or move environments between the workspace and collections.

**Only on this machine**: the laptop icon next to a value keeps your own value (a username, a local port) out of the
file. The row is marked *local*, the file keeps its shared value, so git shows no change, and sending, the runner
and the inspector use yours. Click the icon again to use the file's value. A value you already typed moves into the
local value and the file goes back to its saved value. `frida-run` ignores local values; pass `--var` instead.

### Secrets

Mark a variable as **secret** and its value goes to the operating system's keychain (macOS Keychain, Windows
Credential Manager, Linux Secret Service). The environment file only says `secret: true`. Secret values are
masked in the inspector, the console, history and curl exports.

On Linux systems without a Secret Service, Frida falls back to an encrypted file in its data folder, unlocked with
a password you choose.

A secret can also come from **AWS**. Pick the source in the environment editor's Secrets tab; a dialog asks for
the details and can **Test** them:

- **Secrets Manager**: a secret name or ARN, and either the whole secret or one field of a JSON secret (Test lists
  the fields).
- **Cognito client secret**: a user pool id (or ARN) and app client id; Frida reads the client's secret, e.g. for
  OAuth2 client credentials with the Cognito preset.
- **API Gateway key**: an API key id or ARN; Frida reads the key's value, e.g. for an `x-api-key` header.

An ARN also gives the region. Each value can have its own AWS profile on your machine (**Profile on this machine**
in the dialog), which wins over the account alias and the environment's profile. The source itself is **shared**
through the file, or kept **only on this machine** when each developer has their own key or app client; the file
then keeps its own source (or none) for everyone else.

Frida asks which AWS profile to use for an environment the first time it needs one; the choice stays on your
machine, because profile names differ between people. A secret can instead name an **account alias** (e.g.
`shared-services`) when it lives in another AWS account than the environment's other secrets. The alias is saved in
the file for everyone; each person picks the profile for it once (Frida asks, and Settings → AWS → Accounts lists
them). Values are cached in memory for 15 minutes (Settings → AWS). When an SSO session used by the active
environments has expired, **Log in to AWS** appears next to the environment picker; its menu lists each profile and
the secrets that need it. Logging in runs `aws sso login --profile …` for you (it opens the browser). Errors about an
expired session have a **Log in** button too, and the response pane sends again after it. If access is denied, the
error names the IAM permission that's missing.
Setup, several accounts and an example IAM policy: [Secrets from AWS](https://clon1998.github.io/frida/how-to/aws/).

## Auth

Set auth on the collection, a folder or a request. **Inherit** (the default) takes it from the nearest folder, then
the collection.

- **Basic**, **Bearer** and **API key** (header or query).
- **OAuth2**: client credentials, password, and authorization code with PKCE. For the authorization code grant,
  Frida opens your browser and waits for the redirect on `127.0.0.1`. There is a **Cognito** preset that fills the
  URLs from the user pool domain and region.
- Schemes can be combined, for example OAuth2 plus an API key header.

Step by step, with the Cognito preset and common errors:
[Authentication and OAuth2](https://clon1998.github.io/frida/how-to/auth/).

Tokens are cached in memory and refreshed before they expire. **Get new token** uses the auth as you see it,
including changes you haven't saved. **Show tokens** lists the cached tokens: first the ones the request (or folder,
collection) uses with the active environments, then the others, folded away. Each token shows the environment it was
fetched in, the token URL and when it expires, with **Copy** (the raw token), **Decode** (the full token and its JWT
claims) and **Clear**.

## Scripts and tests

Collections, folders and requests can have pre-request scripts, post-response scripts and tests in JavaScript.
The API is compatible with Bruno's (`bru` works as an alias of `fri`). The **Examples** menu in the script editors
inserts common snippets. Full reference: [scripting.md](scripting.md).

## Collection runner

**Run collection…** or **Run folder…** in the context menu (or on the collection/folder tab) opens a Runner tab.
It sends the saved requests in tree order, one after another, with the active environments and one shared session,
so a login request can set a token that later requests use. Results arrive as each request finishes; click one to
see its response. Scripts can skip requests, jump to another one (`fri.setNextRequest`) or stop the run.

## Import and export

- **OpenAPI 3.0/3.1** (YAML or JSON file): **Import → OpenAPI…** in the collection menu. Folders come from the URL paths or
  from the tags; you see a summary before anything is written.
- **Bruno** collections, both the `.bru` and the YAML format: **Import → Bruno collection…**. Assertions become tests,
  secrets become empty secret variables you fill in afterwards. The Bruno folder is only read.
- **curl**: paste a curl command into the URL bar, or use **New request from curl…**. **Copy as curl** in a
  request's context menu exports one, with variables resolved or kept, for bash or PowerShell. Secrets are `***`
  unless you explicitly include them.
- **Frida archives**: **Export…** on a workspace, collection, folder or request writes a `.zip` of the YAML files.
  **Import Frida archive…** reads one. Archives never contain secret values.

You can also drag the file (or the Bruno folder) from Finder or Explorer onto the window: the matching import opens
with it. **Import → OpenAPI…** also takes a URL to download the spec from (through the proxy from the settings).

## Git

The **Git** tab of the sidebar shows the branch, ahead/behind counts and changed files of the collection's
repository. You can stage and unstage files, commit, push, pull (fast-forward only) and switch branches. The
**⋯** menu has **Remotes…** (add, edit, remove; a repository without a remote shows **Add remote…**) and **Open in
Terminal**, which opens your terminal in the collection folder (also in the collection menu). The first push of a
branch goes to `origin`, or to the only remote.

**Clone from git…** (collection menu → **Add collection**, and the start screen) clones a repository into a new
folder next to your workspace and adds its collections to the open workspace. From the start screen, a repository
that holds a whole workspace is opened; one with only collections gets a new workspace you create for them (inside
the repository, to commit it for the team, or anywhere else).
Clicking a file opens the changes tab with a side-by-side or unified diff; its arrows step through all changed
files. Frida uses your installed `git`, so your SSH keys and credential helpers just work. It never runs destructive commands (reset, force push, clean);
merge conflicts are resolved in your usual git tool.

When files change on disk (a `git pull`, another editor), the tree reloads. If a tab with unsaved edits changed
on disk, Frida asks whether to keep your version or reload.

Unsaved edits of open requests, folders and collection settings survive closing Frida: they come back, still
unsaved, the next time you open the collection. They are kept on your computer only (in the app data folder, not
in the repository); if the file changed in the meantime, Frida asks the same question. Unsaved edits in the
environment editor are not kept, because they can contain secret values.

## Proxy

**Settings → Network** decides how Frida reaches servers:

- **System settings** (default): the operating system's proxy and the `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`
  variables. Automatic configuration scripts (PAC files) aren't read; enter such a proxy under Manual.
- **No proxy**: always directly.
- **Manual**: a proxy URL (`http://`, `https://` or `socks5://`), an optional username and password (the password
  is stored in the keychain), and hosts that skip the proxy: names (`localhost`), `*.internal` for a domain and
  its subdomains, IP addresses and ranges like `10.0.0.0/8`.

The proxy applies to requests, OAuth2 token requests, `fri.sendRequest` in scripts and AWS calls.
For APIs on your own machine or network, open the collection's settings and tick **Don't use the proxy** (this
applies on your computer only). When a request went through a manual proxy, the console and history say so. If
the proxy can't be reached or rejects the login (407), the error says which and where to fix it.

## History

Every send is stored locally, per collection, in the **History** tab of the sidebar (500 entries by default,
Settings → History). Secret values and auth credentials are masked before anything is written. Open an entry to see
it, or restore it as a new request.

## Keyboard shortcuts

`Mod` is Cmd on macOS and Ctrl elsewhere. **Mod+/** shows this list in the app.

| Keys | Action |
|---|---|
| Mod+Enter | Send the request |
| Mod+S | Save the tab (or the environment being edited) |
| Mod+W | Close the tab |
| Mod+Shift+T | Reopen the last closed tab (with its unsaved edits) |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab (Ctrl also on macOS) |
| Mod+1…8, Mod+9 | Go to that tab, Mod+9 to the last one |
| Mod+T | New request in the collection |
| Mod+K | Quick open: search requests |
| Mod+E | Switch environment |
| Mod+J | Show or hide the console |
| Mod+F | Search in the editor that has focus |
| Mod+, | Settings |
| Mod+/ | Show the shortcuts |

On macOS, Ctrl+E and Ctrl+K keep their usual text-editing meaning.

## Settings

The gear in the sidebar footer (or **Mod+,**) opens per-machine settings: theme, accent color, UI and editor size,
the git program and terminal app, AWS config files and cache time, the history size and updates. Changes apply immediately.

## Updates

Frida looks for a new version when it starts, at most once a day (switch it off in **Settings → Updates**, where
**Check for updates** also checks right away). When there is one, a notice shows up; **Details…** shows the release
notes and **Install and restart**. If tabs have unsaved changes, Frida offers to save them first. The download can be
cancelled; nothing is installed while a request or a collection run is in progress. Every update is verified with
Frida's signing key before it is installed. Builds you compiled yourself don't update themselves.
