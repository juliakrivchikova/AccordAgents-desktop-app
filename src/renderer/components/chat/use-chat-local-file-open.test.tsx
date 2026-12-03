import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { toast } from "sonner";

import { useChatLocalFileOpen } from "./use-chat-local-file-open";

type Hook = ReturnType<typeof useChatLocalFileOpen>;

// A refused open shows the main process's own sentence, not Electron's
// "Error invoking remote method '…': Error: " wrapper around it.
test("a refused file link shows only the reason, for the click and for an explicit open", async () => {
  const errors: string[] = [];
  const originalError = toast.error;
  const originalWindow = (globalThis as any).window;
  toast.error = ((message: unknown) => { errors.push(String(message)); return 0; }) as typeof toast.error;
  (globalThis as any).window = {
    consensus: {
      inspectLocalFile: async () => { throw new Error("Error invoking remote method 'app:inspect-local-file': Error: That file no longer exists."); },
      openLocalFile: async () => { throw new Error("Error invoking remote method 'app:open-local-file': Error: Could not open the file with the default app: denied"); }
    }
  };
  let hook!: Hook;
  let renderer: ReturnType<typeof create> | undefined;
  const Probe = (): null => {
    hook = useChatLocalFileOpen({
      conversationId: "chat-1",
      repoFileOpenAction: "panel",
      repoFileExternalOpenAction: "open",
      setRepoFileOpenPreference: async () => undefined,
      setRepoFileExternalOpenPreference: async () => undefined,
      openInPanel: () => undefined
    });
    return null;
  };
  try {
    await act(async () => { renderer = create(<Probe />); });
    await act(async () => {
      hook.localFileLinkContext.requestOpenFile({ path: "~/.gemini/config/mcp_config.json" });
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await act(async () => { await hook.openFileOutside({ path: "/tmp/a.json" }, "open"); });
    (globalThis as any).window.consensus.openLocalFile = async () => { throw undefined; };
    await act(async () => { await hook.openFileOutside({ path: "/tmp/a.json" }, "open"); });
    assert.deepEqual(errors, [
      "That file no longer exists.",
      "Could not open the file with the default app: denied",
      "Could not open the file."
    ]);
  } finally {
    act(() => renderer?.unmount());
    toast.error = originalError;
    (globalThis as any).window = originalWindow;
  }
});
