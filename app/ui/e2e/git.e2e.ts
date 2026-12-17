/** Git beyond committing (PLAN.md M24): cloning, remotes and "Open in Terminal". */
import { backend, expect, openWorkspace, test } from "./fixtures";

test("clone from git opens the workspace in the repository", async ({ app }) => {
  await app.getByRole("button", { name: "Clone from git…" }).click();
  const dialog = app.getByRole("dialog");
  // Next to the last workspace (/fake/workspace) by default.
  await expect(dialog.getByLabel("Clone into")).toHaveValue("/fake");
  await dialog.getByLabel("Repository URL").fill("git@example.com:team/team-workspace.git");
  await expect(dialog.getByText("/fake/team-workspace")).toBeVisible();
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();

  await expect(app.locator("aside").getByText("Health", { exact: true })).toBeVisible();
  await expect(app.getByRole("dialog")).toHaveCount(0);
  expect((await backend(app)).clones).toEqual([
    { url: "git@example.com:team/team-workspace.git", parent: "/fake" },
  ]);
});

test("remotes can be changed and removed; Open in Terminal", async ({ app }) => {
  await openWorkspace(app);
  await app.getByRole("tab", { name: "Git" }).click();
  await app.getByRole("button", { name: "More git actions" }).click();
  await app.getByRole("menuitem", { name: "Remotes…" }).click();

  const dialog = app.getByRole("dialog");
  await expect(dialog.getByText("git@example.com:team/echo-api.git")).toBeVisible();
  await dialog.getByRole("button", { name: "Edit origin" }).click();
  await dialog.getByLabel("Remote URL").fill("https://example.com/team/echo-api.git");
  await dialog.getByRole("button", { name: "Save remote" }).click();
  await expect(dialog.getByText("https://example.com/team/echo-api.git")).toBeVisible();

  await dialog.getByRole("button", { name: "Remove origin" }).click();
  await app.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog.getByText("This repository has no remote yet.")).toBeVisible();
  await app.keyboard.press("Escape");
  // Without a remote, the panel offers to add one.
  await expect(app.getByRole("button", { name: "Add remote…" })).toBeVisible();
  expect((await backend(app)).remotes).toEqual([]);

  await app.getByRole("button", { name: "More git actions" }).click();
  await app.getByRole("menuitem", { name: "Open in Terminal" }).click();
  // Also in the collection menu.
  await app.locator("aside").getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Open in Terminal" }).click();
  const dir = "/fake/workspace/collections/echo-api";
  await expect.poll(async () => (await backend(app)).terminals).toEqual([dir, dir]);
});

test("clone from the collection menu adds the collections", async ({ app }) => {
  await openWorkspace(app);
  await app.locator("aside").getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Add collection" }).click();
  await app.getByRole("menuitem", { name: "Clone from git…" }).click();
  const dialog = app.getByRole("dialog");
  await expect(dialog).toContainText("added to “Fake workspace”");
  await dialog.getByLabel("Repository URL").fill("git@example.com:team/orders-api.git");
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(app.getByText("Cloned and added “orders-api”")).toBeVisible();
  expect((await backend(app)).addedCollections).toEqual(["/fake/orders-api"]);

  // A repository that is a whole workspace isn't opened without asking.
  await app.locator("aside").getByRole("button", { name: "Echo API" }).click();
  await app.getByRole("menuitem", { name: "Add collection" }).click();
  await app.getByRole("menuitem", { name: "Clone from git…" }).click();
  await dialog.getByLabel("Repository URL").fill("git@example.com:team/team-workspace.git");
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(dialog.getByText("The repository is a workspace")).toBeVisible();
  await dialog.getByRole("button", { name: "Not now" }).click();
  await expect(app.getByRole("dialog")).toHaveCount(0);
});
