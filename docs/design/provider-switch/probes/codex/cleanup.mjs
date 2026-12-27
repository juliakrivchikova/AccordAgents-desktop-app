// Deletes, through Codex's own `thread/delete`, exactly the threads the probes created
// (created-threads.json), and checks that their rollout files are gone. Other threads are
// never touched.
import fs from "node:fs";
import { startAppServer, initialize, probeConfigArgs } from "./appserver.mjs";
import { CREATED_THREADS_FILE, USER_MCP_SERVERS, workDir } from "./harness.mjs";
import { findRollout } from "./export-rollout.mjs";

const created = fs.existsSync(CREATED_THREADS_FILE) ? JSON.parse(fs.readFileSync(CREATED_THREADS_FILE, "utf8")) : [];
const server = startAppServer({ configArgs: probeConfigArgs({ mcpServers: USER_MCP_SERVERS }), cwd: workDir("empty-cwd") });
const results = [];
try {
  await initialize(server);
  for (const { threadId, purpose } of created) {
    let outcome;
    try {
      await server.request("thread/delete", { threadId });
      outcome = "deleted";
    } catch (error) {
      outcome = `delete failed: ${error.message}`;
    }
    let fileLeft;
    try {
      fileLeft = Boolean(findRollout(threadId));
    } catch {
      fileLeft = false;
    }
    results.push({ threadId, purpose, outcome, fileLeft });
  }
} finally {
  await server.close();
}
console.log(JSON.stringify(results, null, 2));
if (results.every((result) => !result.fileLeft)) fs.writeFileSync(CREATED_THREADS_FILE, "[]");
