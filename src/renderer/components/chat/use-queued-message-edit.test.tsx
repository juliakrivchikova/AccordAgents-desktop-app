// The queue's pencil (the User, 2026-12-18): her queued message is edited
// where it stands while it waits; Save writes it, Esc lets it go as it was, a
// refusal keeps her text to copy, and leaving the chat mid-edit cancels it.
import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, create } from "react-test-renderer";

import type { EditQueuedMessageRequest, EditQueuedMessageResult } from "../../../shared/types";
import { QueueEditor, useQueueEditor } from "./use-queued-message-edit";

function bridge(answer: (request: EditQueuedMessageRequest) => EditQueuedMessageResult | Promise<EditQueuedMessageResult>): string[] {
  const calls: string[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    editQueuedMessage: async (request: EditQueuedMessageRequest) => {
      calls.push(`${request.action}:${request.conversationId}:${request.messageId}${request.content ? `:${request.content}` : ""}${request.editId ? `#${request.editId}` : ""}`);
      return answer(request);
    }
  };
  return calls;
}

const held = (request: EditQueuedMessageRequest): EditQueuedMessageResult => request.action === "hold" ? { ok: true, content: "fix the header" } : { ok: true };

test("her queued message is edited where it stands: Save writes it, Esc lets it go as it was, a second pencil ends the first edit", async () => {
  const calls = bridge(held);
  const editor = new QueueEditor("c1");
  await editor.start("m1");
  assert.deepEqual(editor.of("m1"), { messageId: "m1", phase: "editing", content: "fix the header" });
  await editor.save("fix the footer");
  assert.equal(editor.of("m1"), undefined);
  await editor.start("m1");
  await editor.start("m2");
  assert.equal(editor.of("m1"), undefined);
  editor.cancel();
  assert.deepEqual(calls, ["hold:c1:m1", "save:c1:m1:fix the footer", "hold:c1:m1", "cancel:c1:m1", "hold:c1:m2", "cancel:c1:m2"]);
});

test("a refused save keeps her text to copy; Close sends nothing more; one cancelled while held is let go once held", async () => {
  const late = "This message was already taken.";
  let release!: () => void;
  const calls = bridge((request) => request.action === "save" ? { ok: false, reason: late }
    : request.messageId === "m2" ? new Promise((resolve) => { release = () => resolve(held(request)); }) : held(request));
  const editor = new QueueEditor("c1");
  await editor.start("m1");
  await editor.save("fix the footer");
  assert.deepEqual(editor.of("m1"), { messageId: "m1", phase: "refused", content: "fix the footer", reason: late });
  editor.cancel();
  const holding = editor.start("m2");
  assert.equal(editor.of("m2")?.phase, "holding");
  editor.cancel();
  release();
  await holding;
  assert.deepEqual(calls, ["hold:c1:m1", "save:c1:m1:fix the footer", "hold:c1:m2", "cancel:c1:m2"]);
});

test("leaving the chat mid-edit lets the message go as it was", async () => {
  const calls = bridge(held);
  const harness = {} as { editor: QueueEditor; open: (id: string) => void };
  function Harness(): null {
    const [open, setOpen] = useState("c1");
    harness.editor = useQueueEditor(open, []);
    harness.open = setOpen;
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  act(() => { renderer = create(<Harness />); });
  await act(async () => harness.editor.start("m1"));
  await act(async () => harness.open("c2"));
  assert.deepEqual(calls, ["hold:c1:m1", "cancel:c1:m1"]);
  act(() => renderer.unmount());
});

test("a member on another device answers on her message: a refused edit ends with why, her text kept; a saved one closes; one taken after Save is too late", async () => {
  let edits = 0;
  const calls = bridge((request) => request.action === "hold" ? { ok: true, content: "fix the header", editId: `e${++edits}` } : { ok: true });
  const editor = new QueueEditor("c1");
  editor.watch([{ id: "m1", queued: true }]);
  await editor.start("m1");
  assert.equal(editor.of("m1")?.phase, "editing", "nothing said yet: she edits on");
  const inItsQueue = "It is already with the agent, in its own queue: remove it from the queue and send it again instead.";
  editor.watch([{ id: "m1", queued: true, answer: { editId: "e1", states: { p2: "refused" }, reason: inItsQueue } }]);
  assert.deepEqual(editor.of("m1"), { messageId: "m1", phase: "refused", content: "fix the header", editId: "e1", reason: inItsQueue });
  editor.cancel();
  await editor.start("m1");
  await editor.save("fix the footer");
  assert.equal(editor.of("m1")?.phase, "saving", "until that device answers");
  editor.watch([{ id: "m1", queued: true, answer: { editId: "e2", states: { p2: "saved" } } }]);
  assert.equal(editor.of("m1"), undefined);
  await editor.start("m1");
  await editor.save("fix the sidebar");
  editor.watch([{ id: "m1", queued: false, answer: { editId: "e3", states: { p2: "refused" }, reason: "This message was already taken." } }]);
  assert.deepEqual(editor.of("m1"), { messageId: "m1", phase: "refused", content: "fix the sidebar", editId: "e3", reason: "It was already taken as it was: copy your edit to send it again." });
  assert.deepEqual(calls, ["hold:c1:m1", "cancel:c1:m1#e1", "hold:c1:m1", "save:c1:m1:fix the footer#e2", "hold:c1:m1", "save:c1:m1:fix the sidebar#e3"]);
});
