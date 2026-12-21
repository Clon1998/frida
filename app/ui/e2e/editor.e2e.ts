/**
 * The request editor: params, headers, body, variables and auth, and that edits survive saving
 * and reopening. Plus secrets in the environment editor.
 */
import {
  backend,
  expect,
  openRequest,
  openWorkspace,
  save,
  setUrl,
  test,
  urlBar,
  useEnvironment,
} from "./fixtures";

test("params, headers and body survive saving and reopening", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Get order");
  const panel = app.getByRole("tabpanel");

  // URL → params: the query and the `:orderId` path param show up in the tables.
  await setUrl(app, "{{baseUrl}}/orders/:orderId?expand=items");
  await expect(panel.locator('input[value="expand"]')).toBeVisible();
  const pathRow = panel.locator("tr", { has: app.locator('input[value="orderId"]') });
  await pathRow.locator(".cm-content").click();
  await app.keyboard.type("42");

  // Params → URL: a new query row is added to the URL.
  await panel.getByPlaceholder(/^Add /).first().click();
  await app.keyboard.type("limit");
  await expect(urlBar(app)).toHaveText("{{baseUrl}}/orders/:orderId?expand=items&limit");

  await app.getByRole("tab", { name: "Headers" }).click();
  await panel.getByPlaceholder(/^Add /).click();
  await app.keyboard.type("X-Trace");
  await panel
    .locator("tr", { has: app.locator('input[value="X-Trace"]') })
    .locator(".cm-content")
    .click();
  await app.keyboard.type("abc");

  await app.getByRole("tab", { name: "Body" }).click();
  await panel.getByRole("combobox").click();
  await app.getByRole("option", { name: "JSON" }).click();
  await panel.locator(".cm-content").click();
  await app.keyboard.type('{"amount":1');

  await save(app);
  const saved = (await backend(app)).requests["orders/get-order.yaml"];
  expect(saved.url).toBe("{{baseUrl}}/orders/:orderId?expand=items&limit");
  expect(saved.params.path).toEqual([{ name: "orderId", value: "42" }]);
  expect(saved.headers[0]).toMatchObject({ name: "X-Trace", value: "abc", enabled: true });
  expect(saved.body.mode).toBe("json");
  expect(JSON.parse(saved.body.json)).toEqual({ amount: 1 });

  // Reopened from the backend, the editor shows the same.
  await app.locator("[data-tab-path='orders/get-order.yaml']").getByLabel("Close tab").click();
  await openRequest(app, "Get order");
  await expect(urlBar(app)).toHaveText("{{baseUrl}}/orders/:orderId?expand=items&limit");
  await app.getByRole("tab", { name: "Headers" }).click();
  await expect(panel.locator('input[value="X-Trace"]')).toBeVisible();
});

test("variables are highlighted, explained on hover and completed with Tab", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await openRequest(app, "Health");

  // Known variables are green, unknown ones red.
  await expect(urlBar(app).locator(".cm-var-resolved")).toHaveText("{{baseUrl}}");
  await setUrl(app, "{{baseUrl}}/{{nope}}");
  await expect(urlBar(app).locator(".cm-var-unresolved")).toHaveText("{{nope}}");

  // Hovering shows the value.
  await urlBar(app).locator(".cm-var-resolved").hover();
  await expect(app.locator(".cm-var-tooltip").getByRole("textbox", { name: "Value" })).toHaveValue(
    "http://localhost:8080",
  );

  // Feedback #8: Tab accepts the highlighted suggestion.
  await setUrl(app, "{{bas");
  await expect(app.locator(".cm-tooltip-autocomplete")).toContainText("baseUrl");
  // CodeMirror ignores accepting within 75 ms of the list appearing (`interactionDelay`), so a
  // fast keypress can't pick a suggestion by accident; a test is faster than that.
  await app.waitForTimeout(150);
  await app.keyboard.press("Tab");
  await expect(urlBar(app)).toHaveText("{{baseUrl}}");
});

test("OAuth2 plus an API key is saved as the request's auth", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await app.getByRole("tab", { name: "Auth" }).click();
  const panel = app.getByRole("tabpanel");

  await panel.getByRole("combobox").first().click();
  await app.getByRole("option", { name: "OAuth 2.0" }).click();
  await panel.getByRole("group", { name: "Token URL" }).locator(".cm-content").click();
  await app.keyboard.type("https://auth.example.com/token");
  await panel.getByRole("button", { name: "Add API key" }).click();
  const apiKey = panel.locator("section", { hasText: "Additional API key" });
  await apiKey.getByRole("group", { name: "Name" }).locator(".cm-content, input").first().click();
  await app.keyboard.press("ControlOrMeta+a");
  await app.keyboard.type("X-Api-Key");

  await save(app);
  const auth = (await backend(app)).requests["health.yaml"].auth;
  expect(auth.mode).toBe("custom");
  expect(auth.schemes.map((s: { type: string }) => s.type)).toEqual(["oauth2", "apikey"]);
  expect(auth.schemes[0].tokenUrl).toBe("https://auth.example.com/token");
  expect(auth.schemes[1].name).toBe("X-Api-Key");
});

test("a secret's value goes to the keychain, never into the environment file", async ({ app }) => {
  await openWorkspace(app);
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  await app.getByRole("tab", { name: /^Secrets/ }).click();

  await app.getByPlaceholder("Add secret").click();
  await app.keyboard.type("apiToken");
  const value = app
    .locator("tr", { has: app.locator('input[value="apiToken"]') })
    .locator('input[type="password"]');
  await value.click();
  await app.keyboard.type("s3cr3t");
  const saveButton = app.getByRole("main").getByRole("button", { name: "Save", exact: true });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();

  const state = await backend(app);
  const variable = state.environments[0].variables.find(
    (v: { name: string }) => v.name === "apiToken",
  );
  expect(variable).toMatchObject({ secret: true, value: null });
  expect(state.secrets["local/apiToken"]).toBe("s3cr3t");

  // Stored: masked, and it can be revealed.
  await app.getByRole("button", { name: "Reveal value" }).click();
  await expect(
    app
      .locator("tr", { has: app.locator('input[value="apiToken"]') })
      .locator('input[type="text"]'),
  ).toHaveValue("s3cr3t");
});

test("examples are added to scripts and tests", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");

  await app.getByRole("tab", { name: "Script" }).click();
  await app.getByRole("button", { name: "Pre-request examples" }).click();
  await app.getByRole("menuitem", { name: /Set a header/ }).click();
  await expect(app.getByRole("tabpanel").locator(".cm-content").first()).toHaveText(
    'req.setHeader("X-Request-Id", crypto.randomUUID());',
  );

  await app.getByRole("tab", { name: "Tests" }).click();
  await app.getByRole("button", { name: "Test examples" }).click();
  await app.getByRole("menuitem", { name: /Status is 200/ }).click();
  await save(app);
  expect((await backend(app)).requests["health.yaml"]).toMatchObject({
    scripts: { pre: 'req.setHeader("X-Request-Id", crypto.randomUUID());\n' },
    tests: 'test("status is 200", () => {\n  expect(res.status).to.equal(200);\n});\n',
  });
});

test("an open find bar stays under dialogs", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await app.getByRole("tab", { name: "Script" }).click();
  // Open the find bar of the pre-request editor, then a dialog on top of the page.
  await app.getByRole("tabpanel").getByRole("button", { name: "Find" }).first().click();
  const findBar = app.locator("main .cm-frida-search").first();
  await expect(findBar).toBeVisible();
  await app.getByRole("button", { name: "Copy as curl" }).click();
  await expect(app.getByRole("dialog")).toBeVisible();

  // WebKit (the app's engine) painted the find bar (CodeMirror panels have z-index 300) over
  // the dialog, although hit-testing said otherwise, so check the cause: every editor must be
  // its own stacking context.
  const isolated = await app.evaluate(`[...document.querySelectorAll(".cm-editor")].every(
    (e) => getComputedStyle(e.parentElement).isolation === "isolate")`);
  expect(isolated).toBe(true);
});

test("param descriptions are saved and survive editing the URL", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Get order");
  await setUrl(app, "{{baseUrl}}/orders/:orderId?expand=items");
  const panel = app.getByRole("tabpanel");

  await panel.getByRole("button", { name: "Descriptions" }).click();
  await panel.getByLabel("Description").first().fill("Related data to include");
  // Path params always have the column.
  await panel.getByLabel("Description").last().fill("The order's id");

  // Editing the URL in place: the description stays with its param.
  await urlBar(app).click();
  await app.keyboard.press("End");
  for (let i = 0; i < "items".length; i++) await app.keyboard.press("Backspace");
  await app.keyboard.type("lines");
  await expect(panel.getByLabel("Description").first()).toHaveValue("Related data to include");

  await save(app);
  const saved = (await backend(app)).requests["orders/get-order.yaml"];
  expect(saved.params.query[0]).toMatchObject({
    name: "expand",
    value: "lines",
    description: "Related data to include",
  });
  expect(saved.params.path[0]).toMatchObject({ name: "orderId", description: "The order's id" });

  // Retyping the whole URL (the params vanish while typing) brings saved descriptions back.
  await setUrl(app, "{{baseUrl}}/orders/:orderId?expand=all");
  await expect(panel.getByLabel("Description").first()).toHaveValue("Related data to include");
  await expect(panel.getByLabel("Description").last()).toHaveValue("The order's id");
});

test("a secret from a Cognito app client with an account alias, mapped in the settings (M17)", async ({
  app,
}) => {
  await openWorkspace(app);
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  await app.getByRole("tab", { name: /^Secrets/ }).click();

  await app.getByPlaceholder("Add secret").click();
  await app.keyboard.type("clientSecret");
  const row = app.locator("tr", { has: app.locator('input[value="clientSecret"]') });
  await row.getByLabel("Secret source").click();
  // Choosing an AWS source opens its dialog (PLAN.md M26).
  await app.getByRole("option", { name: "AWS · Cognito client secret" }).click();
  const source = app.getByRole("dialog");
  await source.getByLabel("User pool id or ARN").fill("eu-central-1_AbC123");
  await source.getByLabel("App client id").fill("4tq1example");
  await source.getByLabel("Account alias (optional, shared)").fill("shared-services");
  await source.getByRole("button", { name: "Done" }).click();
  await expect(row).toContainText("4tq1example in eu-central-1_AbC123");
  await expect(row).toContainText("shared-services");
  const saveButton = app.getByRole("main").getByRole("button", { name: "Save", exact: true });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();

  const variable = (await backend(app)).environments[0].variables.find(
    (v: { name: string }) => v.name === "clientSecret",
  );
  expect(variable).toMatchObject({
    secret: true,
    value: null,
    source: {
      type: "cognito-client-secret",
      userPoolId: "eu-central-1_AbC123",
      clientId: "4tq1example",
      region: null,
      account: "shared-services",
    },
  });

  // Switching the kind in the dialog keeps the region and the account alias.
  await row.getByRole("button", { name: "Edit the AWS source of clientSecret" }).click();
  await source.getByRole("radio", { name: "API Gateway key" }).click();
  await expect(source.getByLabel("Account alias (optional, shared)")).toHaveValue(
    "shared-services",
  );
  await expect(source.getByLabel("API key id or ARN")).toHaveValue("");
  await source.getByRole("button", { name: "Cancel" }).click();

  // The alias gets its profile in Settings → AWS (per machine).
  await app.keyboard.press("ControlOrMeta+,");
  const dialog = app.getByRole("dialog");
  await dialog.getByRole("button", { name: "AWS" }).click();
  await dialog.getByPlaceholder("new alias").fill("shared-services");
  await dialog.getByLabel("Profile for the new alias").click();
  await app.getByRole("option", { name: "shared-sso (SSO)" }).click();
  await expect(dialog.getByText("shared-services", { exact: true })).toBeVisible();
  expect((await backend(app)).settings.awsAccounts).toEqual({ "shared-services": "shared-sso" });
});

test("AWS source dialog: an ARN, one field of a JSON secret, and a profile for one value (M26)", async ({
  app,
}) => {
  await openWorkspace(app);
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  await app.getByRole("tab", { name: /^Secrets/ }).click();
  await app.getByPlaceholder("Add secret").click();
  await app.keyboard.type("dbPassword");
  const row = app.locator("tr", { has: app.locator('input[value="dbPassword"]') });
  await row.getByLabel("Secret source").click();
  await app.getByRole("option", { name: "AWS · Secrets Manager" }).click();

  const dialog = app.getByRole("dialog");
  const arn = "arn:aws:secretsmanager:eu-west-1:111122223333:secret:shop/dev/json";
  await dialog.getByLabel("Secret name or ARN").fill(arn);
  await dialog.getByRole("radio", { name: "One field of a JSON secret" }).check();
  // Done needs the field name; Test lists the fields to pick from.
  await expect(dialog.getByRole("button", { name: "Done" })).toBeDisabled();
  await dialog.getByLabel("Profile on this machine").click();
  await app.getByRole("option", { name: "shared-sso · SSO" }).click();
  await dialog.getByRole("button", { name: "Test" }).click();
  await expect(dialog.getByText(/Read with the profile/)).toContainText("shared-sso");
  await expect(dialog.getByText(/Read with the profile/)).toContainText("eu-west-1");
  await dialog.getByRole("button", { name: "password" }).click();
  await expect(dialog.getByRole("textbox", { name: "Field", exact: true })).toHaveValue("password");
  await dialog.getByRole("button", { name: "Done" }).click();

  // The row shows what is read and this machine's profile for it.
  await expect(row).toContainText("shop/dev/json › password");
  await expect(row).toContainText("shared-sso");
  await app.getByRole("main").getByRole("button", { name: "Save", exact: true }).click();
  const state = await backend(app);
  expect(
    state.environments[0].variables.find((v: { name: string }) => v.name === "dbPassword").source,
  ).toMatchObject({ type: "aws-secrets-manager", secretId: arn, jsonKey: "password" });
  // The profile is local state, not in the file.
  expect(state.awsSecretProfiles).toEqual({ "echo:local": { dbPassword: "shared-sso" } });

  // A failed test shows AWS's answer in the dialog.
  await row.getByRole("button", { name: "Edit the AWS source of dbPassword" }).click();
  await dialog.getByLabel("Secret name or ARN").fill("denied/secret");
  await dialog.getByRole("button", { name: "Test" }).click();
  await expect(dialog.getByText(/not allowed to read/)).toBeVisible();
});

test("an AWS source only on this machine: the file keeps its own (M26)", async ({ app }) => {
  await openWorkspace(app);
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();
  await app.getByRole("tab", { name: /^Secrets/ }).click();
  const dialog = app.getByRole("dialog");
  const save = app.getByRole("main").getByRole("button", { name: "Save", exact: true });

  // A keychain secret in the file; this developer reads their own API key from AWS.
  await app.getByPlaceholder("Add secret").click();
  await app.keyboard.type("apiKey");
  await save.click();
  const row = app.locator("tr", { has: app.locator('input[value="apiKey"]') });
  await row.getByLabel("Secret source").click();
  await app.getByRole("option", { name: "AWS · API Gateway key" }).click();
  await dialog.getByRole("radio", { name: /Only on this machine/ }).check();
  await expect(dialog.getByText(/Teammates enter their own value/)).toBeVisible();
  await dialog.getByLabel("API key id or ARN").fill("my-own-key");
  await dialog.getByRole("button", { name: "Done" }).click();

  await expect(row).toContainText("AWS · API Gateway key");
  await expect(row.getByText("local", { exact: true })).toBeVisible();
  await expect(row).toContainText("my-own-key");
  // Nothing to save: the file is unchanged, the source is local state.
  await expect(save).toBeDisabled();
  let state = await backend(app);
  expect(
    state.environments[0].variables.find((v: { name: string }) => v.name === "apiKey"),
  ).not.toHaveProperty("source.type");
  expect(state.awsSecretSources["echo:local"]).toEqual({
    apiKey: { type: "api-gateway-key", apiKeyId: "my-own-key", region: null, account: null },
  });

  // Removing it brings back the keychain value field.
  await row.getByRole("button", { name: "Edit the AWS source of apiKey" }).click();
  await dialog.getByRole("button", { name: "Remove my source" }).click();
  await expect(row.getByPlaceholder("unset")).toBeVisible();
  state = await backend(app);
  expect(state.awsSecretSources["echo:local"]).toEqual({});

  // A shared source in the file, and a different one only for this developer.
  await row.getByLabel("Secret source").click();
  await app.getByRole("option", { name: "AWS · API Gateway key" }).click();
  await dialog.getByLabel("API key id or ARN").fill("team-key");
  await dialog.getByRole("button", { name: "Done" }).click();
  await save.click();
  await row.getByRole("button", { name: "Edit the AWS source of apiKey" }).click();
  await dialog.getByRole("radio", { name: /Only on this machine/ }).check();
  await expect(dialog.getByText(/Teammates keep the file's source \(team-key\)/)).toBeVisible();
  await dialog.getByLabel("API key id or ARN").fill("my-own-key");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(row).toContainText("my-own-key");
  state = await backend(app);
  expect(
    state.environments[0].variables.find((v: { name: string }) => v.name === "apiKey").source,
  ).toMatchObject({ apiKeyId: "team-key" });
  expect(state.awsSecretSources["echo:local"].apiKey).toMatchObject({ apiKeyId: "my-own-key" });
});
