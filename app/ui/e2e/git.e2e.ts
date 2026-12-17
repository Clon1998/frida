/** Git beyond committing (PLAN.md M24): cloning, remotes and "Open in Terminal". */
import { backend, expect, openWorkspace, test } from "./fixtures";

test("clone from git opens the workspace in the repository", async ({ app }) => {
  await app.getByRole("button", { name: "Clone from git…" }).click();
  const dialog = app.getByRole("dialog");
  // Next to the last workspace (/fake/workspace) by default.
  await expect(dialog.getByLabel("Clone into")).toHaveValue("/fake");
  await dialog.getByLabel("Repository URL").fill("git@example.com:team/api-collections.git");
  await expect(dialog.getByText("/fake/api-collections")).toBeVisible();
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();

  await expect(app.locator("aside").getByText("Health", { exact: true })).toBeVisible();
  await expect(app.getByRole("dialog")).toHaveCount(0);
  expect((await backend(app)).clones).toEqual([
    { url: "git@example.com:team/api-collections.git", parent: "/fake" },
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
