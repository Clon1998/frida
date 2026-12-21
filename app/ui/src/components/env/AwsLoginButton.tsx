import { Loader2, LogIn } from "lucide-react";
import { useEffect } from "react";
import type { AwsLoginStatus } from "@/bindings";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAws } from "@/stores/aws";
import { useEnvs } from "@/stores/envs";

/** Checks again this often while the app is open, so an expiring session shows up by itself. */
const CHECK_EVERY_MS = 5 * 60_000;

/** One empty list: a new `[]` per call would look like a change to the store and re-render forever. */
const NONE: AwsLoginStatus[] = [];

/**
 * "Log in to AWS", next to the environment picker: shown when an AWS profile that the active
 * environments read secrets with has no valid SSO session (PLAN.md M27). Its menu lists each
 * such profile with the environments and secrets that need it, since one environment can use
 * several profiles (account aliases, per-value profiles) and the global one others again.
 */
export function AwsLoginButton({ dir }: { dir: string }) {
  const envVersion = useEnvs((s) => s.version);
  const statuses = useAws((s) => (s.dir === dir ? s.statuses : NONE));
  const loggingIn = useAws((s) => s.loggingIn);

  // Check when the collection or its environments change, on focus and now and then.
  useEffect(() => {
    void useAws.getState().check(dir);
  }, [dir, envVersion]);
  useEffect(() => {
    const onFocus = () => void useAws.getState().checkIfStale(dir);
    window.addEventListener("focus", onFocus);
    const timer = setInterval(() => void useAws.getState().check(dir), CHECK_EVERY_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(timer);
    };
  }, [dir]);

  const needed = statuses.filter((s) => s.loginNeeded);
  if (needed.length === 0 && loggingIn === null) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="mr-1 h-7 text-warning hover:text-warning"
          title="An AWS login has expired: secrets from AWS can't be read"
        >
          {loggingIn ? <Loader2 className="animate-spin" /> : <LogIn />}
          {loggingIn ? "Waiting for the browser…" : "Log in to AWS"}
          {needed.length > 1 && <span className="text-xs">({needed.length})</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Opens the browser to log in (aws sso login).
        </DropdownMenuLabel>
        {needed.map((status) => (
          <DropdownMenuItem
            key={status.profile}
            disabled={loggingIn !== null}
            className="flex-col items-start gap-0.5"
            onSelect={() => void useAws.getState().logIn(status.profile)}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <LogIn className="size-3.5" /> Log in with {status.profile}
            </span>
            {status.uses.map((use) => (
              <span
                key={`${use.global}:${use.environment}`}
                className="text-xs break-all text-muted-foreground"
              >
                {use.global ? "Global" : "Collection"} env {use.environment}:{" "}
                {use.variables.join(", ")}
              </span>
            ))}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
