import assert from "node:assert/strict";
import test from "node:test";
import { decodeMachineProgress, encodeMachineProgress, machineProgressEventId, type MachineProgressFrame } from "../../shared/machineProgress";
import type { ReviewProgress } from "../../shared/types";
import { MachineProgressSender } from "./machineProgressSender";

const progress = (content: string, sequence = 1): ReviewProgress => ({ runId: "run", phase: "debate", message: "Responding", createdAt: "2026-09-06T20:00:00Z",
  agentProgress: { participantId: "member", participantLabel: "Machine member", state: "running", messageId: "reply", partialContent: content,
    activityEvents: [{ id: "tool", sequence, kind: "command", label: "Command", status: sequence === 1 ? "started" : "completed", createdAt: "2026-09-06T20:00:00Z" }] } });

test("progress deltas grow with new text, preserve tool changes and reject missing bases", () => {
  let before: ReviewProgress | undefined;
  let reconstructed: ReviewProgress | undefined;
  let eventId: string | undefined;
  let bytes = 0, cumulativeBytes = 0;
  for (let i = 1; i <= 256; i++) {
    const next = progress("x".repeat(i * 4096), i < 128 ? 1 : 2);
    const frame = encodeMachineProgress(before, next, { conversationId: "chat", streamId: "stream", sequence: i, previousEventId: eventId });
    reconstructed = decodeMachineProgress(reconstructed, frame);
    assert.deepEqual(reconstructed, next);
    bytes += Buffer.byteLength(JSON.stringify(frame));
    cumulativeBytes += Buffer.byteLength(JSON.stringify(next));
    before = next;
    eventId = machineProgressEventId(frame);
  }
  assert.ok(bytes < 1_300_000, `${bytes} bytes for a 1 MiB answer`);
  assert.ok(cumulativeBytes > 130_000_000);
  assert.equal(reconstructed?.agentProgress?.activityEvents?.[0].status, "completed");
  const bad = encodeMachineProgress(before, progress("replacement"), { conversationId: "chat", streamId: "stream", sequence: 257, previousEventId: eventId });
  assert.throws(() => decodeMachineProgress(undefined, { ...bad, content: { retain: 2, append: "x" } }), /text base/);
  const warned = progress("Done.");
  warned.agentProgress!.activityEvents![0]!.kind = "warning";
  assert.deepEqual(decodeMachineProgress(undefined, encodeMachineProgress(undefined, warned, { conversationId: "chat", streamId: "w", sequence: 1 })), warned, "a CLI's warning row from a machine");
  assert.throws(() => decodeMachineProgress(before, { ...bad, activity: { upserts: [], removedIds: [], order: ["missing"] } }), /activity base/);
});

test("sender retains a failed frame verbatim, coalesces only text and flushes state changes before terminal", async () => {
  const attempts: MachineProgressFrame[] = [];
  const durable: MachineProgressFrame[] = [];
  let fail = true, recovered = 0;
  const sender = new MachineProgressSender<{ eventId: string }>({ conversationId: "chat", publish: async frame => {
    attempts.push(structuredClone(frame)); return { eventId: machineProgressEventId(frame) };
  }, stored: async (_event, frame) => { if (fail) throw Error("SQLITE_FULL"); durable.push(frame); }, onError: () => undefined, onRecovered: () => { recovered++; } });
  try {
    sender.note(progress("first"));
    await assert.rejects(sender.flush(), /SQLITE_FULL/);
    sender.note(progress("first plus second"));
    sender.note(progress("first plus second plus third"));
    sender.note(progress("first plus second plus third", 2));
    fail = false;
    await sender.finish();
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(durable.length, 3);
    assert.equal(recovered, 1);
    let result: ReviewProgress | undefined;
    for (const frame of durable) result = decodeMachineProgress(result, frame);
    assert.equal(result?.agentProgress?.partialContent, "first plus second plus third");
    assert.equal(result?.agentProgress?.activityEvents?.[0].status, "completed");
    assert.equal(sender.hasPending(), false);
  } finally { sender.close(); }
});

test("a blocked writer retains tool transitions as deltas without quadratic answer copies", async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let reconstructed: ReviewProgress | undefined;
  let observed = 0;
  const sender = new MachineProgressSender<{ eventId: string }>({ conversationId: "chat", publish: async frame => {
    await blocked;
    return { eventId: machineProgressEventId(frame) };
  }, stored: async (_event, frame) => { reconstructed = decodeMachineProgress(reconstructed, frame); observed++; },
  onError: () => undefined, onRecovered: () => undefined });
  try {
    sender.note(progress("x".repeat(4096), 1));
    const flushing = sender.flush();
    for (let i = 2; i <= 256; i++) sender.note(progress("x".repeat(i * 4096), i));
    const queuedBytes = Buffer.byteLength(JSON.stringify((sender as any).pending));
    assert.ok(queuedBytes < 1_500_000, `${queuedBytes} queued bytes for a 1 MiB answer while the writer is blocked`);
    release();
    await flushing;
    await sender.finish();
    assert.equal(observed, 256, "every observed tool change survives backpressure");
    assert.equal(reconstructed?.agentProgress?.partialContent?.length, 1_048_576);
    assert.equal(reconstructed?.agentProgress?.activityEvents?.[0].sequence, 256);
  } finally { release(); sender.close(); }
});

test("progress deltas preserve live plan across non-plan frames without resending unchanged steps", () => {
  const plan1 = [
    { text: "Inspect transport", status: "completed" as const },
    { text: "Fix frame overwrite", status: "in_progress" as const },
    { text: "Verify UI", status: "pending" as const }
  ];
  const plan2 = [
    { text: "Inspect transport", status: "completed" as const },
    { text: "Fix frame overwrite", status: "completed" as const },
    { text: "Verify UI", status: "in_progress" as const }
  ];
  const step1: ReviewProgress = {
    ...progress("Hello"),
    agentProgress: { ...progress("Hello").agentProgress!, plan: plan1, planAt: "2026-09-06T20:00:00Z" }
  };
  const step2: ReviewProgress = {
    ...progress("Hello world"),
    createdAt: "2026-09-06T20:00:05Z",
    agentProgress: { ...progress("Hello world").agentProgress!, plan: plan1, planAt: "2026-09-06T20:00:00Z" }
  };
  const step3: ReviewProgress = {
    ...progress("Hello world!"),
    createdAt: "2026-09-06T20:00:10Z",
    agentProgress: { ...progress("Hello world!").agentProgress!, plan: plan2, planAt: "2026-09-06T20:00:10Z" }
  };
  const finished: ReviewProgress = {
    runId: "run",
    phase: "debate",
    message: "Finished",
    createdAt: "2026-09-06T20:00:15Z",
    agentProgress: { participantId: "member", participantLabel: "Machine member", state: "finished", messageId: "reply" }
  };

  const f1 = encodeMachineProgress(undefined, step1, { conversationId: "chat", streamId: "s", sequence: 1 });
  assert.equal(f1.hasPlan, true);
  assert.deepEqual(f1.progress.agentProgress?.plan, plan1, "changed plan stays in progress.agentProgress.plan for older desktops");
  const d1 = decodeMachineProgress(undefined, f1);
  assert.deepEqual(d1, step1);

  const f2 = encodeMachineProgress(step1, step2, { conversationId: "chat", streamId: "s", sequence: 2, previousEventId: machineProgressEventId(f1) });
  assert.equal(f2.hasPlan, true);
  assert.equal(f2.progress.agentProgress?.plan, undefined, "unchanged plan is carried forward without resending on the wire");
  const d2 = decodeMachineProgress(d1, f2);
  assert.deepEqual(d2, step2);
  // Carrying forward an unchanged plan also preserves previous planAt if omitted on the frame.
  const f2WithoutPlanAt: MachineProgressFrame = {
    ...f2,
    progress: { ...f2.progress, agentProgress: { ...f2.progress.agentProgress!, planAt: undefined } }
  };
  assert.equal(decodeMachineProgress(d1, f2WithoutPlanAt).agentProgress?.planAt, "2026-09-06T20:00:00Z");
  assert.throws(() => decodeMachineProgress(undefined, { ...f2, content: { retain: 0, append: "x" }, activity: { upserts: [], removedIds: [], order: [] } }), /plan base/);

  const f3 = encodeMachineProgress(step2, step3, { conversationId: "chat", streamId: "s", sequence: 3, previousEventId: machineProgressEventId(f2) });
  assert.equal(f3.hasPlan, true);
  assert.deepEqual(f3.progress.agentProgress?.plan, plan2);
  const d3 = decodeMachineProgress(d2, f3);
  assert.deepEqual(d3, step3);

  // Explicit empty-plan clear stays on progress.agentProgress.plan so older desktops clear too.
  const cleared: ReviewProgress = {
    ...progress("Hello world!"),
    createdAt: "2026-09-06T20:00:12Z",
    agentProgress: { ...progress("Hello world!").agentProgress!, plan: [], planAt: "2026-09-06T20:00:12Z" }
  };
  const fClear = encodeMachineProgress(step3, cleared, { conversationId: "chat", streamId: "s", sequence: 4, previousEventId: machineProgressEventId(f3) });
  assert.equal(fClear.hasPlan, true);
  assert.deepEqual(fClear.progress.agentProgress?.plan, []);
  const dClear = decodeMachineProgress(d3, fClear);
  assert.deepEqual(dClear, cleared);

  const f4 = encodeMachineProgress(cleared, finished, { conversationId: "chat", streamId: "s", sequence: 5, previousEventId: machineProgressEventId(fClear) });
  assert.equal(f4.hasPlan, false);
  assert.equal(f4.progress.agentProgress?.plan, undefined);
  const d4 = decodeMachineProgress(dClear, f4);
  assert.deepEqual(d4, finished);
  assert.equal(d4.agentProgress?.plan, undefined);

  // Legacy frame omitting hasPlan uses only what the frame carries (never carries stale plan without planAt into TaskSync).
  const legacyTextFrame: MachineProgressFrame = {
    type: "machine.turn.progress.delta",
    conversationId: "chat",
    runId: "run",
    streamId: "s",
    sequence: 4,
    progress: {
      runId: "run",
      phase: "debate",
      message: "Responding",
      createdAt: "2026-09-06T20:00:12Z",
      agentProgress: { participantId: "member", participantLabel: "Machine member", state: "running", messageId: "reply" }
    },
    hasContent: true,
    hasActivityEvents: true,
    content: { retain: step3.agentProgress!.partialContent!.length, append: " more" },
    activity: { upserts: [], removedIds: [] }
  };
  const dLegacy = decodeMachineProgress(d3, legacyTextFrame);
  assert.equal(dLegacy.agentProgress?.plan, undefined);
});
