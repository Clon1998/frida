# Troubleshooting

Common problems and how to fix them. If yours isn't here, see [reporting a bug](#reporting-a-bug) at the end.

## Where to look first

- **The console** (**Cmd/Ctrl+J**) shows every request Frida sent, as it went over the wire: the resolved URL and
  headers, the response, OAuth2 token requests (failed ones with the provider's answer) and script output. Secret
  values appear as `***`.
- **The variables inspector** (the drawer on the right of a request) shows every `{{variable}}` the request uses,
  its value and where the value comes from.
- **The logs** are in the `logs/` folder of the app data folder: `~/Library/Application
  Support/io.github.clon1998.frida/` on macOS, `%APPDATA%\io.github.clon1998.frida\` on Windows,
  `~/.local/share/io.github.clon1998.frida/` on Linux. They never contain secret values.

## Variables

**`{{name}}` is underlined in red, or sent as `{{name}}`.** The variable isn't defined in any active layer:

- No environment is active, or the wrong one: check the environment button in the top right (**Cmd/Ctrl+E**). The
  collection and the global environment are chosen separately.
- The name differs (variables are case-sensitive), or the row is disabled (unchecked).
- It is a secret without a value on this machine: the environment editor shows it as *unset*. Enter the value
  once.

**The value is not the one in the file.** Something higher up wins: a request or folder variable, a value set by
a script (**Collection settings → Vars → Clear runtime variables** resets those), or your value *only on this
machine* (the row is marked **local**). The inspector shows which layer the value comes from.

## Secrets and the keychain

**macOS asks for your keychain password.** Choose **Always Allow**. Builds you compile yourself can't use the
data protection keychain and keep their secrets in one item of the login keychain, which macOS asks about once
per start; the signed releases don't prompt.

**Linux asks for a master password.** Without a Secret Service (GNOME Keyring, KWallet), Frida keeps secrets in
an encrypted file, `secrets.enc` in the app data folder, unlocked with a password you chose. There is no way to
recover a forgotten password: delete `secrets.enc` and enter the secret values again. Installing and unlocking a
Secret Service makes Frida use it instead.

**A teammate's secret is empty.** Secret values never travel through git: everyone enters their own once, or
reads them from AWS ([Secrets from AWS](https://clon1998.github.io/frida/how-to/aws/)).

## Certificates and TLS

**"certificate not trusted", "unknown issuer" or "self-signed certificate".** Usually an internal CA, or a
company proxy that inspects HTTPS. Add your company's CA certificate (a PEM file) under **Settings** of the
collection, a folder or a request; it is used in addition to the system's certificates. For a local service with a
self-signed certificate, you can turn verification off there instead. `frida-run` has `--insecure` for the
same case.

**Client certificates (mutual TLS)** aren't supported yet.

## Proxy

- **Requests time out or "connection refused" at work.** Your network may need a proxy: **Settings → Network**.
  *System settings* uses the operating system's proxy and `HTTP(S)_PROXY`; automatic configuration scripts (PAC
  files) aren't read, so enter such a proxy under **Manual**.
- **407 Proxy Authentication Required.** Enter the proxy username and password under **Manual**.
- **APIs on your machine or local network go through the proxy.** Open the collection's settings and tick **Don't
  use the proxy** (on your computer only), or add the hosts to the bypass list.

## OAuth2

- **`invalid_client`.** Check the client id and secret, then switch **Client authentication** between **Basic auth
  header** and **In the request body**.
- **`redirect_uri_mismatch` or "invalid redirect".** The provider wants the exact redirect URI it has registered.
  Set a fixed port, such as `http://127.0.0.1:53682/callback`, in **Redirect URI** and register that.
- **`invalid_scope`.** Scopes are separated by spaces; check them against the provider's app settings.
- **The browser login worked, but Frida still waits.** A firewall or VPN may block `127.0.0.1`. Cancel, check, and
  try again.
- **A stale or wrong token.** **Show tokens → Clear**, or **Clear all tokens**, then send again.

More in [Authentication and OAuth2](https://clon1998.github.io/frida/how-to/auth/).

## AWS

- **"The AWS SSO session … has expired or is missing".** Click **Log in**: Frida runs `aws sso login --profile …`,
  the browser opens, and once you confirm there it sends again. This needs the AWS CLI v2; without it, run the
  command shown in a terminal. Fetched values are cached in memory (15 minutes by default, Settings → AWS), so a
  send doesn't ask AWS every time.
- **Access denied.** The message names the missing IAM permission (`secretsmanager:GetSecretValue`,
  `cognito-idp:DescribeUserPoolClient` or `apigateway:GET`). A secret encrypted with a customer KMS key also needs
  `kms:Decrypt`.
- **Not found.** Check the region: paste the ARN (it carries the region) or set **Region** in the source's dialog.
- **Not sure what is wrong?** Open the secret's dialog (**Edit…**) and click **Test**: it reads the value once and
  shows AWS's answer, with the profile and region it used.
- **No profiles to choose from.** Frida reads `~/.aws/config` and `~/.aws/credentials`; set other locations in
  **Settings → AWS**.
- **An old value after rotating a secret.** Values are cached for 15 minutes: **Refresh secrets** in the
  environment editor fetches them again.

## Git

- **"git was not found".** Install git, or set its path in **Settings → Git**.
- **Clone, fetch or push fails with an authentication error.** Frida can't show a password prompt. Use an SSH URL
  with your SSH agent, or set up a credential helper for HTTPS (`gh auth setup-git` for GitHub, Git Credential
  Manager on Windows). Try the same command in a terminal: **⋯ → Open in Terminal** in the Git panel.
- **Pull is refused.** Your branch and the remote have diverged; Frida only pulls fast-forward. Merge or rebase in a
  terminal or your git tool.
- **Switching branches is blocked.** Commit your changes first.
- **"The file changed on disk"** after a pull: choose whether to keep your edits or load the file from disk.

More in [Working with git](https://clon1998.github.io/frida/how-to/git/).

## Installing and updating

- **macOS: "Frida can't be opened"** only happens with unsigned builds, such as the ones from the CI **Build** job:
  **System Settings → Privacy & Security → Open Anyway**. Releases are signed and notarized.
- **Windows: "Windows protected your PC".** The Windows installer isn't code-signed yet: **More info → Run anyway**.
- **Linux: the AppImage doesn't start.** Make it executable: `chmod +x Frida_*.AppImage`.
- **No update offered.** Frida checks at most once a day, and only with **Settings → Updates → Automatic check**
  on. **Check for updates** in the same place asks right away; the
  [releases page](https://github.com/Clon1998/frida/releases) always has the latest installers.

## Reporting a bug

Open an issue on [GitHub](https://github.com/Clon1998/frida/issues) with:

- your Frida version (**Settings → Updates**) and operating system,
- the steps to reproduce it, and what you expected instead,
- the relevant part of the log (see [Where to look first](#where-to-look-first)). Logs contain no secret values, but
  have a look before attaching them: they can contain URLs and names of your APIs.

Security issues: please report them privately, see [SECURITY.md](../SECURITY.md).
