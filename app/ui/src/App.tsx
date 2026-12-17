import { useEffect } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppShell } from "@/components/workspace/AppShell";
import { StartScreen } from "@/components/workspace/StartScreen";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import { CloneDialog } from "@/components/workspace/CloneDialog";
import { UpdateDialog } from "@/components/update/UpdateDialog";
import { commands, events } from "@/bindings";
import { runBeforeQuit } from "@/lib/beforeQuit";
import { applyAppearance, applyTheme } from "@/lib/theme";
import { useUpdate } from "@/stores/update";
import { useWorkspace } from "@/stores/workspace";

export default function App() {
  const hasWorkspace = useWorkspace((s) => s.workspace !== null);
  const reopening = useWorkspace((s) => s.reopening);
  const start = useWorkspace((s) => s.start);
  const preferences = useWorkspace((s) => s.settings?.preferences);
  const theme = preferences?.theme ?? "system";

  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    if (preferences) applyAppearance(preferences);
  }, [preferences]);
  useEffect(() => {
    void start();
  }, [start]);
  // Closing the window or quitting: save what must survive the restart first, then quit.
  useEffect(() => {
    const unlisten = events.quitRequested.listen(async () => {
      await runBeforeQuit();
      await commands.quitApp();
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);
  // Rust decides whether the check is due (switched on, once a day, not in dev builds).
  useEffect(() => {
    void useUpdate.getState().checkOnStart();
  }, []);

  return (
    <TooltipProvider>
      {/* Nothing while the last workspace opens again, so the start screen doesn't flash. */}
      {hasWorkspace ? <AppShell /> : !reopening && <StartScreen />}
      <SettingsDialog />
      {/* Here, not in the start screen: cloning can open a workspace, which replaces it. */}
      <CloneDialog />
      <UpdateDialog />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  );
}
