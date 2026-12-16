import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useEffectEvent, useState } from "react";

/**
 * Files or folders dragged from the OS onto the window. Calls `onDrop` with their paths and
 * returns whether something is being dragged over the window right now.
 *
 * Tauri handles OS drops itself (the HTML `drop` event has no file paths in a webview), so this
 * listens to the webview's drag-drop event: the whole window is the drop target. `accept` is
 * asked when a drag starts and on the drop; returning `false` ignores that drag.
 */
export function useFileDrop(onDrop: (paths: string[]) => void, accept: () => boolean = () => true) {
  const [dragging, setDragging] = useState(false);
  const onEvent = useEffectEvent(
    (event: { type: "enter" | "over" | "leave" } | { type: "drop"; paths: string[] }) => {
      if (event.type === "leave") setDragging(false);
      else if (event.type === "drop") {
        setDragging(false);
        if (accept()) onDrop(event.paths);
      } else if (event.type === "enter") setDragging(accept());
    },
  );

  useEffect(() => {
    let webview;
    try {
      webview = getCurrentWebview();
    } catch {
      return; // not running in Tauri (unit tests)
    }
    let stop: (() => void) | undefined;
    let unmounted = false;
    void webview
      .onDragDropEvent(({ payload }) => onEvent(payload))
      .then((unlisten) => {
        if (unmounted) unlisten();
        else stop = unlisten;
      });
    return () => {
      unmounted = true;
      stop?.();
    };
  }, []);

  return dragging;
}
