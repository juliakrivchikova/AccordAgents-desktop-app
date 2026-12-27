import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { toast } from "sonner";

import type { RepoFileOpenAction } from "../../../shared/types";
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
      openInPanel: () => undefined,
      pictures: { openAttachment: () => undefined, openFile: () => undefined }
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

// A file outside the workspace (the User's ~/.gemini config) opens in the side panel
// when panel is the default, asks once for unsupported kinds, and Ask every time never
// overwrites the setting.
test("file links and verified attachments follow Default file open destination uniformly", async () => {
  const originalWindow = (globalThis as any).window;
  const outside = (absolutePath: string) => async () => ({ path: absolutePath, absolutePath, insideWorkspace: false });
  const launched: string[] = [];
  const panelFiles: string[] = [];
  const shownPictures: string[] = [];
  (globalThis as any).window = {
    consensus: {
      inspectLocalFile: outside("/Users/u/.gemini/config/mcp_config.json"),
      resolveChatAttachmentPath: async ({ attachmentId }: { attachmentId: string }) => ({
        attachment: { id: attachmentId, filename: "address.md" },
        localPath: `/tmp/open-copies/${attachmentId}/address.md`
      }),
      openLocalFile: async (request: { path: string; action: string }) => {
        launched.push(`${request.action} ${request.path}`);
        return { action: request.action, absolutePath: request.path, lineNavigationSupported: true };
      }
    }
  };
  let hook!: Hook;
  let preference: RepoFileOpenAction | null = "panel";
  let renderer: ReturnType<typeof create> | undefined;
  const Probe = (): null => {
    hook = useChatLocalFileOpen({
      conversationId: "chat-1",
      repoFileOpenAction: preference,
      openInPanel: (ref) => { panelFiles.push(ref.absolutePath ?? ref.path); },
      openFileAttachmentInPanel: (target) => { panelFiles.push(target.path); },
      pictures: { openAttachment: (item) => { shownPictures.push(item.attachmentId); }, openFile: (path) => { shownPictures.push(path); } }
    });
    return null;
  };
  const clickLink = async (path: string) => {
    await act(async () => {
      hook.localFileLinkContext.requestOpenFile({ path });
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  };
  try {
    await act(async () => { renderer = create(<Probe />); });

    // 1. Panel default: outside-workspace supported file opens in panel without asking.
    await clickLink("~/.gemini/config/mcp_config.json");
    assert.deepEqual(panelFiles, ["/Users/u/.gemini/config/mcp_config.json"]);
    assert.equal(hook.chooserOpen, false);

    // 2. Panel default: unsupported file asks once instead of launching an OS app silently.
    (globalThis as any).window.consensus.inspectLocalFile = outside("/Users/u/report.xlsx");
    await clickLink("~/report.xlsx");
    assert.equal(hook.chooserOpen, true);
    assert.equal(hook.chooserFileRef?.panelCannotShow, true);
    assert.deepEqual(launched, []);

    // 3. Panel default: an attached file opens in the side panel, a picture over the window; unsupported attachment asks once.
    await act(async () => {
      await hook.requestOpenAttachment({ attachmentId: "f1", kind: "file", filename: "address.md" });
      await hook.requestOpenAttachment({ attachmentId: "i1", kind: "image", filename: "shot.png" });
    });
    assert.deepEqual(panelFiles, ["/Users/u/.gemini/config/mcp_config.json", "/tmp/open-copies/f1/address.md"]);
    (globalThis as any).window.consensus.inspectLocalFile = outside("/tmp/shot.png");
    await clickLink("/tmp/shot.png");
    assert.deepEqual(shownPictures, ["i1", "/tmp/shot.png"]);

    await act(async () => {
      await hook.requestOpenAttachment({ attachmentId: "f2", kind: "file", filename: "sheet.xlsx" });
    });
    assert.equal(hook.chooserOpen, true);
    assert.equal(hook.chooserFileRef?.panelCannotShow, true);

    // 4. Cursor default: clicking a side-panel attachment opens directly in Cursor (no consent dialog).
    preference = "cursor";
    await act(async () => { renderer?.update(<Probe />); });
    await act(async () => {
      hook.resetLocalFileChooser();
      await hook.requestOpenAttachment({ attachmentId: "f1", kind: "file", filename: "address.md" });
      await hook.requestOpenAttachment({ attachmentId: "i1", kind: "image", filename: "shot.png" });
    });
    assert.equal(hook.chooserOpen, false);
    assert.deepEqual(launched, [
      "cursor /tmp/open-copies/f1/address.md",
      "cursor /tmp/open-copies/i1/address.md"
    ]);

    // 5. Ask every time: opens chooser for attachments and runs the chosen action once.
    preference = null;
    await act(async () => { renderer?.update(<Probe />); });
    await act(async () => {
      await hook.requestOpenAttachment({ attachmentId: "i2", kind: "image", filename: "shot.png" });
    });
    assert.equal(hook.chooserOpen, false, "a picture is shown without asking");
    await act(async () => {
      await hook.requestOpenAttachment({ attachmentId: "f3", kind: "file", filename: "notes.md" });
    });
    assert.equal(hook.chooserOpen, true);
    await act(async () => {
      await hook.chooseLocalFileOpenAction("webstorm");
    });
    assert.equal(hook.chooserOpen, false);
    assert.equal(launched[launched.length - 1], "webstorm /tmp/open-copies/f3/address.md");
  } finally {
    await act(async () => { renderer?.unmount(); });
    (globalThis as any).window = originalWindow;
  }
});
