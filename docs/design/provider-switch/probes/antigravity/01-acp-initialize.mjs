// Step 0 / Antigravity: what `agy acp` declares in `initialize` (no session, no model call).
// Run: node 01-acp-initialize.mjs  (cwd: any temp folder)
import { mkdirSync } from "node:fs";
import { startAcp, initialize } from "./acpClient.mjs";

const work = "/tmp/provider-switch-step0/antigravity/acp-init";
mkdirSync(work, { recursive: true });
const acp = startAcp({ cwd: work });
try {
  const result = await initialize(acp);
  console.log(JSON.stringify(result, null, 2));
} finally {
  await acp.close();
}
