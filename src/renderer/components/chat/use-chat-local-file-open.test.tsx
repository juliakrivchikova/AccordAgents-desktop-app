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

// A file outside the workspace (the User's ~/.gemini config) asked "how to
// open" on every click although the side panel was her default (2026-12-04).
test("with the side panel as default, a file outside the workspace opens there without asking", async () => {
  const originalWindow = (globalThis as any).window;
  const outside = (absolutePath: string) => async () => ({ path: absolutePath, absolutePath, insideWorkspace: false });
  const launched: string[] = [];
  const panel: string[] = [];
  const saved: Array<string | null> = [];
  (globalThis as any).window = {
    consensus: {
      inspectLocalFile: outside("/Users/u/.gemini/config/mcp_config.json"),
      openLocalFile: async (request: { path: string; action: string }) => { launched.push(`${request.action} ${request.path}`); return { action: request.action }; }
    }
  };
  let hook!: Hook;
  let preference: "panel" | "open" | null = "panel";
  let renderer: ReturnType<typeof create> | undefined;
  const Probe = (): null => {
    hook = useChatLocalFileOpen({
      conversationId: "chat-1",
      repoFileOpenAction: preference,
      repoFileExternalOpenAction: "open",
      setRepoFileOpenPreference: async (action) => { saved.push(action); },
      setRepoFileExternalOpenPreference: async () => undefined,
      openInPanel: (ref) => { panel.push(ref.absolutePath ?? ref.path); }
    });
    return null;
  };
  const click = async (path: string) => {
    await act(async () => {
      hook.localFileLinkContext.requestOpenFile({ path });
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  };
  try {
    await act(async () => { renderer = create(<Probe />); });

    await click("~/.gemini/config/mcp_config.json");
    assert.deepEqual(panel, ["/Users/u/.gemini/config/mcp_config.json"]);
    assert.equal(hook.chooserOpen, false);

    // A kind the panel cannot show still asks before an app opens a file outside.
    (globalThis as any).window.consensus.inspectLocalFile = outside("/Users/u/report.xlsx");
    await click("~/report.xlsx");
    assert.equal(hook.chooserOpen, true);
    assert.deepEqual(launched, []);

    // No default yet: viewing it in the panel becomes the default.
    preference = null;
    (globalThis as any).window.consensus.inspectLocalFile = outside("/Users/u/notes.md");
    await act(async () => { renderer?.update(<Probe />); });
    await click("~/notes.md");
    assert.equal(hook.chooserFileRef?.panelChoiceKept, true);
    await act(async () => { await hook.chooseLocalFileOpenAction("panel"); });
    assert.deepEqual(saved, ["panel"]);

    // Another default the User chose is not replaced by a one-off panel view.
    preference = "open";
    await act(async () => { renderer?.update(<Probe />); });
    await click("~/notes.md");
    await act(async () => { await hook.chooseLocalFileOpenAction("panel"); });
    assert.deepEqual(saved, ["panel"]);
    assert.deepEqual(panel, ["/Users/u/.gemini/config/mcp_config.json", "/Users/u/notes.md", "/Users/u/notes.md"]);
  } finally {
    await act(async () => { renderer?.unmount(); });
    (globalThis as any).window = originalWindow;
  }
});
