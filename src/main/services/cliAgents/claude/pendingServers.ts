import type { AgentToolSurface } from "../../../../shared/agentToolSurface";
import { asRecord, stringField } from "../runs/records";
import type { ClaudeToolActivityContext } from "../../cliToolActivity";
import { claudeHasPendingServers, claudeToolSurfaceNow } from "./replies";
import type { ClaudeWarmControlAsk } from "./types";

/** Waits between two looks at servers still connecting. A server that takes
 *  longer is told by the next turn's `system/init`. */
const LOOKS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const ANSWER_TIMEOUT_MS = 5_000;

/** `system/init` comes before slow MCP servers have connected, and the CLI
 *  says nothing when they do: asked with `mcp_status` until none is pending,
 *  so the turn's report does not keep "pending" for good. Call it after each
 *  line of the CLI; it starts once per `system/init` that needs it. */
export function followClaudePendingServers(toolContext: ClaudeToolActivityContext, ask: ClaudeWarmControlAsk, alive: () => boolean): () => void {
  let followed: AgentToolSurface | undefined;
  const follow = async (): Promise<void> => {
    for (const wait of LOOKS_MS) {
      await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref(); });
      if (!alive() || toolContext.toolSurface !== followed) return;
      const response = await ask({ subtype: "mcp_status" }, ANSWER_TIMEOUT_MS);
      const answer = response && stringField(response, "subtype") === "success" ? asRecord(response.response) : undefined;
      if (toolContext.toolSurface !== followed || !followed) return;
      if (answer) followed = toolContext.toolSurface = claudeToolSurfaceNow(followed, answer);
      if (!claudeHasPendingServers(followed)) return;
    }
  };
  return () => {
    if (toolContext.toolSurface === followed || !claudeHasPendingServers(toolContext.toolSurface)) return;
    followed = toolContext.toolSurface;
    void follow();
  };
}
