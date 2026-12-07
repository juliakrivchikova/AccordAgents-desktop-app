import { DesktopProgressPublisher } from "../desktopApp/desktopProgressPublisher";
import { DesktopProgressReader } from "../../shared/desktopProgress";
import type { DesktopProgress, DesktopProgressPacket } from "../../shared/types/desktopProgress";
import assert from "node:assert/strict";
import test from "node:test";

import {
  remoteRunStreamingActivityEvents,
  remoteRunStreamingContent,
  remoteRunStreamingStartedAt
} from "../../shared/remoteRunStreaming";
import type { ChatAgentActivityEvent, ChatRemoteRunStatus, ReviewProgress } from "../../shared/types";

const PERSISTED_ACTIVITY: ChatAgentActivityEvent = {
  id: "remote:activity:1",
  sequence: 1,
  kind: "tool",
  label: "Running command",
  createdAt: "2026-07-04T16:00:05.000Z"
};

test("remote pending message streams persisted content when live progress has no partial content", () => {
  assert.equal(remoteRunStreamingContent({
    isStreaming: true,
    appMessageSource: "remote-run-provider-output",
    displayContent: "Remote streamed text."
  }), "Remote streamed text.");
});

test("local pending message does not fall back to persisted content", () => {
  assert.equal(remoteRunStreamingContent({
    isStreaming: true,
    displayContent: "Hidden until local live partial arrives."
  }), undefined);
});

test("live partial content wins over persisted remote content", () => {
  assert.equal(remoteRunStreamingContent({
    isStreaming: true,
    appMessageSource: "remote-run-provider-output",
    livePartialContent: "Live partial.",
    displayContent: "Persisted remote text."
  }), "Live partial.");
});

test("remote pending message falls back to persisted activity events", () => {
  assert.deepEqual(remoteRunStreamingActivityEvents({
    isStreaming: true,
    appMessageSource: "remote-run-provider-output",
    persistedActivityEvents: [PERSISTED_ACTIVITY]
  }), [PERSISTED_ACTIVITY]);
});

test("live activity events win over persisted remote activity", () => {
  assert.deepEqual(remoteRunStreamingActivityEvents({
    isStreaming: true,
    appMessageSource: "remote-run-provider-output",
    liveActivityEvents: [],
    persistedActivityEvents: [PERSISTED_ACTIVITY]
  }), []);
});

test("local pending message never falls back to persisted activity", () => {
  assert.deepEqual(remoteRunStreamingActivityEvents({
    isStreaming: true,
    persistedActivityEvents: [PERSISTED_ACTIVITY]
  }), []);
});

test("remote streaming timer uses processing start for active processing phase", () => {
  const status: ChatRemoteRunStatus = {
    phase: "processing-request",
    label: "Processing request",
    startedAt: "2026-07-04T16:00:00.000Z",
    updatedAt: "2026-07-04T16:00:10.000Z",
    processingStartedAt: "2026-07-04T16:00:08.000Z"
  };

  assert.equal(
    remoteRunStreamingStartedAt("2026-07-04T15:59:00.000Z", status),
    "2026-07-04T16:00:08.000Z"
  );
});

test("remote streaming timer uses phase start during setup and waiting phases", () => {
  const status: ChatRemoteRunStatus = {
    phase: "syncing-files",
    label: "Syncing project files",
    startedAt: "2026-07-04T16:00:00.000Z",
    updatedAt: "2026-07-04T16:00:10.000Z"
  };

  assert.equal(
    remoteRunStreamingStartedAt("2026-07-04T15:59:00.000Z", status),
    "2026-07-04T16:00:00.000Z"
  );
});

const event = (content?: string, steps?: ChatAgentActivityEvent[]): ReviewProgress => ({
  runId: "run", phase: "debate", message: "Working", createdAt: "now",
  agentProgress: { messageId: "reply", state: "running", participantLabel: "@member", partialContent: content, activityEvents: steps }
});
const step = (id: string, sequence: number): ChatAgentActivityEvent => ({ id, sequence, kind: "tool", label: id, createdAt: "now", status: "started" });
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

test("desktop progress replays separate anonymous CLI steps, transitions, removals, replacement and retry", () => {
  const packets: DesktopProgress[] = [], actual: ReviewProgress[] = [];
  const reader = new DesktopProgressReader(value => actual.push(value), async () => assert.fail("unexpected gap"));
  const sender = new DesktopProgressPublisher(packet => { packets.push(packet); reader.receive(structuredClone(packet)); });
  const a = step("run:1", 1), b = step("run:2", 2);
  const completed = { ...a, label: "Ran", detail: "result", status: "completed" as const };
  const expected = [event("hello", []), event("hello", [a, b]), event("hello", [completed, b]), event("hello", [b]),
    event("hello world", [b]), event("replacement", [b]), event(undefined, []), event("new attempt", [a])];
  expected.forEach(value => sender.publish(value)); sender.flush();
  assert.deepEqual(json(actual), json(expected));
  assert.deepEqual((packets[1] as DesktopProgressPacket).frames.slice(0, 2).map(f => f.steps?.set[0]?.status), ["started", "completed"]);
  assert.ok(packets.length < expected.length);
});

test("a growing reply sends append offsets; a missing revision or invalid offset requests current full progress", async () => {
  const packets: DesktopProgressPacket[] = [], events: ReviewProgress[] = [], chunk = "x".repeat(512);
  const sender = new DesktopProgressPublisher(packet => packets.push(packet as DesktopProgressPacket));
  let resets = 0;
  const reader = new DesktopProgressReader(value => events.push(value), async key => { resets++; return sender.reset(key); });
  let before = 0;
  for (let i = 1; i <= 144; i++) {
    const progress = event(chunk.repeat(i), [step("one", 1), step("two", 2)]);
    before += Buffer.byteLength(JSON.stringify(progress));
    sender.publish(progress);
  }
  const after = packets.reduce((bytes, p) => bytes + Buffer.byteLength(JSON.stringify(p)), 0);
  assert.ok(after < before / 5);
  console.log(`Growing reply, 144 events: ${before} -> ${after} wire bytes`);
  reader.receive(packets[0]); reader.receive(packets[2]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1)?.agentProgress?.partialContent, chunk.repeat(144));
  assert.equal(resets, 1);
  sender.publish(event(chunk.repeat(145), []));
  const corrupted = structuredClone(packets.at(-1)!);
  corrupted.frames[0].text = { offset: 1, append: "wrong" };
  reader.receive(corrupted);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1)?.agentProgress?.partialContent, chunk.repeat(145));
  assert.equal(resets, 2);
});
