import type { AgentContextUsage, ParticipantConfig } from "../../../../shared/types";
import { buildAgentContextUsage, contextWindowForModel } from "../../../../shared/agentContext";
import type { CliContextReading } from "../../cliContextUsage";
import { asRecord, stringField } from "../runs/records";

/** The member's context from one Codex reading, against the window
 *  Codex reported (its model's entry in the map when it did not). */
export function codexContextUsage(reading: CliContextReading | undefined, participant: ParticipantConfig): AgentContextUsage | undefined {
  if (!reading) {
    return undefined;
  }
  return buildAgentContextUsage({
    usedTokens: reading.usedTokens,
    contextWindowTokens: reading.contextWindowTokens ?? contextWindowForModel(participant.kind, participant.model),
    source: "codex-cli",
    model: participant.model,
    windowFromCli: reading.contextWindowTokens !== undefined
  });
}

export function textFromAssistantMessageItem(item: Record<string, unknown>): string | undefined {
  const itemType = stringField(item, "type");
  const role = stringField(item, "role");
  if (itemType !== "message" && itemType !== "assistant_message" && itemType !== "agent_message" && role !== "assistant") {
    return undefined;
  }
  if (role && role !== "assistant") {
    return undefined;
  }

  const directText = stringField(item, "message") ?? stringField(item, "text") ?? stringField(item, "output_text");
  if (directText?.trim()) {
    return directText.trim();
  }

  const content = item.content;
  if (typeof content === "string") {
    return content.trim() || undefined;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }

  const texts = content
    .map((block) => {
      if (typeof block === "string") {
        return block;
      }
      const blockRecord = asRecord(block);
      if (!blockRecord) {
        return "";
      }
      return stringField(blockRecord, "text") ?? stringField(blockRecord, "output_text") ?? "";
    })
    .filter((text) => text.trim());

  return texts.length ? texts.join("\n").trim() : undefined;
}
