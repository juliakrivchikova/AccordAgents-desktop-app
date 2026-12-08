import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { chatAppFilePath, isChatAppFile, isChatMemberFile } from "./chatFolder";

test("the app's files in a chat folder are only the listed ones; anything else there is a member's", () => {
  assert.equal(isChatAppFile("history.md"), true);
  assert.equal(isChatAppFile("history.json"), true);
  assert.equal(isChatAppFile("attachments/abc.png"), true);
  assert.equal(isChatAppFile("attachments"), false);
  assert.equal(isChatAppFile("notes.md"), false);
  assert.equal(isChatAppFile("drafts/history.md"), false);

  assert.equal(isChatMemberFile(path.join("chats", "c1", "notes.md")), true);
  assert.equal(isChatMemberFile(path.join("chats", "c1", "drafts", "plan.md")), true);
  assert.equal(isChatMemberFile(path.join("chats", "c1", "history.md")), false);
  assert.equal(isChatMemberFile(path.join("chats", "c1", "attachments", "a.txt")), false);
  assert.equal(isChatMemberFile(path.join("chats", "notes.md")), false, "not inside a chat's folder");
  assert.equal(isChatMemberFile("settings.json"), false);
  assert.equal(isChatMemberFile(path.join("chats", "c1", "..", "..", "settings.json")), false);

  assert.equal(chatAppFilePath("/data", "c1", "history.md"), path.join("/data", "chats", "c1", "history.md"));
  assert.throws(() => chatAppFilePath("/data", "c1", "summary.md"), /CHAT_FOLDER_APP_FILES/);
});

/** The repository's src folder, from this test's compiled place in dist. */
function sourceRoot(): string {
  let dir = __dirname;
  while (!existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("The repository root was not found.");
    dir = parent;
  }
  return path.join(dir, "src");
}

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  }));
  return files.flat();
}

test("only chatFolder.ts builds a path into a chat folder, so every app file there is on its list", async () => {
  const root = sourceRoot();
  const offenders: string[] = [];
  for (const file of await sourceFiles(path.join(root, "main"))) {
    if (file.endsWith(path.join("chat", "store", "chatFolder.ts"))) continue;
    const text = await readFile(file, "utf8");
    // `"chats"` as a path segment, or a file joined onto a chat folder's path.
    if (/["'`]chats["'`]\s*[,)]/.test(text) || /path\.join\(\s*chatFolderPath\(/.test(text)) {
      offenders.push(path.relative(root, file));
    }
  }
  assert.deepEqual(offenders, [], "Build chat-folder paths with chatFolderPath/chatAppFilePath and list app files in CHAT_FOLDER_APP_FILES.");
});
