/**
 * The core UI flows (PLAN.md M12), against the fake backend. Several of them pin down bugs from
 * the second feedback round (the comments say which).
 */
import {
  backend,
  dragOver,
  dropFiles,
  expectErrorToast,
  expect,
  openRequest,
  openWorkspace,
  setUrl,
  test,
  useEnvironment,
} from "./fixtures";

test("send a request with an environment and find it in the history", async ({ app }) => {
  await openWorkspace(app);
  await useEnvironment(app, "local");
  await openRequest(app, "Get order");
  await setUrl(app, "{{baseUrl}}/orders/7");
  await app.getByRole("button", { name: "Send" }).click();

  await expect(app.getByText("200 OK")).toBeVisible();
  await expect(app.getByText('"http://localhost:8080/orders/7"')).toBeVisible();

  await app.getByRole("tab", { name: "History" }).click();
  await expect(app.getByText("http://localhost:8080/orders/7")).toBeVisible();
});

test("find bar counts matches in the response body", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByText("200 OK")).toBeVisible();

  // The response body is the last editor on the page; its search button opens the find bar.
  await app.getByRole("button", { name: "Find" }).last().click();
  // Key by key: jumping to the first match after each letter used to select the field's text,
  // so the next letter replaced it.
  await app.keyboard.type("method");
  await expect(app.getByRole("textbox", { name: "Find" })).toHaveValue("method");
  await expect(app.locator(".cm-frida-search-count")).toHaveText(/^\d+ of \d+$/);
  // Enter (next match) leaves the query alone too.
  await app.keyboard.press("Enter");
  await app.keyboard.type('"');
  await expect(app.getByRole("textbox", { name: "Find" })).toHaveValue('method"');
  await app.keyboard.press("Escape");
  await expect(app.locator(".cm-frida-search")).toHaveCount(0);
});

// Feedback round 6: sending again closed the find bar and forgot the search.
test("the response body's find bar stays open with its search when sending again", async ({
  app,
}) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await app.getByRole("button", { name: "Send" }).click();
  await app.getByRole("button", { name: "Find" }).last().click();
  await app.keyboard.type("method");
  await expect(app.locator(".cm-frida-search-count")).toHaveText("1 of 1");

  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByText("Waiting for response…")).toHaveCount(0);
  // The new body is searched right away, without taking the focus.
  await expect(app.getByRole("textbox", { name: "Find" })).toHaveValue("method");
  await expect(app.locator(".cm-frida-search-count")).toHaveText("1 of 1");
  await expect(app.getByRole("textbox", { name: "Find" })).not.toBeFocused();

  // Closed stays closed.
  await app.getByRole("button", { name: "Close (Escape)" }).click();
  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByText("200 OK")).toBeVisible();
  await expect(app.locator(".cm-frida-search")).toHaveCount(0);
});

// Feedback round 6: dragging the scrollbar of a large body, the content ran ahead of the mouse.
// CodeMirror only estimates the height of wrapped lines it hasn't drawn yet and corrects the
// scroll position once it has; unwrapped, every line has the same height, so there's nothing
// to correct.
test("a large response body scrolls exactly where the scrollbar puts it", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await setUrl(app, "http://localhost/large");
  await app.getByRole("button", { name: "Send" }).click();
  const scroller = app.locator(".cm-scroller").last();
  await expect(scroller).toContainText('"item 0"');

  for (const fraction of [0.1, 0.5, 0.9]) {
    const target = await scroller.evaluate((el, f) => {
      el.scrollTop = Math.round(f * el.scrollHeight);
      return el.scrollTop;
    }, fraction);
    // Give CodeMirror time to draw and measure the lines it scrolled to.
    await app.waitForTimeout(200);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(target);
  }

  // Wrapping is a toggle (off by default), and stays on for the next response.
  const content = app.locator(".cm-content").last();
  await expect(content).not.toHaveClass(/cm-lineWrapping/);
  await app.getByRole("button", { name: "Wrap" }).click();
  await expect(content).toHaveClass(/cm-lineWrapping/);
  await app.getByRole("button", { name: "Send" }).click();
  await expect(scroller).toContainText('"item 0"');
  await expect(app.getByRole("button", { name: "Wrap" })).toHaveAttribute("aria-pressed", "true");
});

test("create, rename and delete a request", async ({ app }) => {
  await openWorkspace(app);
  await app.getByLabel("Add request or folder").first().click();
  await app.getByRole("menuitem", { name: "New request", exact: true }).click();
  await app.getByRole("dialog").getByRole("textbox").fill("List pets");
  await app.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  // The new request opens in a tab.
  await expect(app.getByRole("button", { name: "Send" })).toBeVisible();
  const item = app.locator("aside").getByText("List pets", { exact: true });
  await expect(item).toBeVisible();

  await item.click({ button: "right" });
  await app.getByRole("menuitem", { name: "Rename" }).click();
  await app.getByRole("dialog").getByRole("textbox").fill("List all pets");
  await app
    .getByRole("dialog")
    .getByRole("button", { name: /Rename|Save/ })
    .click();
  const renamed = app.locator("aside").getByText("List all pets", { exact: true });
  await expect(renamed).toBeVisible();

  await renamed.click({ button: "right" });
  await app.getByRole("menuitem", { name: "Delete" }).click();
  await app.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(renamed).toHaveCount(0);
});

test("add an environment variable by typing and mark the active environment", async ({ app }) => {
  await openWorkspace(app);
  await app.getByTitle("Environments", { exact: true }).click();
  await app.getByRole("menuitem", { name: /Configure collection environments/ }).click();

  // Feedback #1: typing into the "add" row used to create one variable per keystroke.
  const add = app.getByPlaceholder("Add variable");
  await add.click();
  await app.keyboard.type("apiVersion");
  await expect(app.getByPlaceholder("Add variable")).toHaveValue("");
  await expect(app.locator('input[value="apiVersion"]')).toHaveCount(1);
  await expect(app.getByRole("tab", { name: "Variables (2)" })).toBeVisible();

  await app.keyboard.press("Tab");
  await app.keyboard.type("v2");
  const save = app.getByRole("main").getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(save).toBeDisabled();

  // Feedback #7: the list shows which environment is active; right-click sets it.
  const prod = app.getByTitle(/Drag to reorder/).filter({ hasText: "prod" });
  await prod.click({ button: "right" });
  await app.getByRole("menuitem", { name: "Set as active" }).click();
  await expect(prod).toContainText("active");
  await expect(app.getByTitle("Environments", { exact: true })).toContainText("prod");
});

test("closing an unsaved tab offers Save, Don't save and Cancel", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await setUrl(app, "{{baseUrl}}/health?full=true");

  const tab = app.locator("[data-tab-path='health.yaml']");
  // Feedback #10: the dialog used to offer only "Close" (discard) and Cancel.
  await tab.getByLabel("Close tab").click();
  const dialog = app.getByRole("alertdialog");
  await expect(dialog).toContainText('Save changes to "Health"?');
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(tab).toBeVisible();

  await tab.getByLabel("Close tab").click();
  await app.getByRole("alertdialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(tab).toHaveCount(0);

  // Saved: opening it again shows the new URL.
  await openRequest(app, "Health");
  await expect(app.locator(".cm-content").first()).toHaveText("{{baseUrl}}/health?full=true");
});

test("middle-click closes a tab", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  const tab = app.locator("[data-tab-path='health.yaml']");
  await expect(tab).toBeVisible();
  await tab.click({ button: "middle" });
  await expect(tab).toHaveCount(0);
});

test("a dialog reopened while it is closing can still be used", async ({ app, browserName }) => {
  // CI found this: Radix gave the overlay and the content their own portals, so reopening
  // during the closing animation could put the overlay on top of the content. It only shows
  // on a slow machine, so the CPU is slowed down (a Chromium feature).
  test.skip(browserName !== "chromium", "CPU throttling needs Chromium");
  // Ten times slower, on CI machines that are slow already.
  test.setTimeout(120_000);
  const cdp = await app.context().newCDPSession(app);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 10 });
  await openWorkspace(app);
  await openRequest(app, "Health");
  await setUrl(app, "{{baseUrl}}/health?x=1");
  const tab = app.locator("[data-tab-path='health.yaml']");
  const dialog = app.getByRole("alertdialog");
  for (let i = 0; i < 3; i++) {
    await tab.getByLabel("Close tab").click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
  await tab.getByLabel("Close tab").click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click({ timeout: 5000 });
  await expect(tab).toHaveCount(0);
});

test("git: a saved change shows up in the changes tab and can be committed", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await setUrl(app, "{{baseUrl}}/healthz");
  await app.keyboard.press("ControlOrMeta+s");

  await app.getByRole("tab", { name: "Git" }).click();
  await app.getByText("health.yaml").click();
  // Feedback #14/#15: the diff opens in a tab, with old and new lines.
  const diff = app.getByTestId("diff-view");
  await expect(diff).toContainText("url: {{baseUrl}}/healthz");
  await expect(diff).toContainText("url: {{baseUrl}}/health");
  await app.getByRole("button", { name: "Side by side" }).click();
  await expect(app.locator(".cm-mergeView")).toBeVisible();

  // Feedback: one file list (the sidebar's); the tab stages the file it shows.
  await expect(app.getByRole("main").getByText("health.yaml", { exact: true })).toHaveCount(1);
  await app.getByRole("main").getByRole("button", { name: "Stage", exact: true }).click();
  await expect(app.getByRole("main").getByText("staged", { exact: true })).toBeVisible();
  await app.getByPlaceholder(/Commit message/).fill("Use /healthz");
  await app.getByRole("button", { name: /^Commit/ }).click();
  await expect(app.locator("aside").getByText("No changes.")).toBeVisible();
});

test("OpenAPI import shows a preview with the folder grouping", async ({ app }) => {
  await openWorkspace(app);
  await app.getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Import" }).click();
  await app.getByRole("menuitem", { name: "OpenAPI…" }).click();
  await app.getByRole("button", { name: "Choose file…" }).click();
  const dialog = app.getByRole("dialog");
  await expect(dialog).toContainText("Petstore");
  await expect(dialog).toContainText("3 requests in 2 folders");
  // Feedback #4: folders from URL paths are the default.
  await expect(dialog.getByLabel("Folders from")).toContainText("URL paths");
});

test("an OpenAPI file can be dropped onto the import dialog", async ({ app }) => {
  await openWorkspace(app);
  await app.getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Import" }).click();
  await app.getByRole("menuitem", { name: "OpenAPI…" }).click();
  const dialog = app.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /Choose file…/ })).toContainText(
    "or drop the file here",
  );

  await dropFiles(app, ["/Users/me/Downloads/notes.txt"]);
  await expect(dialog).toContainText("isn't an OpenAPI file");
  await dropFiles(app, ["/Users/me/Downloads/petstore.yaml"]);
  await expect(dialog).toContainText("/Users/me/Downloads/petstore.yaml");
  await expect(dialog).toContainText("3 requests in 2 folders");
});

test("dropping a file onto the window opens the matching import", async ({ app }) => {
  await openWorkspace(app);
  await dragOver(app, ["/Users/me/petstore.yaml"]);
  await expect(app.getByTestId("drop-overlay")).toContainText("Drop to import");

  await dropFiles(app, ["/Users/me/petstore.yaml"]);
  await expect(app.getByTestId("drop-overlay")).toHaveCount(0);
  const dialog = app.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Import OpenAPI" })).toBeVisible();
  await expect(dialog).toContainText("3 requests in 2 folders");
  // With the dialog open, a drop belongs to the dialog: no second dialog, no overlay.
  await dragOver(app, ["/Users/me/other.yaml"]);
  await expect(app.getByTestId("drop-overlay")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  await dropFiles(app, ["/Users/me/orders.frida.zip"]);
  await expect(dialog).toContainText("Imported request");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  // Bruno's collection zip goes to the Bruno import, not the Frida archive import.
  await dropFiles(app, ["/Users/me/shop-bruno.zip"]);
  await expect(dialog.getByRole("heading", { name: "Import Bruno collection" })).toBeVisible();
  await expect(dialog).toContainText("/Users/me/shop-bruno.zip");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  await dropFiles(app, ["/Users/me/notes.txt"]);
  await expectErrorToast(app, "can't import this file");
});

test("an OpenAPI spec can be imported from a URL", async ({ app }) => {
  await openWorkspace(app);
  await app.getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Import" }).click();
  await app.getByRole("menuitem", { name: "OpenAPI…" }).click();
  const dialog = app.getByRole("dialog");
  const load = dialog.getByRole("button", { name: "Load" });
  await dialog.getByLabel("OpenAPI URL").fill("not a url");
  await expect(load).toBeDisabled();
  await dialog.getByLabel("OpenAPI URL").fill("https://petstore.example.com/openapi.yaml");
  await load.click();
  await expect(dialog).toContainText("https://petstore.example.com/openapi.yaml");
  await expect(dialog).toContainText("3 requests in 2 folders");
});

test("a collection can be removed, or deleted with its folder", async ({ app }) => {
  await openWorkspace(app);
  await app.getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Remove collection…" }).click();
  const dialog = app.getByRole("alertdialog");
  await expect(dialog).toContainText("Its files stay on disk");
  // Deleting the folder is opt-in, and the dialog says so.
  await dialog.getByRole("checkbox").click();
  await expect(dialog.getByRole("heading")).toContainText("Delete “Echo API”?");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => (await backend(app)).removedCollections)
    .toEqual([{ dir: "/fake/workspace/collections/echo-api", deleteFiles: true }]);
  // The other collection is selected instead.
  await expect(app.getByRole("button", { name: "Billing" })).toBeVisible();
});

test("pin a workspace on the start screen", async ({ app }) => {
  const recent = app.getByRole("button", { name: /fake\/workspace/ });
  await recent.click({ button: "right" });
  await app.getByRole("menuitem", { name: "Pin" }).click();
  await expect(app.getByRole("heading", { name: "Pinned" })).toBeVisible();
  await expect(app.getByRole("heading", { name: "Recent" })).toHaveCount(0);
});
