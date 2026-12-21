import type { ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

/**
 * Renders `element` into `dom` (a CodeMirror tooltip) right away, so CodeMirror measures the
 * finished content when it positions the tooltip. Returns the cleanup for the tooltip's
 * `destroy`.
 */
export function mountInTooltip(dom: HTMLElement, element: ReactElement): () => void {
  const root = createRoot(dom);
  flushSync(() => root.render(element));
  // Unmounting while React may be rendering (CodeMirror destroys tooltips during its own
  // updates, which can run inside a React event) logs a warning; a microtask later is safe.
  return () => queueMicrotask(() => root.unmount());
}
