// The callback of `page.evaluate` below runs in the browser.
/// <reference lib="dom" />
/**
 * Screenshots for the website (`site/`), taken from the real UI against the fake backend.
 * Skipped in the normal e2e run; regenerate them after visible UI changes with
 * `pnpm screenshots` (writes `site/src/assets/screenshots/<name>-<light|dark>.png` and the
 * social preview card `site/public/og.png`).
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, openRequest, openWorkspace, setUrl, test, useEnvironment } from "./fixtures";

const OUT = "../../site/src/assets/screenshots";

test.skip(!process.env.SCREENSHOTS, "only with SCREENSHOTS=1 (pnpm screenshots)");
// One browser is enough: the pictures should look the same every time.
test.skip(({ browserName }) => browserName !== "chromium", "Chromium only");
test.use({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });

/** The fake backend's placeholder names, and what the website shows instead. */
const SHOWCASE_NAMES: [string, string][] = [
  ["/fake/workspace", "~/code/shop"],
  ["Fake workspace", "shop"],
];

/**
 * Switches to the color scheme and gets the page ready for a picture: transitions settled, no
 * hover, and the placeholder names replaced in the DOM (so the fake, and the tests that use
 * its names, stay as they are).
 */
async function prepare(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
  await page.evaluate((names) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const [from, to] of names)
        node.textContent = (node.textContent ?? "").replaceAll(from, to);
    }
  }, SHOWCASE_NAMES);
}

/** Takes the shot twice, in light and dark mode (the app follows the OS by default). */
async function shoot(page: Page, name: string) {
  for (const scheme of ["light", "dark"] as const) {
    await prepare(page, scheme);
    await page.screenshot({ path: `${OUT}/${name}-${scheme}.png` });
  }
}

/** Opens "Create order" with a JSON body, ready to send. */
async function createOrder(page: Page) {
  await openWorkspace(page);
  await useEnvironment(page, "local");
  await openRequest(page, "Create order");
  await setUrl(page, "{{baseUrl}}/orders?notify=true");
  const panel = page.getByRole("tabpanel");
  await page.getByRole("tab", { name: "Body" }).click();
  await panel.getByRole("combobox").click();
  await page.getByRole("option", { name: "JSON" }).click();
  await panel.locator(".cm-content").click();
  await page.keyboard.insertText(
    '{\n  "customerId": "cus_4711",\n  "items": [\n    { "sku": "WESTIE-01", "qty": 2 }\n  ]\n}',
  );
}

test("request and response", async ({ app }) => {
  await createOrder(app);
  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByText("200 OK")).toBeVisible();
  await shoot(app, "request");
});

test("environments", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  const add = app.getByPlaceholder("Add variable");
  for (const [name, value] of [
    ["apiVersion", "v2"],
    ["customerId", "cus_4711"],
  ]) {
    await add.click();
    await app.keyboard.type(name);
    await app.keyboard.press("Tab");
    await app.keyboard.type(value);
  }
  await app.getByRole("main").getByRole("button", { name: "Save", exact: true }).click();
  // Wait for the "Saved" toast to come and go.
  await expect(app.getByText('Saved "local"')).toBeVisible();
  await expect(app.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shoot(app, "environments");
});

test("collection runner", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await app.locator("aside").getByText("Orders", { exact: true }).click({ button: "right" });
  await app.getByRole("menuitem", { name: "Run folder…" }).click();
  await app.getByRole("button", { name: "Run 2 requests" }).click();
  await expect(app.getByText("2 passed")).toBeVisible();
  await shoot(app, "runner");
});

test("git diff", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await setUrl(app, "{{baseUrl}}/healthz?verbose=true");
  await app.keyboard.press("ControlOrMeta+s");
  await app.getByRole("tab", { name: "Git" }).click();
  await app.getByText("health.yaml").click();
  await app.getByRole("button", { name: "Side by side" }).click();
  await expect(app.locator(".cm-mergeView")).toBeVisible();
  await shoot(app, "git");
});

test("environment values only on this machine", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  const main = app.getByRole("main");
  const add = app.getByPlaceholder("Add variable");
  for (const [name, value] of [
    ["apiVersion", "v2"],
    ["username", ""],
  ]) {
    await add.click();
    await app.keyboard.type(name);
    await app.keyboard.press("Tab");
    await app.keyboard.type(value);
  }
  // baseUrl and username: the file keeps the shared value, this machine uses its own.
  await main.getByPlaceholder("value").first().fill("http://localhost:9090");
  await main.getByRole("button", { name: "Only on this machine" }).first().click();
  await main.getByRole("button", { name: "Only on this machine" }).nth(2).click();
  await main.getByLabel("username on this machine").fill("patrick");
  await main.getByRole("button", { name: "Save", exact: true }).click();
  await expect(app.getByText('Saved "local"')).toBeVisible();
  await expect(app.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shoot(app, "env-local");
});

test("remotes", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await app.getByRole("tab", { name: "Git" }).click();
  await app.getByRole("button", { name: "More git actions" }).click();
  await app.getByRole("menuitem", { name: "Remotes…" }).click();
  const dialog = app.getByRole("dialog");
  await dialog.getByLabel("Remote name").fill("upstream");
  await dialog.getByLabel("Remote URL").fill("git@github.com:acme/shop-api.git");
  await dialog.getByRole("button", { name: "Add remote" }).click();
  await expect(dialog.getByText("git@github.com:acme/shop-api.git")).toBeVisible();
  await expect(app.getByText("Remote added")).toBeVisible();
  await expect(app.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shoot(app, "remotes");
});

test("clone from git", async ({ app }) => {
  await openWorkspace(app);
  await app.locator("aside").getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Add collection" }).click();
  await app.getByRole("menuitem", { name: "Clone from git…" }).click();
  const dialog = app.getByRole("dialog");
  await dialog.getByLabel("Repository URL").fill("git@github.com:acme/payments-api.git");
  await dialog.getByLabel("Clone into").fill("~/code");
  await expect(dialog.getByText("~/code/payments-api")).toBeVisible();
  // No selected text in the picture.
  await dialog.getByLabel("Clone into").press("End");
  await shoot(app, "clone");
});

test("all collections with one tab bar", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  const aside = app.locator("aside");
  await aside.getByRole("button", { name: "Show all collections" }).click();
  const billing = aside.getByRole("region", { name: "Billing" });
  await billing.getByRole("button", { name: "Billing" }).click();
  await billing.getByText("List invoices").dblclick();
  await aside
    .getByRole("region", { name: "Echo API" })
    .getByText("Health", { exact: true })
    .dblclick();
  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByText("200 OK")).toBeVisible();
  await shoot(app, "all-collections");
});

test("OAuth2 with the Cognito preset and a fetched token", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  // The client id and secret the auth refers to, so they don't show as unresolved.
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  await app.getByPlaceholder("Add variable").click();
  await app.keyboard.type("clientId");
  await app.keyboard.press("Tab");
  await app.keyboard.type("4tq1example");
  await app.getByRole("tab", { name: /^Secrets/ }).click();
  await app.getByPlaceholder("Add secret").click();
  await app.keyboard.type("clientSecret");
  await app
    .locator("tr", { has: app.locator('input[value="clientSecret"]') })
    .getByPlaceholder("unset")
    .fill("example-secret");
  await app.getByRole("main").getByRole("button", { name: "Save", exact: true }).click();
  await expect(app.getByText('Saved "local"')).toBeVisible();
  await app.getByRole("button", { name: "Collection settings" }).click();
  await app.getByRole("tab", { name: "Auth" }).click();
  const panel = app.getByRole("tabpanel");
  await panel.getByRole("combobox").first().click();
  await app.getByRole("option", { name: "OAuth 2.0" }).click();
  await panel.getByRole("group", { name: "Preset" }).getByRole("combobox").click();
  await app.getByRole("option", { name: "AWS Cognito" }).click();
  await panel
    .getByRole("group", { name: "User pool domain" })
    .getByRole("textbox")
    .fill("shop-auth");
  await panel.getByRole("group", { name: "Region" }).getByRole("textbox").fill("eu-central-1");
  for (const [field, value] of [
    ["Client ID", "{{clientId}}"],
    ["Client secret", "{{clientSecret}}"],
    ["Scope", "orders/read orders/write"],
  ]) {
    await panel.getByRole("group", { name: field }).locator(".cm-content").click();
    await app.keyboard.type(value);
  }
  await panel.getByRole("button", { name: "Get new token" }).click();
  await expect(panel.getByTestId("oauth-token")).toHaveCount(1);
  await expect(app.getByText("New token received")).toBeVisible();
  await expect(app.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await panel.getByTestId("oauth-token").scrollIntoViewIfNeeded();
  await shoot(app, "auth");
});

test("secrets from AWS", async ({ app }) => {
  // Wider and taller than the other shots: the summaries and the whole dialog fit.
  await app.setViewportSize({ width: 1600, height: 1000 });
  await openWorkspace(app);
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  await app.getByRole("tab", { name: /^Secrets/ }).click();
  const dialog = app.getByRole("dialog");
  /** Adds a secret of `kind` and fills the source dialog; `before` runs before Done. */
  const secret = async (
    name: string,
    kind: string,
    fields: [string, string][],
    before?: () => Promise<void>,
  ) => {
    await app.getByPlaceholder("Add secret").click();
    await app.keyboard.type(name);
    const row = app.locator("tr", { has: app.locator(`input[value="${name}"]`) });
    await row.getByLabel("Secret source").click();
    await app.getByRole("option", { name: kind }).click();
    for (const [label, value] of fields) await dialog.getByLabel(label).fill(value);
    await before?.();
    await dialog.getByRole("button", { name: "Done" }).click();
  };
  await secret("apiKey", "AWS · API Gateway key", [
    ["API key id or ARN", "arn:aws:apigateway:eu-central-1::/apikeys/a1b2c3d4e5"],
  ]);
  await secret("clientSecret", "AWS · Cognito client secret", [
    ["User pool id or ARN", "eu-central-1_AbC123"],
    ["App client id", "4tq1example"],
    ["Account alias (optional, shared)", "shared-services"],
  ]);
  // The last one stays open for the dialog's picture: a JSON field, tested, with its own profile.
  await app.getByPlaceholder("Add secret").click();
  await app.keyboard.type("dbPassword");
  const row = app.locator("tr", { has: app.locator('input[value="dbPassword"]') });
  await row.getByLabel("Secret source").click();
  await app.getByRole("option", { name: "AWS · Secrets Manager" }).click();
  await dialog
    .getByLabel("Secret name or ARN")
    .fill("arn:aws:secretsmanager:eu-central-1:111122223333:secret:shop/dev/json");
  await dialog.getByRole("radio", { name: "One field of a JSON secret" }).check();
  await dialog.getByLabel("Profile on this machine").click();
  await app.getByRole("option", { name: "shared-sso · SSO" }).click();
  await dialog.getByRole("button", { name: "Test" }).click();
  await dialog.getByRole("button", { name: "password" }).click();
  await dialog.getByRole("button", { name: "Test" }).click();
  await expect(dialog.getByText(/Read with the profile/)).toBeVisible();
  await shoot(app, "aws-dialog");

  await dialog.getByRole("button", { name: "Done" }).click();
  await app.getByRole("main").getByRole("button", { name: "Save", exact: true }).click();
  await expect(app.getByText('Saved "local"')).toBeVisible();
  await expect(app.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shoot(app, "aws-secrets");
});

/**
 * The picture link previews show (Slack, LinkedIn, X…): 1200×630, the logo and claim next to a
 * crop of the app in dark mode.
 */
test("social preview card", async ({ app }) => {
  await createOrder(app);
  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByText("200 OK")).toBeVisible();
  await prepare(app, "dark");
  const shot = (await app.screenshot()).toString("base64");
  const logo = readFileSync("../../assets/app-icon.svg").toString("base64");

  await app.setViewportSize({ width: 1200, height: 630 });
  await app.setContent(`
    <style>
      body { margin: 0; width: 1200px; height: 630px; overflow: hidden; color: #fff;
        font-family: -apple-system, "Segoe UI", Inter, sans-serif;
        background: radial-gradient(ellipse at 20% 0%, #312e81, #0f0e1f 70%); }
      .text { position: absolute; left: 72px; top: 96px; width: 470px; }
      .brand { display: flex; align-items: center; gap: 18px; font-size: 44px; font-weight: 700; }
      .brand img { width: 84px; height: 84px; margin: -10px; }
      h1 { margin: 40px 0 0; font-size: 50px; line-height: 1.1; letter-spacing: -0.02em; }
      h1 span { color: #c7d2fe; }
      p { margin: 28px 0 0; font-size: 24px; line-height: 1.4; color: #c7c9d9; }
      .shot { position: absolute; left: 600px; top: 120px; width: 900px; border-radius: 14px;
        border: 1px solid #3f3d6b; box-shadow: 0 30px 80px rgb(0 0 0 / 0.5); }
    </style>
    <div class="text">
      <div class="brand"><img src="data:image/svg+xml;base64,${logo}">Frida</div>
      <h1>Your API requests, <span>as files in your repo.</span></h1>
      <p>Local-first HTTP client for macOS, Windows and Linux. Free and open source.</p>
    </div>
    <img class="shot" src="data:image/png;base64,${shot}">`);
  await app.screenshot({ path: "../../site/public/og.png" });
});
