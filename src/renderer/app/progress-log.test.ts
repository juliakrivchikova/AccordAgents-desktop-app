import assert from "node:assert/strict";
import test from "node:test";

import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { TURN_COMPACTION_ITEM_PREFIX } from "../../shared/chatRosterStatus";
import type { ChatAgentActivityEvent, ReviewProgress } from "../../shared/types";
import { chatThinkingRows, liveMessageProgressById } from "../components/chat/chat-conversation-progress";
import { PROGRESS_LOG_LIMIT, appendProgress } from "./progress-log";
import {
  clearProgressStore,
  flushProgressStoreNow,
  getMessageLiveProgress,
  getProgressForRuns,
  getProgressLog,
  recordProgress,
  subscribeMessageProgress,
  subscribeNonMessageRunProgress,
  subscribeRestartingMembers,
  subscribeRunProgress
} from "./progress-store";
import { useMembersCompactingInTurn, useMessageLiveProgress, useMessagesLiveProgress } from "./use-progress-store";

function step(runId: string, sequence: number): ChatAgentActivityEvent {
  return {
    id: `${runId}:activity:${sequence}`,
    sequence,
    kind: "tool",
    label: `Ran echo step ${sequence}`,
    detail: `step ${sequence} output`,
    createdAt: new Date(Date.UTC(2026, 11, 1, 6, 0, sequence)).toISOString(),
    status: "completed"
  };
}

/** What the main process sends on each flush of a member's reply: every step
 *  so far and all its text (pendingReplies.ts createAgentProgressSink). */
function flush(runId: string, steps: number, options: { messageId?: string; participantId?: string; text?: string | null } = {}): ReviewProgress {
  return {
    runId,
    phase: "debate",
    message: "@main is responding.",
    createdAt: new Date(Date.UTC(2026, 11, 1, 6, 0, steps)).toISOString(),
    agentProgress: {
      participantId: options.participantId ?? "main",
      participantLabel: "@main",
      state: "running",
      ...(options.messageId ? { messageId: options.messageId } : {}),
      activity: `Ran echo step ${steps}`,
      activityEvents: Array.from({ length: steps }, (_, index) => step(runId, index + 1)),
      // null: the key sent with no text yet, as a retry's empty start does.
      ...(options.text !== undefined ? { partialContent: options.text ?? undefined } : {})
    }
  };
}

function heldSteps(log: ReviewProgress[]): number {
  return log.reduce((sum, item) => sum + (item.agentProgress?.activityEvents?.length ?? 0), 0);
}

test("a long turn keeps its steps once, not once per update", () => {
  const log: ReviewProgress[] = [];
  for (let steps = 1; steps <= 300; steps += 1) {
    appendProgress(log, flush("run-1", steps, { messageId: "reply-1", text: "x".repeat(steps * 10) }));
  }
  // Kept whole, the log held 1 + 2 + … + 300 = 45,150 steps and 300 copies of the text.
  assert.equal(heldSteps(log), 300);
  assert.equal(log.filter((item) => item.agentProgress?.partialContent !== undefined).length, 1);
  assert.equal(log.length, 300);
  // What the chat shows is the newest update, unchanged.
  const live = liveMessageProgressById(log).get("reply-1");
  assert.equal(live?.activityEvents?.length, 300);
  assert.equal(live?.partialContent, "x".repeat(3000));
  assert.equal(live?.activity, "Ran echo step 300");
});

test("replies running side by side each keep their own newest steps", () => {
  const log: ReviewProgress[] = [];
  for (let steps = 1; steps <= 40; steps += 1) {
    appendProgress(log, flush("run-a", steps, { messageId: "reply-a" }));
    appendProgress(log, flush("run-b", steps * 2, { messageId: "reply-b", participantId: "victor" }));
    appendProgress(log, flush("run-c", steps, { participantId: "drew" }));
  }
  assert.equal(heldSteps(log), 40 + 80 + 40);
  const live = liveMessageProgressById(log);
  assert.equal(live.get("reply-a")?.activityEvents?.length, 40);
  assert.equal(live.get("reply-b")?.activityEvents?.length, 80);
  const thinking = chatThinkingRows(log);
  assert.equal(thinking.length, 1);
  assert.equal(thinking[0].activityEvents?.length, 40);
});

test("an update without steps leaves the last steps where the view still reads them", () => {
  const log: ReviewProgress[] = [];
  appendProgress(log, flush("run-c", 5, { participantId: "drew" }));
  const withoutSteps = flush("run-c", 6, { participantId: "drew" });
  delete withoutSteps.agentProgress!.activityEvents;
  appendProgress(log, withoutSteps);
  // chatThinkingRows falls back to the older update's steps.
  assert.equal(chatThinkingRows(log)[0].activityEvents?.length, 5);
  appendProgress(log, flush("run-c", 7, { participantId: "drew" }));
  assert.equal(heldSteps(log), 7);
  assert.equal(chatThinkingRows(log)[0].activityEvents?.length, 7);
});

function heldTexts(log: ReviewProgress[]): number {
  return log.filter((item) => item.agentProgress?.partialContent !== undefined).length;
}

test("a retry's empty start replaces the old attempt's steps and text", () => {
  const log: ReviewProgress[] = [];
  appendProgress(log, flush("run-1", 12, { messageId: "reply-1", text: "first try" }));
  // beginAttempt: no steps, and the text key with nothing in it yet.
  appendProgress(log, flush("run-1", 0, { messageId: "reply-1", text: null }));
  const live = liveMessageProgressById(log).get("reply-1");
  assert.equal(live?.activityEvents?.length, 0);
  assert.equal(live?.partialContent, undefined);
  assert.equal(heldSteps(log), 0);
  assert.equal(heldTexts(log), 0);
});

test("a finished reply and an ended run keep none of their steps or text", () => {
  const log: ReviewProgress[] = [];
  for (let steps = 1; steps <= 20; steps += 1) {
    appendProgress(log, flush("run-1", steps, { messageId: "reply-1", text: `text ${steps}` }));
    appendProgress(log, flush("run-2", steps, { participantId: "drew", text: `drew ${steps}` }));
    appendProgress(log, flush("run-3", steps, { messageId: "reply-3", participantId: "victor", text: `victor ${steps}` }));
  }
  appendProgress(log, {
    runId: "run-1", phase: "debate", message: "@main finished.", createdAt: "2026-12-01T06:01:00.000Z",
    agentProgress: { participantId: "main", participantLabel: "@main", state: "finished", messageId: "reply-1" }
  });
  appendProgress(log, { runId: "run-2", phase: "done", message: "Done.", createdAt: "2026-12-01T06:01:01.000Z" });
  // Only the reply still running holds its newest steps and text.
  assert.equal(heldSteps(log), 20);
  assert.equal(heldTexts(log), 1);
  assert.equal(liveMessageProgressById(log).get("reply-3")?.partialContent, "victor 20");
  assert.equal(liveMessageProgressById(log).has("reply-1"), false);
  assert.equal(chatThinkingRows(log).length, 0);
});

test("the log keeps only the newest items, and a reply still running keeps its own", () => {
  clearProgressStore();
  recordProgress(flush("run-mine", 47, { messageId: "reply-mine", text: "words" }));
  for (let index = 0; index < PROGRESS_LOG_LIMIT + 25; index += 1) {
    recordProgress({ runId: `run-${index}`, phase: "debate", message: "working", createdAt: new Date(Date.UTC(2026, 11, 1, 6, 0, 0, index)).toISOString() });
  }
  const log = getProgressLog();
  assert.equal(log.length, PROGRESS_LOG_LIMIT);
  assert.equal(log[1].runId, "run-26");
  // Its message is stored without its steps until it ends: pushed out, the reply was drawn empty (2026-12-19).
  assert.equal(getMessageLiveProgress("reply-mine")?.activityEvents?.length, 47);
  // Replies whose end never came here are capped all the same.
  for (let index = 0; index < PROGRESS_LOG_LIMIT + 5; index += 1) recordProgress(flush(`run-lost-${index}`, 1, { messageId: `reply-lost-${index}`, text: "x" }));
  assert.equal(getProgressLog().length, PROGRESS_LOG_LIMIT);
  clearProgressStore();
});

test("live plan is deduplicated across frames, preserved when a frame omits plan, and cleared on finish", () => {
  const log: ReviewProgress[] = [];
  const plan = [
    { text: "Read code", status: "completed" as const },
    { text: "Write fix", status: "in_progress" as const }
  ];
  for (let i = 1; i <= 5; i += 1) {
    const item = flush("run-plan", i, { messageId: "reply-plan", text: `chunk ${i}` });
    item.agentProgress!.plan = plan;
    appendProgress(log, item);
  }
  assert.equal(log.filter((item) => item.agentProgress?.plan !== undefined).length, 1, "only newest frame retains plan");
  assert.deepEqual(liveMessageProgressById(log).get("reply-plan")?.plan, plan);

  // A subsequent running frame omitting plan preserves the last known plan.
  const withoutPlan = flush("run-plan", 6, { messageId: "reply-plan", text: "chunk 6" });
  appendProgress(log, withoutPlan);
  assert.deepEqual(liveMessageProgressById(log).get("reply-plan")?.plan, plan);

  // Finish drops retained plan bodies and clears live map entry.
  appendProgress(log, {
    runId: "run-plan",
    phase: "debate",
    message: "@main finished.",
    createdAt: "2026-12-01T06:02:00.000Z",
    agentProgress: { participantId: "main", participantLabel: "@main", state: "finished", messageId: "reply-plan" }
  });
  assert.equal(log.filter((item) => item.agentProgress?.plan !== undefined).length, 0);
  assert.equal(liveMessageProgressById(log).has("reply-plan"), false);
});

test("progress store isolates background chats and lets them catch up on demand without notifying the open chat", () => {
  clearProgressStore();
  let openMsgHits = 0;
  let openRunHits = 0;
  let openThinkingHits = 0;
  let restartingHits = 0;
  const openRuns = new Set(["run-open"]);
  const unsubs = [
    subscribeMessageProgress("reply-open", () => { openMsgHits += 1; }),
    subscribeRunProgress(openRuns, () => { openRunHits += 1; }),
    subscribeNonMessageRunProgress(openRuns, () => { openThinkingHits += 1; }),
    subscribeRestartingMembers(() => { restartingHits += 1; })
  ];
  try {
    const plan = [{ text: "Analyze", status: "in_progress" as const }];
    for (let steps = 1; steps <= 25; steps += 1) {
      const item = flush("run-bg", steps, { messageId: "reply-bg", text: `bg chunk ${steps}` });
      if (steps === 1) item.agentProgress!.plan = plan;
      recordProgress(item);
    }
    flushProgressStoreNow();
    assert.equal(openMsgHits, 0, "background chat progress must not notify open chat message listeners");
    assert.equal(openRunHits, 0, "background chat progress must not notify open chat run listeners");
    assert.equal(openThinkingHits, 0, "background chat progress must not notify open chat thinking listeners");
    assert.equal(restartingHits, 0, "normal streaming must not notify restarting-member listeners");

    // When the background chat comes to the front, its live progress is immediately caught up.
    const caughtUp = getMessageLiveProgress("reply-bg");
    assert.equal(caughtUp?.partialContent, "bg chunk 25");
    assert.equal(caughtUp?.activityEvents?.length, 25);
    assert.deepEqual(caughtUp?.plan, plan);
    assert.equal(getProgressForRuns(new Set(["run-bg"])).length, 25);
    assert.equal(heldSteps(getProgressLog()), 25, "appendProgress body eviction holds inside the store");

    // Finishing the background run clears its live entry.
    recordProgress({ runId: "run-bg", phase: "done", message: "Done.", createdAt: "2026-12-01T06:10:00.000Z" });
    flushProgressStoreNow();
    assert.equal(getMessageLiveProgress("reply-bg"), undefined);
  } finally {
    for (const unsub of unsubs) unsub();
    clearProgressStore();
  }
});

test("who compacts in their turn changes the app only at a compaction, not at each frame of a reply", () => {
  clearProgressStore();
  const seen: string[] = [];
  const Probe = () => { seen.push([...useMembersCompactingInTurn(["reply-c"])].join(",")); return null; };
  let root!: ReturnType<typeof create>;
  act(() => { root = create(createElement(Probe)); });
  for (const [steps, compaction] of [[1], [2], [3, "started"], [4, "started"], [5, "completed"]] as const) {
    const item = flush("run-c", steps, { messageId: "reply-c", text: "x".repeat(steps) });
    if (compaction) item.agentProgress!.activityEvents!.push({ ...step("run-c", 9), kind: "status", itemId: `${TURN_COMPACTION_ITEM_PREFIX}1`, status: compaction });
    act(() => { recordProgress(item); flushProgressStoreNow(); });
  }
  assert.deepEqual(seen, ["", "main", ""]);
  act(() => root.unmount());
  clearProgressStore();
});

test("a running reply keeps its steps from the end of its run until it is saved done", () => {
  clearProgressStore();
  const seen: string[] = [];
  const Probe = (props: { pending: boolean }) => {
    const one = useMessageLiveProgress(props.pending ? "reply-h" : undefined);
    const many = useMessagesLiveProgress(props.pending ? ["reply-h"] : []);
    seen.push(`${one?.activityEvents?.length ?? 0}/${many.get("reply-h")?.activityEvents?.length ?? 0}`);
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => { root = create(createElement(Probe, { pending: true })); });
  act(() => { recordProgress(flush("run-h", 3, { messageId: "reply-h", text: "words" })); flushProgressStoreNow(); });
  act(() => {
    recordProgress({ runId: "run-h", phase: "done", message: "Done.", createdAt: "2026-12-01T06:01:00.000Z" });
    flushProgressStoreNow();
  });
  assert.equal(getMessageLiveProgress("reply-h"), undefined);
  assert.equal(seen.at(-1), "3/3");
  act(() => root.update(createElement(Probe, { pending: false })));
  assert.equal(seen.at(-1), "0/0");
  act(() => root.unmount());
  clearProgressStore();
});
