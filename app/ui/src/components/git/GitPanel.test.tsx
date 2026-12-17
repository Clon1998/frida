import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GitInfo } from "@/bindings";
import { useGit } from "@/stores/git";
import { GitPanel } from "./GitPanel";

const info: GitInfo = {
  kind: "repo",
  status: {
    branch: "main",
    upstream: "origin/main",
    ahead: 1,
    behind: 0,
    noCommits: false,
    files: [
      {
        path: "orders/get.yaml",
        origPath: null,
        staged: "M",
        unstaged: null,
        untracked: false,
        conflicted: false,
      },
      {
        path: "new.yaml",
        origPath: null,
        staged: null,
        unstaged: "?",
        untracked: true,
        conflicted: false,
      },
    ],
  },
};

describe("git panel", () => {
  afterEach(() => {
    cleanup();
    clearMocks();
    useGit.setState({ byCollection: {} });
  });

  it("lists staged and unstaged changes and stages a file", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "git_info") return info;
      if (cmd === "git_branches") return [{ name: "main", current: true, remote: false }];
      if (cmd === "git_remotes") return [{ name: "origin", url: "git@host:team/col.git" }];
      return null;
    });
    render(<GitPanel dir="/col" />);
    await screen.findByText("Staged changes (1)");
    expect(screen.getByText("Changes (1)")).toBeTruthy();
    expect(screen.getByText("↑1 ↓0")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Stage new.yaml"));
    await waitFor(() =>
      expect(calls).toContainEqual(["git_stage", { dir: "/col", paths: ["new.yaml"] }]),
    );
  });

  it("offers to add a remote when there is none", async () => {
    const calls: [string, unknown][] = [];
    let remotes: { name: string; url: string }[] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "git_info") return info;
      if (cmd === "git_branches") return [];
      if (cmd === "git_remotes") return remotes;
      if (cmd === "git_add_remote") {
        const { name, url } = args as { name: string; url: string };
        remotes = [{ name, url }];
      }
      return null;
    });
    render(<GitPanel dir="/col" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add remote…" }));

    // The first remote is suggested as "origin".
    expect((screen.getByLabelText("Remote name") as HTMLInputElement).value).toBe("origin");
    fireEvent.change(screen.getByLabelText("Remote URL"), {
      target: { value: "git@host:team/col.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add remote" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_add_remote",
        { dir: "/col", name: "origin", url: "git@host:team/col.git" },
      ]),
    );
    // Listed after the refresh; the header shows the upstream state again.
    expect(await screen.findByText("git@host:team/col.git")).toBeTruthy();
    expect(screen.getByText("↑1 ↓0")).toBeTruthy();
  });
});
