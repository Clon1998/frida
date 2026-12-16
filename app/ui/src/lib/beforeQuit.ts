/**
 * Work that must finish before the app quits (PLAN.md M23), e.g. saving open tabs and unsaved
 * edits that are otherwise saved shortly after a change. Rust asks for it when the window is
 * closed or the app quits (`quit-requested`), and quits once {@link runBeforeQuit} is done.
 */
const tasks = new Set<() => Promise<unknown>>();

/** Registers `task`; returns a function that removes it again. */
export function beforeQuit(task: () => Promise<unknown>) {
  tasks.add(task);
  return () => {
    tasks.delete(task);
  };
}

/** Runs every registered task. A task that fails doesn't keep the others from running. */
export async function runBeforeQuit() {
  await Promise.allSettled([...tasks].map((task) => task()));
}
