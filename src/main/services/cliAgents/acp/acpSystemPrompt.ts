import { asRecord, stringField } from "../runs/records";

/**
 * How an ACP agent takes a member's instructions when its session is made,
 * in this order (the User, 2026-12-06): ACP's own `systemPrompt`, declared in
 * `agentCapabilities.sessionCapabilities`; else the agent's own field
 * (Antigravity declares `_meta.antigravity.systemPrompt.append`; Grok
 * declares nothing, but takes `_meta.rules` on session/new: Grok Build
 * 1.0.104 answered from it, checked 2026-12-06); else none, and the first
 * message carries them. Both agents keep them with the session: a resume
 * that gives them again adds a second copy (Antigravity 1.5.25) or is
 * ignored (Grok), so they go with session/new only.
 */
export type AcpSystemPromptWay = "acp" | "antigravity" | "grok-rules";

/** The oldest Grok Build checked to take `_meta.rules` on session/new. */
const GROK_RULES_SINCE = [1, 0, 104];

/** The way an agent takes instructions, from its answer to initialize. */
export function acpSystemPromptWay(initialized: Record<string, unknown> | undefined, agent: "antigravity" | "grok"): AcpSystemPromptWay | undefined {
  const capabilities = asRecord(initialized?.agentCapabilities);
  if (asRecord(asRecord(capabilities?.sessionCapabilities)?.systemPrompt)) return "acp";
  if (agent === "antigravity") {
    return asRecord(asRecord(asRecord(capabilities?._meta)?.antigravity)?.systemPrompt)?.append === true ? "antigravity" : undefined;
  }
  const version = stringField(asRecord(initialized?._meta) ?? {}, "agentVersion");
  return version && versionAtLeast(version, GROK_RULES_SINCE) ? "grok-rules" : undefined;
}

/** What session/new adds for the instructions: params, and its `_meta`. */
export interface AcpSessionInstructions {
  params: Record<string, unknown>;
  meta: Record<string, unknown>;
}

export function acpSystemPromptParams(way: AcpSystemPromptWay, instructions: string): AcpSessionInstructions {
  if (way === "acp") return { params: { systemPrompt: { mode: "append", content: [{ type: "text", text: instructions }] } }, meta: {} };
  if (way === "antigravity") return { params: {}, meta: { antigravity: { systemPrompt: { append: instructions } } } };
  return { params: {}, meta: { rules: instructions } };
}

/** The agent refused session/new's params (JSON-RPC -32602): asked again
 *  without the instructions, which then go with the first message. */
export function acpInvalidParams(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === -32602;
}

/** A new session, given the member's instructions when the CLI takes them:
 *  one that refuses them as params is made again without (they go with
 *  the first message; the User, 2026-12-06). */
export async function newSessionWithInstructions<T>(
  open: (given?: AcpSessionInstructions) => Promise<T>,
  way: AcpSystemPromptWay | undefined,
  instructions: string | undefined,
  refused: (error: unknown) => void
): Promise<{ opened: T; took: boolean }> {
  if (!way || !instructions?.trim()) return { opened: await open(), took: false };
  try {
    return { opened: await open(acpSystemPromptParams(way, instructions)), took: true };
  } catch (error) {
    if (!acpInvalidParams(error)) throw error;
    refused(error);
    return { opened: await open(), took: false };
  }
}

function versionAtLeast(version: string, least: number[]): boolean {
  const parts = version.split(/[.+-]/).slice(0, least.length).map((part) => Number(part));
  if (parts.length < least.length || parts.some((part) => !Number.isInteger(part))) return false;
  for (let index = 0; index < least.length; index += 1) {
    if (parts[index] !== least[index]) return parts[index] > least[index];
  }
  return true;
}
