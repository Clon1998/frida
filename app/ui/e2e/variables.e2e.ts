import type { Page } from "@playwright/test";
import {
  backend,
  expect,
  openRequest,
  openWorkspace,
  setUrl,
  test,
  urlBar,
  useEnvironment,
} from "./fixtures";

/**
 * Editing a variable where it is defined, jumping there, and logging in to AWS (PLAN.md M27).
 */

/** Hovers `{{…}}` in the URL bar; moves away first, so the hover starts again. */
async function hoverVariable(page: Page, text: string) {
  await page.getByRole("button", { name: "Send" }).hover();
  // Colored once the variables are resolved; hovering earlier would show "not inspected yet".
  const variable = urlBar(page).locator(".cm-var-resolved, .cm-var-unresolved", { hasText: text });
  await variable.hover();
  return page.locator(".cm-var-tooltip");
}

test("a variable is edited from its hover and saved in its environment", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await openRequest(app, "Health");

  const hover = await hoverVariable(app, "{{baseUrl}}");
  await hover.getByRole("button", { name: "Edit" }).click();
  const value = app.getByRole("textbox", { name: "Value" });
  await expect(value).toHaveValue("http://localhost:8080");
  await expect(app.getByText("In Collection env local")).toBeVisible();
  await value.fill("http://localhost:9090");
  await value.press("Enter");
  await expect(value).toBeHidden();

  const local = (await backend(app)).environments.find((e: { name: string }) => e.name === "local");
  expect(local.variables[0].value).toBe("http://localhost:9090");
  await expect(await hoverVariable(app, "{{baseUrl}}")).toContainText("http://localhost:9090");

  // Escape cancels without saving.
  await (await hoverVariable(app, "{{baseUrl}}")).getByRole("button", { name: "Edit" }).click();
  await value.fill("typo");
  await value.press("Escape");
  await expect(value).toBeHidden();
  const after = (await backend(app)).environments.find((e: { name: string }) => e.name === "local");
  expect(after.variables[0].value).toBe("http://localhost:9090");
});

test("an undefined variable is added from its hover", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await openRequest(app, "Health");
  await setUrl(app, "{{baseUrl}}/orders/{{orderId}}");

  const hover = await hoverVariable(app, "{{orderId}}");
  await expect(hover).toContainText("not defined");
  await hover.getByRole("button", { name: "Add variable" }).click();
  // The active environment comes first; this one belongs to the request.
  await expect(app.getByRole("radio", { name: "Collection env local" })).toBeChecked();
  await app.getByRole("radio", { name: "Request" }).click();
  const value = app.getByRole("textbox", { name: "Value" });
  await value.fill("42");
  await value.press("Enter");

  // The request had unsaved edits (the URL), so the variable joins them.
  await expect(urlBar(app).locator(".cm-var-resolved", { hasText: "{{orderId}}" })).toBeVisible();
  await app.getByRole("tab", { name: "Vars" }).click();
  await expect(app.getByRole("tabpanel").locator('input[value="orderId"]')).toBeVisible();
});

test("go to opens the environment that defines a variable", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await openRequest(app, "Health");

  const hover = await hoverVariable(app, "{{baseUrl}}");
  await hover.getByRole("button", { name: "Go to Collection env local" }).click();
  await expect(app.getByRole("tab", { name: /^Variables/ })).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(app.locator('main input[value="baseUrl"]')).toBeVisible();
});

test("the inspector edits, adds and goes to variables", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await openRequest(app, "Health");
  await setUrl(app, "{{baseUrl}}/{{token}}");
  await app.getByRole("button", { name: "Variables inspector" }).click();
  const inspector = app.locator("aside", { hasText: "Used in" });

  await inspector.getByRole("button", { name: "Edit baseUrl" }).click();
  const value = inspector.getByRole("textbox", { name: "Value" });
  await value.fill("https://dev.example.com");
  await value.press("Enter");
  await expect(inspector).toContainText("https://dev.example.com");
  const local = (await backend(app)).environments.find((e: { name: string }) => e.name === "local");
  expect(local.variables[0].value).toBe("https://dev.example.com");

  // Added to the collection: its tab isn't open, so the file is saved right away.
  await inspector.getByRole("button", { name: "Add" }).click();
  await inspector.getByRole("radio", { name: "Collection", exact: true }).click();
  await inspector.getByRole("textbox", { name: "Value" }).fill("abc");
  await inspector.getByRole("button", { name: "Save" }).click();
  await expect(inspector.getByRole("button", { name: "Go to token" })).toBeVisible();
  expect((await backend(app)).collection.vars).toEqual([
    { name: "token", value: "abc", enabled: true },
  ]);

  await inspector.getByRole("button", { name: "Go to token" }).click();
  await expect(app.getByRole("tab", { name: "Vars" })).toHaveAttribute("data-state", "active");
  await expect(app.locator('main input[value="token"]')).toBeVisible();
});

test("an expired AWS login is offered next to the environment picker", async ({ app }) => {
  await app.waitForFunction(() => "__fridaE2E" in globalThis);
  await app.evaluate(() =>
    (
      globalThis as unknown as { __fridaE2E: { expireAwsLogin: (p: string) => void } }
    ).__fridaE2E.expireAwsLogin("dev-sso"),
  );
  await openWorkspace(app);
  await openRequest(app, "Health");

  const login = app.getByRole("button", { name: "Log in to AWS" });
  await login.click();
  const item = app.getByRole("menuitem", { name: /Log in with dev-sso/ });
  await expect(item).toContainText("Collection env local: dbPassword");
  await item.click();
  await expect(app.getByText("Logged in with profile dev-sso")).toBeVisible();
  await expect(login).toBeHidden();
  expect((await backend(app)).ssoLogins).toEqual(["dev-sso"]);
});
