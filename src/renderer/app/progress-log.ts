import type { AgentRunProgress, ReviewProgress } from "../../shared/types";

/** How many progress items the window keeps (the newest). */
export const PROGRESS_LOG_LIMIT = 500;

type ReplyBody = "activityEvents" | "partialContent" | "plan";
const REPLY_BODIES: readonly ReplyBody[] = ["activityEvents", "partialContent", "plan"];
const RUN_ENDS: ReadonlySet<ReviewProgress["phase"]> = new Set(["done", "cancelled", "error"]);

/** The live reply an item is about: its message, or else its run and member,
 *  as the views that read the log key it (chat-conversation-progress.ts). */
function liveReplyKey(item: ReviewProgress): string | undefined {
  const agent = item.agentProgress;
  if (!agent) return undefined;
  if (agent.messageId) return `message:${agent.messageId}`;
  return `run:${item.runId}:${agent.participantId || agent.participantLabel || item.participantLabel || ""}`;
}

function withoutBodies(item: ReviewProgress, bodies: readonly ReplyBody[]): ReviewProgress {
  const agent = item.agentProgress;
  if (!agent || !bodies.some((body) => body in agent)) return item;
  const kept: Partial<AgentRunProgress> = { ...agent };
  for (const body of bodies) delete kept[body];
  return { ...item, agentProgress: kept as AgentRunProgress };
}

function dropBodies(log: ReviewProgress[], bodies: readonly ReplyBody[], matches: (item: ReviewProgress) => boolean): void {
  for (let index = 0; index < log.length; index += 1) {
    if (matches(log[index])) log[index] = withoutBodies(log[index], bodies);
  }
}

/**
 * Adds a progress item to the window's log, keeping the newest
 * PROGRESS_LOG_LIMIT.
 *
 * A member's live progress carries its whole reply so far: every step it
 * took (up to 500) and all its text. Kept whole, a long turn filled the log
 * with hundreds of copies of the same steps, so items the views no longer
 * read give theirs up:
 * - a reply shown at its message (liveMessageProgressById) is read only from
 *   its newest item, so a newer running item takes both from the older ones;
 * - a reply without a message (chatThinkingRows) falls back to an older
 *   item's steps when the newer has none, so only what the newer carries is
 *   taken;
 * - nothing of a reply is read once it finished or its run ended.
 */
export function appendProgress(log: ReviewProgress[], item: ReviewProgress): void {
  if (RUN_ENDS.has(item.phase)) {
    dropBodies(log, REPLY_BODIES, (earlier) => earlier.runId === item.runId);
  }
  const key = liveReplyKey(item);
  const agent = item.agentProgress;
  let nextItem = item;
  if (key && agent) {
    let carriedPlan: AgentRunProgress["plan"];
    if (agent.state !== "finished" && !("plan" in agent)) {
      for (let index = log.length - 1; index >= 0; index -= 1) {
        const earlier = log[index];
        if (liveReplyKey(earlier) === key && earlier.agentProgress && "plan" in earlier.agentProgress) {
          carriedPlan = earlier.agentProgress.plan;
          break;
        }
      }
      if (carriedPlan !== undefined) {
        nextItem = { ...item, agentProgress: { ...agent, plan: carriedPlan } };
      }
    }
    const replaced = agent.state === "finished"
      ? REPLY_BODIES
      : agent.messageId
        ? REPLY_BODIES.filter((body) => body !== "plan" || body in agent || carriedPlan !== undefined)
        : REPLY_BODIES.filter((body) => body in agent || (body === "plan" && carriedPlan !== undefined));
    if (replaced.length > 0) dropBodies(log, replaced, (earlier) => liveReplyKey(earlier) === key);
  }
  log.push(nextItem);
  if (log.length > PROGRESS_LOG_LIMIT) {
    log.splice(0, log.length - PROGRESS_LOG_LIMIT);
  }
}
