// The queue's pencil (the User, 2026-12-18): her queued message is edited in
// the composer while it waits; what she was typing comes back after, an edit
// that came too late stays, and leaving the chat mid-edit lets the message go
// as it was without touching the draft of the chat she opened.
import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, create } from "react-test-renderer";

import type { EditQueuedMessageRequest, EditQueuedMessageResult } from "../../../shared/types";
import type { QueueEditState } from "./chat-composer-queue";
import { useQueuedMessageEdit } from "./use-queued-message-edit";

function bridge(answer: (request: EditQueuedMessageRequest) => EditQueuedMessageResult): string[] {
  const calls: string[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    editQueuedMessage: async (request: EditQueuedMessageRequest) => {
      calls.push(`${request.action}:${request.conversationId}:${request.messageId}${request.content ? `:${request.content}` : ""}${request.editId ? `#${request.editId}` : ""}`);
      return answer(request);
    }
  };
  return calls;
}

function mount(drafts: Map<string, string>) {
  const harness = {} as { edit: ReturnType<typeof useQueuedMessageEdit>; open: (id: string) => void; type: (value: string) => void;
    answer: (states: QueueEditState[]) => void };
  function Harness(): null {
    const [open, setOpen] = useState("c1");
    const [states, setStates] = useState<QueueEditState[]>([{ id: "m1", queued: true }]);
    const [, redraw] = useState(0);
    const onDraftChange = (value: string): void => { drafts.set(open, value); redraw((count) => count + 1); };
    harness.edit = useQueuedMessageEdit(open, drafts.get(open) ?? "", onDraftChange, states);
    harness.open = setOpen;
    harness.answer = setStates;
    harness.type = onDraftChange;
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  act(() => { renderer = create(<Harness />); });
  return { harness, unmount: () => act(() => renderer.unmount()) };
}

const held = (request: EditQueuedMessageRequest): EditQueuedMessageResult => request.action === "hold" ? { ok: true, content: "fix the header" } : { ok: true };

test("her queued message is edited in the composer; Save or Esc puts back what she was typing", async () => {
  const calls = bridge(held);
  const drafts = new Map([["c1", "half a thought"]]);
  const { harness, unmount } = mount(drafts);
  await act(async () => harness.edit.start("m1"));
  assert.equal(drafts.get("c1"), "fix the header");
  assert.equal(harness.edit.editing, "m1");
  await act(async () => assert.equal(await harness.edit.save("fix the footer"), true));
  assert.equal(drafts.get("c1"), "half a thought");
  assert.equal(harness.edit.editing, undefined);
  await act(async () => harness.edit.start("m1"));
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  assert.equal(drafts.get("c1"), "half a thought");
  assert.deepEqual(calls, ["hold:c1:m1", "save:c1:m1:fix the footer", "hold:c1:m1", "cancel:c1:m1"]);
  unmount();
});

test("pictures added while editing are refused and kept; an edit that came too late stays in the composer", async () => {
  const late = "It was already taken as it was: your edit stays in the composer.";
  const calls = bridge((request) => request.action === "save" ? { ok: false, reason: late } : held(request));
  const drafts = new Map([["c1", "half a thought"]]);
  const { harness, unmount } = mount(drafts);
  await act(async () => harness.edit.start("m1"));
  await act(async () => assert.equal(await harness.edit.save("fix the footer", 1), false));
  assert.match(harness.edit.refusal ?? "", /Only the text/);
  assert.equal(harness.edit.editing, "m1", "still editing");
  act(() => harness.type("fix the footer"));
  await act(async () => assert.equal(await harness.edit.save("fix the footer"), false));
  assert.equal(harness.edit.refusal, late);
  assert.equal(drafts.get("c1"), "fix the footer", "her edit is not lost");
  assert.deepEqual(calls, ["hold:c1:m1", "save:c1:m1:fix the footer"]);
  unmount();
});

test("leaving the chat mid-edit lets the message go as it was and puts her draft back there, not in the chat she opened", async () => {
  const calls = bridge(held);
  const drafts = new Map([["c1", "half a thought"], ["c2", "another chat"]]);
  const { harness, unmount } = mount(drafts);
  await act(async () => harness.edit.start("m1"));
  await act(async () => harness.open("c2"));
  assert.deepEqual(calls, ["hold:c1:m1", "cancel:c1:m1"]);
  assert.equal(drafts.get("c1"), "half a thought");
  assert.equal(drafts.get("c2"), "another chat");
  assert.equal(harness.edit.editing, undefined);
  unmount();
});

test("a member on another device answers on her message: a refused edit ends with why and stays in the composer; a refused save comes back to it", async () => {
  let edits = 0;
  const calls = bridge((request) => request.action === "hold" ? { ok: true, content: "fix the header", editId: `e${++edits}` } : { ok: true });
  const drafts = new Map([["c1", "half a thought"]]);
  const { harness, unmount } = mount(drafts);
  await act(async () => harness.edit.start("m1"));
  act(() => harness.answer([{ id: "m1", queued: true }]));
  assert.equal(harness.edit.editing, "m1", "nothing said yet: she edits on");
  const inItsQueue = "It is already with the agent, in its own queue: remove it from the queue and send it again instead.";
  await act(async () => harness.answer([{ id: "m1", queued: true, answer: { editId: "e1", states: { p2: "refused" }, reason: inItsQueue } }]));
  assert.equal(harness.edit.editing, undefined);
  assert.equal(harness.edit.refusal, inItsQueue);
  assert.equal(drafts.get("c1"), "fix the header", "her edit is not lost");
  act(() => harness.type(""));
  await act(async () => harness.edit.start("m1"));
  await act(async () => assert.equal(await harness.edit.save("fix the footer"), true));
  assert.equal(drafts.get("c1"), "", "saved: what she was typing comes back");
  await act(async () => harness.answer([{ id: "m1", queued: false, answer: { editId: "e2", states: { p2: "refused" }, reason: "This message was already taken." } }]));
  assert.equal(harness.edit.refusal, "It was already taken as it was: your edit stays in the composer.");
  assert.equal(drafts.get("c1"), "fix the footer", "too late there: her text comes back to the composer");
  assert.deepEqual(calls, ["hold:c1:m1", "cancel:c1:m1#e1", "hold:c1:m1", "save:c1:m1:fix the footer#e2"]);
  unmount();
});
