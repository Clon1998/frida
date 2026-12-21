import { toast } from "sonner";
import { create } from "zustand";
import { type AwsLoginStatus, commands } from "@/bindings";
import { setAwsLoginAction, toApiError, unwrap } from "@/lib/api";

/** Checks again on window focus only when the last check is older than this. */
const RECHECK_AFTER_MS = 60_000;

interface AwsState {
  /** The collection the statuses were checked for. */
  dir: string | null;
  /** The AWS profiles the active environments use, with their login state (PLAN.md M27). */
  statuses: AwsLoginStatus[];
  /** When the last check finished (`Date.now()`), 0 before the first. */
  checkedAt: number;
  /** The profile whose `aws sso login` is running (the browser is open). */
  loggingIn: string | null;
  /** Checks the logins of the profiles the active environments of `dir` use. */
  check: (dir: string) => Promise<void>;
  /** {@link check} again, unless the last one is recent. */
  checkIfStale: (dir: string) => Promise<void>;
  /** A send or a test just found `profile`'s session expired. */
  markLoginNeeded: (profile: string) => void;
  /**
   * Runs `aws sso login` for `profile` (the browser opens; resolves once confirmed there).
   * Returns whether it worked; errors are shown as a toast.
   */
  logIn: (profile: string) => Promise<boolean>;
}

export const useAws = create<AwsState>((set, get) => ({
  dir: null,
  statuses: [],
  checkedAt: 0,
  loggingIn: null,

  check: async (dir) => {
    const result = await commands.awsLoginStatus(dir);
    // A failed check (e.g. no workspace yet) keeps what was known.
    if (result.status === "ok") set({ dir, statuses: result.data, checkedAt: Date.now() });
  },

  checkIfStale: async (dir) => {
    const { dir: checked, checkedAt } = get();
    if (checked === dir && Date.now() - checkedAt < RECHECK_AFTER_MS) return;
    await get().check(dir);
  },

  markLoginNeeded: (profile) =>
    set((s) => ({
      statuses: s.statuses.some((st) => st.profile === profile)
        ? s.statuses.map((st) => (st.profile === profile ? { ...st, loginNeeded: true } : st))
        : [...s.statuses, { profile, loginNeeded: true, uses: [] }],
    })),

  logIn: async (profile) => {
    set({ loggingIn: profile });
    try {
      await unwrap(commands.awsSsoLogin(profile));
      toast.success(`Logged in with profile ${profile}`);
      set((s) => ({
        statuses: s.statuses.map((st) =>
          st.profile === profile ? { ...st, loginNeeded: false } : st,
        ),
      }));
      return true;
    } catch (e) {
      const error = toApiError(e);
      toast.error(error.message, { description: error.hint ?? undefined });
      return false;
    } finally {
      set({ loggingIn: null });
    }
  },
}));

// Error toasts about an expired session get a "Log in" button (see `showError`).
setAwsLoginAction((profile) => {
  useAws.getState().markLoginNeeded(profile);
  void useAws.getState().logIn(profile);
});
