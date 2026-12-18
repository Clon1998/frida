import { Copy, Loader2, LogIn } from "lucide-react";
import { useState } from "react";
import { commands } from "@/bindings";
import { Button } from "@/components/ui/button";
import { toApiError, unwrap } from "@/lib/api";
import { toast } from "sonner";

/**
 * The fix for an expired AWS SSO session: "Log in" runs `aws sso login` (the browser opens, the
 * button waits until the login is confirmed) and then `onLoggedIn` tries again. The command is
 * shown with a copy button too, for a terminal.
 */
export function AwsLogin({
  profile,
  command,
  onLoggedIn,
}: {
  /** The SSO profile to log in; without one only the command is shown. */
  profile: string | null;
  command: string | null;
  onLoggedIn: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const logIn = async (profile: string) => {
    setBusy(true);
    try {
      await unwrap(commands.awsSsoLogin(profile));
      toast.success(`Logged in with profile ${profile}`);
      onLoggedIn();
    } catch (e) {
      const error = toApiError(e);
      toast.error(error.message, { description: error.hint ?? undefined });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {profile && (
        <Button size="sm" disabled={busy} onClick={() => void logIn(profile)}>
          {busy ? <Loader2 className="animate-spin" /> : <LogIn />}
          {busy ? "Waiting for the browser…" : "Log in"}
        </Button>
      )}
      {command && <FixCommand command={command} />}
    </div>
  );
}

/** A shell command that fixes the error (e.g. `aws sso login`), with a copy button. */
export function FixCommand({ command }: { command: string }) {
  return (
    <div className="flex items-center gap-1 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
      <code className="text-xs">{command}</code>
      <Button
        variant="ghost"
        size="icon"
        className="size-6"
        aria-label="Copy command"
        title="Copy command"
        onClick={() =>
          void navigator.clipboard.writeText(command).then(() => toast.success("Command copied"))
        }
      >
        <Copy />
      </Button>
    </div>
  );
}
