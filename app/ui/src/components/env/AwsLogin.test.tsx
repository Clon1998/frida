import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AwsLogin } from "./AwsLogin";

describe("AWS SSO login button", () => {
  afterEach(() => {
    cleanup();
    clearMocks();
  });

  it("runs aws sso login for the profile, then tries again", async () => {
    const logins: unknown[] = [];
    let finish: () => void = () => {};
    mockIPC((cmd, args) => {
      if (cmd !== "aws_sso_login") return null;
      logins.push(args);
      // Waits like the CLI does until the browser login is confirmed.
      return new Promise<null>((resolve) => (finish = () => resolve(null)));
    });
    const retry = vi.fn();
    render(<AwsLogin profile="prod" command="aws sso login --profile prod" onLoggedIn={retry} />);
    expect(screen.getByText("aws sso login --profile prod")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    const waiting = await screen.findByRole("button", { name: "Waiting for the browser…" });
    expect(waiting.hasAttribute("disabled")).toBe(true);
    expect(logins).toEqual([{ profile: "prod" }]);
    expect(retry).not.toHaveBeenCalled();

    finish();
    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  });

  it("shows only the command when there is no SSO profile to log in", () => {
    render(<AwsLogin profile={null} command="aws configure" onLoggedIn={() => {}} />);
    expect(screen.queryByRole("button", { name: "Log in" })).toBeNull();
    expect(screen.getByText("aws configure")).toBeTruthy();
  });
});
