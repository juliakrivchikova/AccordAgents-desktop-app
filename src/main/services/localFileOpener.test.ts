import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { Conversation, FileEditorId } from "../../shared/types";
import type { EditorOpenRequest, EditorOpenResult, FileEditorLauncher } from "./fileEditors";
import { LocalFileOpenerService } from "./localFileOpener";

async function makeWorkspace(): Promise<{ repo: string; filePath: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "accord-local-opener-"));
  const repo = path.join(root, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  const filePath = path.join(repo, "src", "main.ts");
  await writeFile(filePath, "export {}\n", "utf8");
  return { repo, filePath, cleanup: () => rm(root, { recursive: true, force: true }) };
}

function conversation(repoPath: string): Conversation {
  return {
    id: "conversation-1",
    title: "Chat",
    kind: "chat",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    repoPath,
    messages: [],
    findings: [],
    metadata: {}
  };
}

function serviceWithDeps(options: {
  repoPath: string;
  editorResult: EditorOpenResult;
  editors?: FileEditorId[];
  openPathResult?: string;
}) {
  const openPaths: string[] = [];
  const revealedPaths: string[] = [];
  const editorRequests: Array<{ editorId: FileEditorId; request: EditorOpenRequest }> = [];
  const editorLauncher: FileEditorLauncher = {
    listAvailableTargets: async () => ({
      editors: options.editors ?? ["cursor", "webstorm"],
      revealLabel: "Reveal in Finder"
    }),
    openFile: async (editorId, request) => {
      editorRequests.push({ editorId, request });
      return options.editorResult;
    }
  };
  const service = new LocalFileOpenerService(
    {
      conversationRepoPath: async () => ({ repoPath: conversation(options.repoPath).repoPath })
    } as any,
    {} as any,
    {
      editorLauncher,
      shell: {
        openPath: async (filePath) => {
          openPaths.push(filePath);
          return options.openPathResult ?? "";
        },
        showItemInFolder: (filePath) => {
          revealedPaths.push(filePath);
        }
      }
    }
  );
  return { service, openPaths, revealedPaths, editorRequests };
}

test("openLocalFile opens explicit editor actions with line navigation support", async () => {
  const { repo, cleanup } = await makeWorkspace();
  try {
    const { service, openPaths, editorRequests } = serviceWithDeps({
      repoPath: repo,
      editorResult: { opened: true, lineNavigationSupported: true }
    });

    const result = await service.openLocalFile({
      conversationId: "conversation-1",
      path: "src/main.ts",
      line: 7,
      column: 2,
      action: "cursor"
    });

    assert.equal(result.action, "cursor");
    assert.equal(result.lineNavigationSupported, true);
    assert.deepEqual(openPaths, []);
    assert.equal(editorRequests.length, 1);
    assert.equal(editorRequests[0]?.editorId, "cursor");
    assert.equal(editorRequests[0]?.request.line, 7);
    assert.equal(editorRequests[0]?.request.column, 2);
  } finally {
    await cleanup();
  }
});

test("openLocalFile never falls back to default app when an editor launcher is missing", async () => {
  const { repo, cleanup } = await makeWorkspace();
  try {
    const { service, openPaths } = serviceWithDeps({
      repoPath: repo,
      editorResult: { opened: false, message: "WebStorm was not found on this computer." }
    });

    await assert.rejects(
      () => service.openLocalFile({
        conversationId: "conversation-1",
        path: "src/main.ts",
        action: "webstorm"
      }),
      /WebStorm was not found/
    );
    assert.deepEqual(openPaths, []);
  } finally {
    await cleanup();
  }
});

test("openLocalFile requires a valid action and rejects missing or unknown ones", async () => {
  const { repo, cleanup } = await makeWorkspace();
  try {
    const { service } = serviceWithDeps({
      repoPath: repo,
      editorResult: { opened: true, lineNavigationSupported: false }
    });

    await assert.rejects(
      () => service.openLocalFile({ conversationId: "conversation-1", path: "src/main.ts", action: undefined as any }),
      /Choose an app or file manager/
    );
    await assert.rejects(
      () => service.openLocalFile({ conversationId: "conversation-1", path: "src/main.ts", action: "panel" as any }),
      /Choose an app or file manager/
    );
  } finally {
    await cleanup();
  }
});

test("listAvailableTargets returns detected editors and OS reveal label", async () => {
  const { repo, cleanup } = await makeWorkspace();
  try {
    const { service } = serviceWithDeps({
      repoPath: repo,
      editors: ["cursor", "zed"],
      editorResult: { opened: true, lineNavigationSupported: true }
    });
    assert.deepEqual(await service.listAvailableTargets(), {
      editors: ["cursor", "zed"],
      revealLabel: "Reveal in Finder"
    });
  } finally {
    await cleanup();
  }
});
