import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DocsSection, MarkdownPreview } from "./Markdown";

describe("docs as Markdown", () => {
  afterEach(() => {
    cleanup();
    clearMocks();
  });

  it("renders GitHub Markdown, but no raw HTML", () => {
    const { container } = render(
      <MarkdownPreview
        source={[
          "# Orders API",
          "",
          "| Env | URL |",
          "| --- | --- |",
          "| dev | http://localhost |",
          "",
          "- [x] done",
          "",
          '<script>alert("x")</script><b onclick="x()">bold?</b>',
        ].join("\n")}
      />,
    );
    expect(screen.getByRole("heading", { name: "Orders API" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "dev" })).toBeTruthy();
    expect(screen.getByRole("checkbox")).toHaveProperty("checked", true);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("opens links in the system browser, not in the app window", () => {
    const opened: unknown[] = [];
    mockIPC((cmd, args) => {
      if (cmd === "open_link") opened.push(args);
      return null;
    });
    render(<MarkdownPreview source="See [the wiki](https://wiki.example.com/orders)." />);
    const link = screen.getByRole("link", { name: "the wiki" });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(opened).toEqual([{ url: "https://wiki.example.com/orders" }]);
  });

  it("starts in the preview when there are docs, in the editor when there are none", () => {
    render(<DocsSection value="Some **docs**" onChange={() => {}} />);
    expect(screen.getByTestId("markdown-preview")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByTestId("markdown-preview")).toBeNull();
    cleanup();

    render(<DocsSection value="" onChange={() => {}} />);
    expect(screen.queryByTestId("markdown-preview")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" }).getAttribute("aria-pressed")).toBe("true");
  });
});
