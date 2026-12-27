// The chat composer's field takes the keyboard when its chat asked for it
// (Fork to new chat opens its chat with the composer focused). That goes
// through a ref to the field, which the shared Textarea must hand on (React
// 18 gives a function component no `ref` prop).
import assert from "node:assert/strict";
import test from "node:test";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";

import { Textarea } from "@/components/ui/textarea";
import { TooltipProvider } from "@/components/ui/tooltip";
import { chatDraftKey, draftKey, storedDraft } from "../../app/composer-draft-store";
import { composerCaret, requestComposerFocus, takeComposerFocusRequest } from "../../app/composer-focus-request";
import { ResizableTextarea } from "../primitives";
import { ChatComposer, type ChatComposerProps } from "./chat-composer";
import { addPickedElementToChat } from "../browser/picked-element-draft";
import { insertFileMentionAt } from "./chat-composer-draft-utils";
import type { PendingChatImage } from "./use-chat-composer-images";

const noop = (): void => undefined;
// The bridge answers nothing; its subscriptions hand back a way to stop.
(window as unknown as { consensus: unknown }).consensus = new Proxy({}, {
  get: (_target, name) => (String(name).startsWith("on") ? () => noop : async () => undefined)
});

function composerProps(overrides: Partial<ChatComposerProps>): ChatComposerProps {
  return {
    participants: [],
    savedPrompts: [],
    draftKey: "chat:focus-test",
    draft: "",
    placeholder: "Message",
    isRunning: false,
    renderParticipantAvatar: () => null,
    participantRoleLabel: () => "Member",
    onDraftChange: noop,
    onSend: () => true,
    ...overrides
  };
}

function mount(): { render: (props: ChatComposerProps) => Promise<void>; field: () => HTMLTextAreaElement; unmount: () => Promise<void> } {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  return {
    render: async (props) => {
      await act(async () => { root.render(<TooltipProvider><ChatComposer {...props} /></TooltipProvider>); });
    },
    field: () => host.querySelector("textarea")!,
    unmount: async () => {
      await act(async () => { root.unmount(); });
      host.remove();
    }
  };
}

test("the shared text fields hand their ref to the textarea", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const plain = createRef<HTMLTextAreaElement>();
  const resizable = createRef<HTMLTextAreaElement>();
  await act(async () => {
    root.render(<><Textarea ref={plain} /><ResizableTextarea ref={resizable} maxHeight={200} /></>);
  });
  assert.ok(plain.current instanceof HTMLTextAreaElement, "Textarea");
  assert.ok(resizable.current instanceof HTMLTextAreaElement, "ResizableTextarea, through Textarea");
  await act(async () => { root.unmount(); });
  host.remove();
});

test("the chat's main composer takes the keyboard once its chat asked for it, and at no other time", async () => {
  const elsewhere = document.createElement("input");
  document.body.append(elsewhere);
  const composer = mount();
  try {
    await composer.render(composerProps({ conversationId: "chat-a", takesFocusRequests: true }));
    assert.notEqual(document.activeElement, composer.field(), "a chat opened as usual leaves the keyboard where it was");

    // Fork to new chat asks before its chat opens; the chat's composer takes it.
    requestComposerFocus("chat-b");
    await composer.render(composerProps({ conversationId: "chat-b", takesFocusRequests: true }));
    assert.equal(document.activeElement, composer.field(), "the new chat's composer is focused");

    // Asked once: typing in another field is never interrupted afterwards.
    elsewhere.focus();
    await composer.render(composerProps({ conversationId: "chat-b", takesFocusRequests: true, draft: "typed" }));
    assert.equal(document.activeElement, elsewhere, "a later render does not take the keyboard back");
    await composer.render(composerProps({ conversationId: "chat-a", takesFocusRequests: true }));
    await composer.render(composerProps({ conversationId: "chat-b", takesFocusRequests: true }));
    assert.equal(document.activeElement, elsewhere, "nor does opening the chat again");
  } finally {
    await composer.unmount();
    elsewhere.remove();
  }
});

test("a composer that does not take a chat's request (a member's) leaves it for the chat's main composer", async () => {
  const member = mount();
  const main = mount();
  try {
    requestComposerFocus("chat-c");
    await member.render(composerProps({ conversationId: "chat-c" }));
    assert.notEqual(document.activeElement, member.field());
    await main.render(composerProps({ conversationId: "chat-c", takesFocusRequests: true }));
    assert.equal(document.activeElement, main.field(), "the main composer still gets it");
  } finally {
    await member.unmount();
    await main.unmount();
  }
});

test("a request for the chat already on screen is taken at once, by its main composer only", async () => {
  const elsewhere = document.createElement("input");
  document.body.append(elsewhere);
  const member = mount();
  const main = mount();
  try {
    await member.render(composerProps({ conversationId: "chat-d" }));
    await main.render(composerProps({ conversationId: "chat-d", takesFocusRequests: true }));
    elsewhere.focus();
    // Its fork's notice, Open, while the fork is already open.
    await act(async () => { requestComposerFocus("chat-d"); });
    assert.equal(document.activeElement, main.field(), "the main composer takes the keyboard at once");
    // A request for another chat leaves this one alone.
    elsewhere.focus();
    await act(async () => { requestComposerFocus("chat-e"); });
    assert.equal(document.activeElement, elsewhere);
    assert.ok(takeComposerFocusRequest("chat-e"), "kept for chat-e's own composer");
  } finally {
    await member.unmount();
    await main.unmount();
    elsewhere.remove();
  }
});

test("a file mention goes where the caret is, spaced as the @ search spaces one, the caret after it", () => {
  const cases: Array<[draft: string, at: number, result: string, caret: number]> = [
    ["", 0, "#a.ts ", 6],
    ["fix", 3, "fix #a.ts ", 10],
    ["fix this", 3, "fix #a.ts this", 10],
    ["fix this", 4, "fix #a.ts this", 10],
    ["fix this", 1, "f #a.ts ix this", 8],
    ["line\nnext", 5, "line\n#a.ts next", 11]
  ];
  for (const [draft, at, result, caret] of cases) {
    assert.deepEqual(insertFileMentionAt(draft, "a.ts", at), { value: result, caret }, `${JSON.stringify(draft)} at ${at}`);
  }
});

test("Add to chat: the main composer tells its caret once the User has been in it, and the request puts the caret after the mention", async () => {
  const elsewhere = document.createElement("input");
  document.body.append(elsewhere);
  const composer = mount();
  const render = (conversationId: string, draft: string): Promise<void> => composer.render(composerProps({ conversationId, takesFocusRequests: true, draft }));
  try {
    await render("chat-f", "fix this bug");
    assert.equal(composerCaret("chat-f"), undefined, "never focused: the mention goes at the end");
    composer.field().focus();
    composer.field().setSelectionRange(4, 4);
    elsewhere.focus();
    assert.equal(composerCaret("chat-f"), 4, "kept while the keyboard is in the tree's menu");
    const added = insertFileMentionAt("fix this bug", "src/a.ts", 4);
    await render("chat-f", added.value);
    await act(async () => { requestComposerFocus("chat-f", added.caret); });
    assert.equal(document.activeElement, composer.field());
    assert.deepEqual([composer.field().selectionStart, composer.field().selectionEnd, added.value.slice(0, added.caret)], [14, 14, "fix #src/a.ts "]);
    elsewhere.focus();
    await render("chat-g", "other");
    assert.deepEqual([composerCaret("chat-g"), composerCaret("chat-f")], [undefined, undefined], "another chat in the same field starts without one");
  } finally {
    await composer.unmount();
    elsewhere.remove();
  }
});

test("while its member works, Enter sends and waits, Cmd+Enter sends now, and Enter with nothing typed sends what waits", async () => {
  const composer = mount();
  const did: string[] = [];
  const sendNow = { runId: "run-1", waiting: true, onSendNow: () => { did.push("now"); } };
  const key = async (init: KeyboardEventInit): Promise<void> => {
    await act(async () => { composer.field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
  };
  const render = (extra: Partial<ChatComposerProps>): Promise<void> => composer.render(composerProps({ onSend: () => { did.push("sent"); return true; }, ...extra }));
  try {
    await render({ draft: "And the docs?", sendNow });
    await key({});
    assert.deepEqual(did.splice(0), ["sent"], "it waits for the member to take it");
    await key({ metaKey: true });
    assert.deepEqual(did.splice(0), ["sent", "now"], "what is being written makes way once the message is sent");
    await key({ ctrlKey: true });
    assert.deepEqual(did.splice(0), ["sent", "now"]);
    await render({ draft: "", sendNow });
    await key({});
    assert.deepEqual(did.splice(0), [], "the press after a message went is not another one");
    await new Promise((resolve) => setTimeout(resolve, 850));
    await key({ repeat: true });
    assert.deepEqual(did.splice(0), [], "nor is the key held");
    await key({});
    assert.deepEqual(did.splice(0), ["now"]);
    await render({ draft: "", sendNow: { ...sendNow, waiting: false } });
    await key({});
    await key({ metaKey: true });
    assert.deepEqual(did.splice(0), [], "nothing typed and nothing waiting: nothing is interrupted");
    await render({ draft: "Hello" });
    await key({ metaKey: true });
    assert.deepEqual(did.splice(0), ["sent"], "the member is free: it just sends");
    let ended = (): void => undefined;
    await render({ draft: "Hello", sendNow, onSend: async () => { await new Promise<void>((resolve) => { ended = resolve; }); did.push("sent"); return true; } });
    await key({ metaKey: true });
    await render({ draft: "", sendNow: { ...sendNow, runId: "run-2" } });
    await act(async () => { ended(); });
    assert.deepEqual(did.splice(0), ["sent"], "the reply it was to interrupt ended meanwhile: the next one is left alone");
    await render({ draft: "Hello", sendNow, onSend: () => false });
    await key({ metaKey: true });
    assert.deepEqual(did.splice(0), [], "a message that was not sent interrupts nothing");
  } finally {
    await composer.unmount();
  }
});

test("a send that fails gives back its elements and keeps the one picked meanwhile", async () => {
  const composer = mount();
  const pick = (selector: string): Promise<void> => act(async () => addPickedElementToChat({ conversationId: "chat-fail", url: "https://example.com/", selector, html: "<p>" }));
  const picked = (): (string | undefined)[] => storedDraft<PendingChatImage[]>(draftKey("images", chatDraftKey("chat-fail")), []).map((item) => item.element?.selector);
  let fail = (): void => undefined;
  try {
    await pick("#sent");
    await composer.render(composerProps({ conversationId: "chat-fail", draftKey: chatDraftKey("chat-fail"), draft: "Hello", onSend: () => new Promise((resolve) => { fail = () => resolve(false); }) }));
    await act(async () => { composer.field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    assert.deepEqual(picked(), [], "on its way");
    await pick("#meanwhile");
    await act(async () => { fail(); });
    assert.deepEqual(picked(), ["#sent", "#meanwhile"]);
  } finally {
    await composer.unmount();
  }
});
