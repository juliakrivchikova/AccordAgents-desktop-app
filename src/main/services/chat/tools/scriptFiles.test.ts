import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SCRIPT_MAX_FILES_BYTES } from "../../../../shared/scripts";
import { withScriptFilesRead } from "./scriptFiles";

test("a scheduled task's code is taken from the file the member names, as it is at that moment", async (t) => {
  const repo = await mkdtemp(path.join(tmpdir(), "accord-script-files-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await mkdir(path.join(repo, "tools"));
  await writeFile(path.join(repo, "tools", "watch.mjs"), "console.log('жду');\n");
  const request = { op: "create", files: [{ path: "watch.mjs", fromFile: "tools/watch.mjs" }, { path: "lib.mjs", content: "export {};" }] };
  assert.deepEqual(await withScriptFilesRead(request, repo), {
    op: "create", files: [{ path: "watch.mjs", content: "console.log('жду');\n" }, { path: "lib.mjs", content: "export {};" }]
  });
  assert.deepEqual(await withScriptFilesRead({ files: [{ path: "a.mjs", fromFile: path.join(repo, "tools", "watch.mjs") }] }, undefined),
    { files: [{ path: "a.mjs", content: "console.log('жду');\n" }] }, "the temporary folder, by its absolute path");
  const asText = { op: "create", files: [{ path: "a.mjs", content: "1" }] };
  assert.equal(await withScriptFilesRead(asText, repo), asText, "code sent as text is left as it is");

  const refused = async (file: Record<string, unknown>, reason: RegExp) => {
    await assert.rejects(withScriptFilesRead({ files: [{ path: "a.mjs", ...file }] }, repo), reason, JSON.stringify(file));
  };
  await refused({ fromFile: "tools/watch.mjs", content: "1" }, /not both/);
  await refused({ fromFile: " " }, /names the file/);
  await refused({ fromFile: "tools/none.mjs" }, /There is no file/);
  await refused({ fromFile: "tools" }, /cannot be read|not a regular file/);
  await refused({ fromFile: homedir() }, /project folder or the temporary folder/);
  await symlink("/etc/hosts", path.join(repo, "hosts"));
  await refused({ fromFile: "hosts" }, /project folder or the temporary folder/);
  await link(path.join(repo, "tools", "watch.mjs"), path.join(repo, "twice.mjs"));
  await refused({ fromFile: "twice.mjs" }, /hard link/);
  await writeFile(path.join(repo, "binary"), Buffer.from([0xff, 0xfe, 0x00]));
  await refused({ fromFile: "binary" }, /not a UTF-8 text file/);
  await writeFile(path.join(repo, "large.mjs"), "x".repeat(SCRIPT_MAX_FILES_BYTES + 1));
  await refused({ fromFile: "large.mjs" }, /total at most/);
});
