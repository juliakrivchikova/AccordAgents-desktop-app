import assert from "node:assert/strict";
import test from "node:test";
import { hubTurnRunId } from "../../shared/hubOps";
import type { TimelineEvent } from "../protocol/timeline";
import { isUnmade, type NewEntry, type OfKind, type Payloads, type QueueEntry } from "./entry";
import { handlesOf, messageOf, messageRefusal, uploadFiles } from "./message";
import { sendMessage, startChat, turnOf } from "./operations";

const members = [{ id: "p-1" }, { id: "p-1-2" }];

test("a turn is known by its row, or by the name of its run", () => {
  const runId = hubTurnRunId("m1", "p-1-2");
  const turn = { runId, rowRunId: runId, messageId: "m1", participantId: "p-1-2" };
  assert.deepEqual(turnOf({ runId }, members), turn);
  assert.deepEqual(turnOf({ runId: "own", sourceMessageId: "m2", participantId: "p-1" }, members), { runId: "turn-own", rowRunId: "own", messageId: "m2", participantId: "p-1" });
  assert.equal(turnOf({ runId: "own" }, members), undefined);
});

test("a message that names nobody goes to whom she heard last, not to one who ended without a word", () => {
  const drew = { id: "p-1", handle: "drew", mentionHandle: "drew", displayName: "@drew", roleLabel: "", kind: "claude-code" as const };
  const said = (participantId: string, more: Partial<TimelineEvent>): TimelineEvent => ({ id: participantId, role: "participant", content: "", status: "done", createdAt: "", participantId, ...more });
  const chat = { id: "c", members: [drew, { ...drew, id: "p-2", handle: "taylor" }] };
  const [message] = sendMessage(chat, [said("p-1", { content: "Done." }), said("p-2", { hidden: true })], { content: "Go on" });
  assert.deepEqual(message?.hubDelivery?.targets, ["p-1"]);
});

const withFile = (content: string, filename: string): OfKind<NewEntry, "message.created"> => ({
  eventId: "e", conversationId: "c", createdAt: "", kind: "message.created", hubDelivery: { targets: ["p-1"], unknownHandles: [], resolved: true },
  payload: { content, attachments: [{ kind: "file", dataBase64: "AA==", mimeType: "", filename }] }
});

test("a goal with a file stays a goal when its member is not known as it goes", () => {
  const { metadata } = messageOf(withFile("/goal ship it", "plan.md"), handlesOf(undefined, ["p-1"]));
  assert.ok(metadata?.nativeCommand);
});

test("what one member alone can take is refused before it goes to two or to nobody, in a chat and in a new one", () => {
  const [drew, taylor] = ["drew", "taylor"].map((handle) => ({ id: handle, handle, mentionHandle: handle, displayName: handle, roleLabel: "", roleConfigId: "coder", kind: "codex-cli" as const }));
  const both = [drew!, taylor!];
  const skillMentions = [{ skillId: "accord" }] as Payloads["message.created"]["skillMentions"];
  const refusal = (content: string) => messageRefusal(sendMessage({ id: "c", members: both }, [], { content, skillMentions }), both);
  assert.match(refusal("@drew @taylor /accord")!, /runs on a single member/);
  assert.match(refusal("@drwe /accord")!, /runs on a single member/);
  assert.equal(refusal("@drew /accord"), undefined);
  const goal = (content: string) => messageRefusal(startChat({ title: "New", participants: both }, { content }), both);
  assert.match(goal("@drew @taylor /goal review this")!, /exactly one/);
  assert.equal(goal("@drew /goal review this"), undefined);
});

test("a file the browser names no type for has the one of its name", async () => {
  const server = { health: async () => ({ fileAttachmentsSupported: true }), upload: async () => ({}) } as unknown as Parameters<typeof uploadFiles>[0];
  assert.equal((await uploadFiles(server, withFile("", "plan.md"), () => true))!.fileAttachments[0]?.mimeType, "text/markdown");
  const picture = withFile("", "x/Снимок 🖼.png");
  Object.assign(picture.payload.attachments![0]!, { kind: "image", mimeType: "image/png" });
  assert.equal((await uploadFiles(server, picture, () => true))!.imageAttachments[0]?.filename, "Снимок 🖼.png", "a picture's name goes as it is, without its folders");
});

test("a chat the server refused to make is not there to be read", () => {
  const [create] = startChat({ title: "New", participants: [] });
  const entries = (status: QueueEntry["status"]) => [{ ...create, status }] as QueueEntry[];
  const { conversationId } = create ?? assert.fail();
  assert.deepEqual([isUnmade(entries("refused"), conversationId), isUnmade(entries("acked"), conversationId)], [true, false]);
});
