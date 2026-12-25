import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import { HUB_UNKNOWN_OP_KIND, type HubOp, type HubOpResult } from "../../shared/hubOps";
import { nextPause } from "../protocol/failures";
import type { QueueEntry } from "./entry";
import { sendOwed } from "./send";

const MEGABYTE = 1024 * 1024;

/** Something she did, of about this size once it is an operation. */
const entry = (id: string, more: { bytes?: number; dependsOn?: string; hubServer?: string; conversationId?: string } = {}): QueueEntry => {
  const content = "x".repeat(more.bytes ?? 1);
  const { dependsOn, hubServer, conversationId = "chat" } = more;
  return {
    kind: "message.created", payload: { content }, eventId: id, conversationId, createdAt: "2026-12-25T10:00:00.000Z", updatedAt: "2026-12-25T10:00:00.000Z",
    order: Number(id), status: "queued", attempts: 0, hub: true, ops: 3, hubServer: hubServer ?? "mine", ...(dependsOn ? { dependsOn } : {}),
    op: { opId: id, conversationId, kind: "message.create", message: { id, role: "user", content, createdAt: "2026-12-25T10:00:00.000Z" } } as HubOp
  };
};

const start = (id: string): QueueEntry => {
  const conversation = { title: "New", kind: "chat" as const, createdAt: "2026-12-25T10:00:00.000Z", metadata: {} };
  return { ...entry(id), kind: "conversation.create", payload: { conversation }, op: { opId: id, conversationId: "chat", kind: "conversation.create", conversation } };
};
const withPicture = (id: string, count = 1): QueueEntry => {
  const { op: _, ...message } = entry(id);
  return { ...message, kind: "message.created", payload: { content: "x", attachments: Array.from({ length: count }, () => ({ dataBase64: "AA==", mimeType: "image/png" })) } };
};

const answerTo = (id: string, approve: boolean): QueueEntry => {
  const payload = { cardId: "card", cardKind: "permission" as const, answer: { approve }, label: "" };
  return { ...entry(id), kind: "card.answer", payload, op: { opId: id, conversationId: "chat", kind: "card.answer", cardId: "card", answer: payload.answer } };
};

type Answer = (op: HubOp) => HubOpResult | Error;
const take: Answer = (op) => ({ opId: op.opId, status: "accepted", seq: 1 });
const range = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, index) => String(from + index));

type Meanwhile = (entries: QueueEntry[]) => QueueEntry[];
const CASES: Array<{ name: string; entries: QueueEntry[]; answer?: Answer; whileUploading?: Meanwhile; requests: string[][]; left?: Record<string, QueueEntry["status"]> }> = [
  { name: "no more than 50 in a request", entries: range(1, 51).map((id) => entry(id)), requests: [range(1, 50), ["51"]] },
  { name: "no more than 8 MB in a request", entries: ["1", "2", "3"].map((id) => entry(id, { bytes: 3.9 * MEGABYTE })), requests: [["1", "2"], ["3"]] },
  { name: "one over 4 MB is refused here, the others go", entries: [entry("1"), entry("2", { bytes: 4 * MEGABYTE }), entry("3")], requests: [["1", "3"]], left: { 2: "refused" } },
  { name: "in the order she did them, not the order they lie in", entries: [entry("3"), entry("1"), entry("2")], requests: [["1", "2", "3"]] },
  { name: "what depends on another waits for it, and holds back what she did in that chat later", requests: [["1", "4"], ["2", "3"]],
    entries: [entry("1"), entry("2", { dependsOn: "1" }), entry("3"), entry("4", { conversationId: "other" })] },
  { name: "and goes with it when it is refused", entries: [entry("1"), entry("2", { dependsOn: "1" })], requests: [["1"]], left: { 1: "refused", 2: "refused" },
    answer: (op) => ({ opId: op.opId, status: "rejected", reason: "No." }) },
  { name: "nothing overtakes the start of its chat", entries: [start("1"), entry("2", { dependsOn: "1" }), entry("3")], requests: [["1"], ["2", "3"]] },
  { name: "a chat that is not made takes along all she did in it", entries: [start("1"), entry("2", { dependsOn: "1" }), entry("3")], requests: [["1"]],
    left: { 1: "refused", 2: "refused", 3: "refused" }, answer: (op) => ({ opId: op.opId, status: "rejected", reason: "No." }) },
  { name: "files go up only after what was ready before them", entries: [entry("1"), withPicture("2"), entry("3")], requests: [["1"], ["a file"], ["2", "3"]] },
  { name: "a message taken back while its picture goes up is not sent", entries: [withPicture("1"), entry("2")], requests: [["a file"], ["2"]],
    whileUploading: (entries) => entries.filter((item) => item.eventId !== "1") },
  { name: "nor do its other pictures go up", entries: [withPicture("1", 3)], requests: [["a file"]], left: { 1: "superseded" },
    whileUploading: (entries) => entries.map((item) => ({ ...item, status: "superseded" })) },
  { name: "nor an answer she replaced while an earlier picture goes up", entries: [withPicture("1"), answerTo("2", true)], requests: [["a file"], ["1"], ["3"]], left: { 2: "superseded" },
    whileUploading: (entries) => [...entries.map((item): QueueEntry => item.eventId === "2" ? { ...item, status: "superseded" } : item), answerTo("3", false)] },
  { name: "nothing written for another server", entries: [entry("1", { hubServer: "hers" }), entry("2")], requests: [["2"]], left: { 1: "refused" } },
  { name: "Send now goes the older way to a server that does not know it", requests: [["1"], ["1"]],
    entries: [{ ...entry("1"), op: { opId: "1", conversationId: "chat", kind: "turn.sendNow", runId: "turn-u1-p", messageId: "u1", participantId: "p" } }],
    answer: (op) => op.kind === "turn.stop" && op.sendNow ? take(op) : { opId: op.opId, status: "rejected", reason: HUB_UNKNOWN_OP_KIND } },
  { name: "a server in trouble keeps all of it waiting, asked once", entries: range(1, 51).map((id) => entry(id)), requests: [range(1, 50)],
    left: Object.fromEntries(range(1, 51).map((id) => [id, "queued"])), answer: () => new HubAnswerError(503, "") }
];

const send = async (entries: QueueEntry[], answer: Answer, isStopped: (sent: string[][]) => boolean = () => false, whileUploading: Meanwhile = (all) => all) => {
  let kept = entries;
  const sent: string[][] = [];
  await sendOwed({
    hubServer: "mine",
    entries: () => kept,
    change: async (id, change) => { kept = kept.map((item) => item.eventId === id ? change(item) : item); },
    handlesOf: () => [],
    log: { note: () => undefined },
    isStopped: () => isStopped(sent),
    server: {
      sendOps: async (ops) => {
        sent.push(ops.map((op) => op.opId));
        return ops.map((op) => {
          const result = answer(op);
          if (result instanceof Error) throw result;
          return result;
        });
      },
      upload: async () => {
        sent.push(["a file"]);
        kept = whileUploading(kept);
        return { type: "device.event.blob", blobHash: "sha256:0", byteLength: 1, fragments: 1 };
      },
      health: async () => assert.fail("only for a file that is no picture")
    }
  });
  return { sent, left: Object.fromEntries(kept.filter((item) => item.status !== "acked").map((item) => [item.eventId, item.status])) };
};

for (const { name, entries, answer = take, whileUploading, requests, left = {} } of CASES) {
  test(name, async () => assert.deepEqual(await send(entries, answer, undefined, whileUploading), { sent: requests, left }));
}

test("once stopped, no further request goes", async () => {
  const { sent } = await send(range(1, 51).map((id) => entry(id)), take, (requests) => requests.length === 1);
  assert.deepEqual(sent, [range(1, 50)]);
});

test("the pauses between tries double to half a minute", () => {
  const pauses = [nextPause(0)];
  while (pauses.length < 6) pauses.push(nextPause(pauses.at(-1) ?? 0));
  assert.deepEqual(pauses, [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
});
