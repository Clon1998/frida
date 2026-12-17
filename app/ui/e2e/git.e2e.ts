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

test("in the narrowest sidebar, Remotes stays reachable after adding the first remote", async ({
  app,
}) => {
  // Patrick's report: after the first remote, "Add remote…" is gone and Remotes is only in the
  // ⋯ menu, which the header row pushed out of a narrow sidebar (minimum window size).
  await app.setViewportSize({ width: 800, height: 500 });
  await openWorkspace(app);
  await app.getByRole("tab", { name: "Git" }).click();
  const more = app.getByRole("button", { name: "More git actions" });
  const inSidebar = async () => {
    const aside = await app.locator("aside").boundingBox();
    for (const name of ["Open changes", "Fetch", "Pull", "Push", "More git actions"]) {
      const box = await app.getByRole("button", { name, exact: true }).boundingBox();
      expect(box && aside && box.x + box.width <= aside.x + aside.width, name).toBe(true);
    }
  };
  await inSidebar();

  // Start without a remote, like the report.
  await more.click();
  await app.getByRole("menuitem", { name: "Remotes…" }).click();
  const dialog = app.getByRole("dialog");
  await dialog.getByRole("button", { name: "Remove origin" }).click();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog.getByText("This repository has no remote yet.")).toBeVisible();
  await app.keyboard.press("Escape");
  await expect(app.locator("[role=dialog]")).toHaveCount(0);

  await app.getByRole("button", { name: "Add remote…" }).click();
  await dialog.getByLabel("Remote URL").fill("asd");
  await dialog.getByRole("button", { name: "Add remote" }).click();
  await expect(dialog.getByText("asd", { exact: true })).toBeVisible();
  await app.keyboard.press("Escape");
  await expect(app.locator("[role=dialog]")).toHaveCount(0);

  await inSidebar();
  await more.click();
  await app.getByRole("menuitem", { name: "Remotes…" }).click();
  await expect(dialog.getByText("asd", { exact: true })).toBeVisible();
});
