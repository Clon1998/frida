/** Working with tabs, the collection runner, Frida archives and curl. */
import {
  backend,
  dropFiles,
  expect,
  openRequest,
  openWorkspace,
  requestQuit,
  test,
  urlBar,
} from "./fixtures";

const tab = (page: import("@playwright/test").Page, path: string) =>
  page.locator(`[data-tab-path='${path}']`);

test("preview tabs, tab menu actions and tabs restored with the workspace", async ({ app }) => {
  await openWorkspace(app);
  const tree = app.locator("aside");

  // A single click opens a preview tab (italic) that the next single click replaces.
  await tree.getByText("Health", { exact: true }).click();
  await expect(tab(app, "health.yaml").locator(".italic")).toBeVisible();
  await app.getByLabel("Expand folder").click();
  await tree.getByText("Get order", { exact: true }).click();
  await expect(tab(app, "health.yaml")).toHaveCount(0);
  await expect(tab(app, "orders/get-order.yaml").locator(".italic")).toBeVisible();

  // Double-click keeps it.
  await tree.getByText("Get order", { exact: true }).dblclick();
  await expect(tab(app, "orders/get-order.yaml").locator(".italic")).toHaveCount(0);
  await openRequest(app, "Health");
  await openRequest(app, "Create order");
  await expect(app.locator("[data-tab-path]")).toHaveCount(3);

  await tab(app, "orders/get-order.yaml").click({ button: "right" });
  await app.getByRole("menuitem", { name: "Close to the right" }).click();
  await expect(app.locator("[data-tab-path]")).toHaveCount(1);
  await openRequest(app, "Health");

  // Closing and reopening the workspace brings the tabs back.
  await app.getByRole("button", { name: "Fake workspace" }).click();
  await app.getByRole("menuitem", { name: "Close workspace" }).click();
  await openWorkspace(app);
  await expect(tab(app, "orders/get-order.yaml")).toBeVisible();
  await expect(tab(app, "health.yaml")).toBeVisible();
});

test("reopening a workspace selects the collection used last", async ({ app }) => {
  await openWorkspace(app);
  const picker = app.locator("aside").getByRole("button", { name: "Echo API" });
  await picker.click();
  await app.getByRole("menuitem", { name: "Billing" }).click();
  await expect(app.locator("aside").getByRole("button", { name: "Billing" })).toBeVisible();

  await app.getByRole("button", { name: "Fake workspace" }).click();
  await app.getByRole("menuitem", { name: "Close workspace" }).click();
  await openWorkspace(app, "List invoices");
  await expect(app.locator("aside").getByRole("button", { name: "Billing" })).toBeVisible();
});

// Feedback round 6: switching collections through the menu was clumsy.
test("the sidebar can list all collections, and working in one selects it", async ({ app }) => {
  await openWorkspace(app);
  const aside = app.locator("aside");
  await aside.getByRole("button", { name: "Show all collections" }).click();

  // The active collection is expanded, the others collapsed with their request count.
  const echo = aside.getByRole("region", { name: "Echo API" });
  const billing = aside.getByRole("region", { name: "Billing" });
  await expect(echo.getByText("Health", { exact: true })).toBeVisible();
  await expect(billing.getByRole("button", { name: "Billing" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(billing.getByTitle("Requests in this collection")).toHaveText("1");

  // Expanding doesn't switch collections; opening a request does, tab bar included.
  await billing.getByRole("button", { name: "Billing" }).click();
  const picker = (name: string) => aside.locator("button[aria-haspopup='menu']", { hasText: name });
  await expect(picker("Echo API")).toBeVisible();
  await billing.getByText("List invoices").dblclick();
  await expect(tab(app, "invoices.yaml")).toBeVisible();
  await expect(picker("Billing")).toBeVisible();
  // One tab bar for all collections (PLAN.md M25): Echo API's request joins Billing's tab,
  // and the tooltip names the collection.
  await echo.getByText("Health", { exact: true }).dblclick();
  await expect(tab(app, "health.yaml")).toHaveAttribute("title", "Echo API: health.yaml");
  await expect(tab(app, "invoices.yaml")).toHaveAttribute("title", "Billing: invoices.yaml");
  await expect(picker("Echo API")).toBeVisible();
  // Their places in the shared bar are saved with each collection's tabs, for the next start.
  await expect
    .poll(async () => {
      const states = (await backend(app)).collectionStates;
      return [
        states["b111ing0-0000-4000-8000-000000000002"]?.tabRanks,
        states["c0ffee00-0000-4000-8000-000000000001"]?.tabRanks,
      ];
    })
    .toEqual([[0], [1]]);
  // Clicking a tab selects its collection; closing it shows its neighbour in the bar.
  await tab(app, "invoices.yaml").click();
  await expect(picker("Billing")).toBeVisible();
  await tab(app, "invoices.yaml").getByLabel("Close tab").click();
  await expect(tab(app, "invoices.yaml")).toHaveCount(0);
  await expect(picker("Echo API")).toBeVisible();
  await expect(tab(app, "health.yaml")).toHaveAttribute("data-active", "true");

  // The view is remembered.
  expect((await backend(app)).settings.showAllCollections).toBe(true);
  await aside.getByRole("button", { name: "Show all collections" }).click();
  await expect(aside.getByRole("region")).toHaveCount(0);
  await expect(aside.getByText("Health", { exact: true })).toBeVisible();
});

test("collections are reordered by dragging their header", async ({ app }) => {
  await openWorkspace(app);
  const aside = app.locator("aside");
  await aside.getByRole("button", { name: "Show all collections" }).click();
  const regions = aside.getByRole("region");
  await expect(regions).toHaveCount(2);
  await expect(regions.first()).toHaveAccessibleName("Echo API");

  // Drag Billing's header onto the top half of Echo API's section.
  const box = async (name: string) => {
    const found = await aside.getByRole("button", { name, exact: true }).last().boundingBox();
    if (!found) throw new Error(`${name} has no box`);
    return found;
  };
  const from = await box("Billing");
  const to = await box("Echo API");
  await app.mouse.move(from.x + 20, from.y + from.height / 2);
  await app.mouse.down();
  await app.mouse.move(to.x + 20, to.y + 2, { steps: 10 });
  await app.mouse.up();

  await expect(regions.first()).toHaveAccessibleName("Billing");
  expect((await backend(app)).collectionOrder).toEqual([
    "/fake/workspace/collections/billing",
    "/fake/workspace/collections/echo-api",
  ]);
  // A drag doesn't count as a click: Billing is still collapsed.
  await expect(aside.getByRole("button", { name: "Billing", exact: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("run a folder, then stop a collection run", async ({ app }) => {
  await openWorkspace(app);
  await app.locator("aside").getByText("Orders", { exact: true }).click({ button: "right" });
  await app.getByRole("menuitem", { name: "Run folder…" }).click();

  await app.getByRole("button", { name: "Run 2 requests" }).click();
  await expect(app.getByText("2 passed")).toBeVisible();
  await expect(app.getByRole("main").getByLabel("passed")).toHaveCount(2);

  // The whole collection (3 requests), stopped after the first result.
  // The tree's empty space has the collection's menu.
  await app.getByTestId("request-tree").click({ button: "right", position: { x: 40, y: 300 } });
  await app.getByRole("menuitem", { name: "Run collection…" }).click();
  await app.getByRole("button", { name: "Run 3 requests" }).click();
  // Stop once the first result is in (one request every 400 ms in the fake).
  await expect(app.getByRole("main").getByLabel("passed").first()).toBeVisible();
  await app.getByRole("button", { name: "Stop" }).click();
  await expect(app.getByText(/stopped/)).toBeVisible();
  await expect(app.getByRole("main").getByLabel("passed")).not.toHaveCount(3);
});

test("import a Frida archive into a folder", async ({ app }) => {
  await openWorkspace(app);
  await app.locator("aside").getByText("Orders", { exact: true }).click({ button: "right" });
  await app.getByRole("menuitem", { name: "Import Frida archive here…" }).click();

  const dialog = app.getByRole("dialog");
  await dialog.getByRole("button", { name: "Choose archive…" }).click();
  await expect(dialog).toContainText("Imported request");
  await expect(dialog).toContainText('into the folder "orders"');
  await dialog.getByRole("button", { name: "Import" }).click();

  await expect(dialog).toHaveCount(0);
  // A request archive opens the new request.
  await expect(tab(app, "orders/imported-request.yaml")).toBeVisible();
  await expect(app.locator("aside").getByText("Imported request")).toBeVisible();
});

test("a Frida archive can be dropped onto the import dialog", async ({ app }) => {
  await openWorkspace(app);
  await app.locator("aside").getByText("Orders", { exact: true }).click({ button: "right" });
  await app.getByRole("menuitem", { name: "Import Frida archive here…" }).click();

  const dialog = app.getByRole("dialog");
  await dropFiles(app, ["/tmp/a.zip", "/tmp/b.zip"]);
  await expect(dialog).toContainText("Drop a single Frida archive");
  await dropFiles(app, ["/tmp/orders.frida.zip"]);
  await expect(dialog).toContainText("Imported request");
  await dialog.getByRole("button", { name: "Import" }).click();
  await expect(tab(app, "orders/imported-request.yaml")).toBeVisible();
});

test("unsaved edits are kept in local state for the next start", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await urlBar(app).click();
  await app.keyboard.press("End");
  await app.keyboard.type("?draft=1");

  const id = "c0ffee00-0000-4000-8000-000000000001";
  await expect
    .poll(async () => (await backend(app)).drafts[id]?.[0]?.draft?.url ?? "")
    .toContain("?draft=1");
  // Saving clears it.
  await app.keyboard.press("ControlOrMeta+s");
  await expect.poll(async () => (await backend(app)).drafts[id]).toEqual([]);
});

test("quitting saves unsaved edits right away, then quits", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await urlBar(app).click();
  await app.keyboard.press("End");
  await app.keyboard.type("?last=1");
  // No waiting for the usual delay: quit right after typing.
  await requestQuit(app);

  const id = "c0ffee00-0000-4000-8000-000000000001";
  await expect.poll(async () => (await backend(app)).quit).toBe(true);
  expect((await backend(app)).drafts[id]?.[0]?.draft?.url).toContain("?last=1");
});

test("reopen closed tabs and switch tabs with the keyboard", async ({ app }) => {
  await openWorkspace(app);
  await openRequest(app, "Health");
  await openRequest(app, "Create order");
  await urlBar(app).click();
  await app.keyboard.press("End");
  await app.keyboard.type("?wip=1");

  // Close without saving, then bring it back with its edits.
  await tab(app, "orders/create-order.yaml").click({ button: "right" });
  await app
    .getByRole("menuitem", { name: /^Close/ })
    .first()
    .click();
  await app.getByRole("button", { name: "Don't save" }).click();
  await expect(tab(app, "orders/create-order.yaml")).toHaveCount(0);
  await app.keyboard.press("ControlOrMeta+Shift+t");
  await expect(tab(app, "orders/create-order.yaml")).toBeVisible();
  await expect(urlBar(app)).toContainText("?wip=1");

  // Mod+1 is the first tab, Mod+9 the last, Ctrl+Tab the next one (wrapping around).
  const activeTab = app.locator("[data-tab-path][data-active='true']");
  await app.keyboard.press("ControlOrMeta+1");
  await expect(activeTab).toHaveAttribute("data-tab-path", "health.yaml");
  await app.keyboard.press("ControlOrMeta+9");
  await expect(activeTab).toHaveAttribute("data-tab-path", "orders/create-order.yaml");
  await app.keyboard.press("Control+Tab");
  await expect(activeTab).toHaveAttribute("data-tab-path", "health.yaml");
  await app.keyboard.press("Control+Shift+Tab");
  await expect(activeTab).toHaveAttribute("data-tab-path", "orders/create-order.yaml");
});

test("new request from curl, then copy it as curl", async ({ app }) => {
  await openWorkspace(app);
  await app.getByLabel("Add request or folder").first().click();
  await app.getByRole("menuitem", { name: "New request from curl…" }).click();

  const dialog = app.getByRole("dialog");
  await dialog
    .getByRole("textbox")
    .first()
    .fill(
      "curl -X POST 'https://api.example.com/pets' -H 'Accept: application/json' -d '{\"name\":\"Rex\"}'",
    );
  await expect(dialog).toContainText("POST https://api.example.com/pets");
  await dialog.getByLabel("Name").fill("Create pet");
  await dialog.getByRole("button", { name: "Create request" }).click();

  await expect(urlBar(app)).toHaveText("https://api.example.com/pets");
  const created = (await backend(app)).requests["create-pet.yaml"];
  expect(created).toMatchObject({ method: "POST", name: "Create pet" });
  expect(created.headers[0]).toMatchObject({ name: "Accept", value: "application/json" });

  await app.getByRole("button", { name: "Copy as curl" }).click();
  await expect(app.getByRole("dialog")).toContainText(
    "curl -X POST 'https://api.example.com/pets'",
  );
});
