import type { AgentToolSurface } from "../../../../shared/agentToolSurface";
import { asRecord, stringField } from "../runs/records";
import type { ClaudeToolActivityContext } from "../../cliToolActivity";
import { claudeHasPendingServers, claudeToolSurfaceNow } from "./replies";
import type { ClaudeWarmControlAsk } from "./types";

/** Waits between two looks at servers still connecting: past the 30 s the CLI
 *  gives one and its second try. A server that takes longer is told by the next
 *  turn's `system/init`. */
const LOOKS_MS = [1_000, 2_000, 4_000, 8_000, 17_000, 30_000];
const ANSWER_TIMEOUT_MS = 5_000;

/** `system/init` comes before slow MCP servers have connected, and the CLI
 *  says nothing when they do: asked with `mcp_status` until none is pending,
 *  so the turn's report does not keep "pending" for good. Call it after each
 *  line of the CLI; it starts once per `system/init` that needs it, and ends
 *  with the next one, whose report is another object. */
export function followClaudePendingServers(
  toolContext: ClaudeToolActivityContext,
  ask: ClaudeWarmControlAsk,
  alive: () => boolean,
  onChange?: (surface: AgentToolSurface) => void
): () => void {
  let followed: AgentToolSurface | undefined;
  const follow = async (surface: AgentToolSurface): Promise<void> => {
    for (const wait of LOOKS_MS) {
      await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref(); });
      if (!alive() || toolContext.toolSurface !== surface) return;
      const response = await ask({ subtype: "mcp_status" }, ANSWER_TIMEOUT_MS);
      const answer = response && stringField(response, "subtype") === "success" ? asRecord(response.response) : undefined;
      if (toolContext.toolSurface !== surface) return;
      if (!answer) continue;
      const before = JSON.stringify(surface.mcpServers);
      // In place: a reply that ended a moment ago holds this very report, and its turn has yet to save it.
      Object.assign(surface, claudeToolSurfaceNow(surface, answer));
      if (JSON.stringify(surface.mcpServers) !== before) onChange?.(surface);
      if (!claudeHasPendingServers(surface)) return;
    }
  };
  return () => {
    const surface = toolContext.toolSurface;
    if (!surface || surface === followed || !claudeHasPendingServers(surface)) return;
    followed = surface;
    void follow(surface);
  };
}
