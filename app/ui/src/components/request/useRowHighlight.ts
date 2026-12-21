import { useEffect, useRef } from "react";
import { useUi } from "@/stores/ui";

/** A highlight older than this is not shown again when its table mounts later. */
const FRESH_MS = 2000;

/**
 * "Go to" a variable (PLAN.md M27): when the UI store asks to highlight `name` in the table
 * with `key` (see `editorKey`), the row at that position among `names` scrolls into view and
 * flashes. Put the returned ref on an element around the table.
 *
 * The table may mount only after the request (its tab opens first), so the effect also runs on
 * mount, but only for a fresh request: switching back to the tab later doesn't flash again.
 */
export function useRowHighlight(key: string | undefined, names: string[]) {
  const containerRef = useRef<HTMLDivElement>(null);
  const highlight = useUi((s) => (key && s.highlight?.key === key ? s.highlight : null));
  const index = highlight ? names.findIndex((n) => n.trim() === highlight.name) : -1;

  useEffect(() => {
    if (!highlight || index < 0 || Date.now() - highlight.at > FRESH_MS) return;
    const row = containerRef.current?.querySelectorAll<HTMLElement>("tbody > tr")[index];
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    // Restarts the animation if the row is still flashing from the last time.
    row.classList.remove("row-flash");
    void row.offsetWidth;
    row.classList.add("row-flash");
    // `index` is left out on purpose: only a new request (`at`) flashes, not a moved row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight?.at]);

  return containerRef;
}
