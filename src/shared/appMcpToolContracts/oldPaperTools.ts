import { ARTIFACT_DRAFT_TOOLS } from "./artifactDraftTools";
import { ARTIFACT_TOOLS } from "./artifactTools";
import { APP_ARTIFACT_REQUEST_SIGNATURE_TOOL, APP_ARTIFACT_SET_SIGNABLE_TOOL } from "./toolNames";
import type { AppMcpToolContract } from "./types";

/**
 * The tools for papers were called app_artifact_* and app_artifact_draft_*
 * until the User had them named after what people read (2027-01-01). A session
 * from before has the old names in its conversation, and a CLI refuses to call
 * a tool it was not given, so there they are listed too, without a word on how
 * to use them: a session that began since does not pay for them. A call by an
 * old name is taken from anyone.
 */
const oldNameOf = (name: string): string => name.replace(/^app_paper_proposal_/, "app_artifact_draft_").replace(/^app_paper_/, "app_artifact_");

/** Those that came since. */
const NEVER_RENAMED: readonly string[] = [APP_ARTIFACT_REQUEST_SIGNATURE_TOOL, APP_ARTIFACT_SET_SIGNABLE_TOOL];
const PAPER_TOOLS: readonly AppMcpToolContract[] = [...ARTIFACT_TOOLS, ...ARTIFACT_DRAFT_TOOLS].filter(({ name }) => !NEVER_RENAMED.includes(name));

export const OLD_PAPER_TOOLS: readonly AppMcpToolContract[] = PAPER_TOOLS.map(({ name, policyOrder, effect, desktop: { title, annotations } }) => ({
  name: oldNameOf(name),
  // After all the others.
  policyOrder: 1000 + policyOrder,
  effect,
  capability: "papers.old-names",
  desktop: {
    title,
    description: `The old name of ${name}: call that one.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    ...(annotations ? { annotations } : {})
  }
}));

const nowByOldName = new Map(PAPER_TOOLS.map(({ name }) => [oldNameOf(name), name]));

/** The name of today for a tool called by an old one; any other name as it is. */
export const toolNameNow = (name: string): string => nowByOldName.get(name) ?? name;
