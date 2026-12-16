import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

describe("App", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  afterEach(async () => {
    cleanup();
    // Unmounting stops the app's event listeners (e.g. `quit-requested`) asynchronously; let that
    // finish before the mocks it needs are removed.
    await new Promise((resolve) => setTimeout(resolve, 0));
    clearMocks();
    vi.unstubAllGlobals();
  });

  it("shows the start screen with recent workspaces when none is open", async () => {
    // Pretend to be the Rust side of the `get_settings` command.
    // Events too: the app listens for some (e.g. `quit-requested`) and stops listening on unmount.
    mockIPC(
      (cmd) => {
        if (cmd === "get_settings") return { recentWorkspaces: ["/work/eip"], theme: "system" };
      },
      { shouldMockEvents: true },
    );
    render(<App />);
    expect(screen.getByText("New workspace…")).toBeTruthy();
    expect(await screen.findByText("/work/eip")).toBeTruthy();
  });

  it("renders before settings have loaded", () => {
    mockIPC(() => new Promise(() => {}), { shouldMockEvents: true }); // never resolves
    render(<App />);
    expect(screen.getByText("Open workspace…")).toBeTruthy();
  });
});
