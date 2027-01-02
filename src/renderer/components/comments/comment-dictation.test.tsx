import assert from "node:assert/strict";
import test from "node:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { fileCommentPlace } from "../../../shared/chatComments";
import type { ChatAppToolApproval, ChatClaudePlanApprovalRequest, ChatComment, ChatCommentsRequest, ChatParticipant, ChatUserQuestionSet } from "../../../shared/types";
import { draftKey, isEmptyDraftList, setStoredDraft } from "../../app/composer-draft-store";
import { ChatClaudePlanApprovalCard } from "../chat/chat-claude-plan-approval-card";
import type { TaskRecord } from "../../../shared/tasks";
import { ChatQueuedMessageEditor } from "../chat/chat-queue";
import { ChatUserQuestionCard } from "../chat/chat-user-question-card";
import { READY, installFakes } from "../chat/dictation-harness.test";
import { ChatQueueEditContext, type QueueEditor } from "../chat/use-queued-message-edit";
import { BoardTaskNotes } from "../tasks/board/board-task-text";
import { TaskComments } from "../tasks/task-comments";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { CommentBox } from "./comment-box";
import { useChatComments } from "./use-chat-comments";
import { useCommentDrafts, type CommentDraft } from "./use-comment-drafts";

const MAIN = [{ id: "main", handle: "main", roleConfigId: "main-session", kind: "claude-code" }] as unknown as ChatParticipant[];
const comment = (id: string, text: string): ChatComment => ({ id, to: "main", text, createdAt: "2027-01-02T12:00:00.000Z", place: fileCommentPlace({ path: "/p/a.txt", displayPath: "a.txt" }, [{ new: 2, text: "two" }]) });
const settle = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 20)); });

let chats = 0;

/** The boxes of a chat's comments, with its real batch; `waiting`: in the batch already. */
async function mount(t: test.TestContext, waiting: ChatComment[] = []) {
  const fakes = installFakes(READY);
  const requests: ChatCommentsRequest[] = [];
  const conversation = { id: `spoken-${chats += 1}`, metadata: { waitingComments: waiting, sentComments: [] } };
  Object.assign(window.consensus, { chatComments: async (request: ChatCommentsRequest) => { requests.push(request); return { waiting, sent: [] }; } });
  let chat!: ChatCommentsView;
  let open!: (draft: CommentDraft) => void;
  let show!: (isShown: boolean) => void;
  const Boxes = (): JSX.Element => {
    const { drafts, change, close, ...rest } = useCommentDrafts(conversation.id);
    open = rest.open;
    return <>{drafts.map((draft) => <CommentBox key={draft.id} draft={draft} onChange={(next) => change(draft.id, next)} onClose={() => close(draft.id)} />)}</>;
  };
  const Stand = (): JSX.Element => {
    chat = useChatComments({ conversation, participants: MAIN, names: undefined, papers: [] });
    const [isShown, setShown] = useState(true);
    show = setShown;
    return <TooltipProvider><ChatCommentsContext.Provider value={chat}>{isShown && <Boxes />}</ChatCommentsContext.Provider></TooltipProvider>;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  await act(async () => root.render(<Stand />));
  await settle();
  const press = async (label: string): Promise<void> => {
    const button = [...host.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === label && !item.disabled);
    assert.ok(button, label);
    await act(async () => button.click());
    await settle();
  };
  const hear = async (text: string | Error): Promise<void> => {
    const { resolve, reject } = fakes.transcribe.at(-1)!;
    await act(async () => { if (text instanceof Error) reject(text); else resolve({ text, language: "en" }); });
    await settle();
  };
  return {
    host, press, hear, fakes, boxes: () => [...host.querySelectorAll("textarea")],
    conversationId: conversation.id,
    send: (batch: string) => act(async () => void chat.send({ batch })),
    sendRefused: (batch: string) => act(() => assert.rejects(chat.send({ batch }), /Another dictation is in progress/)),
    show: async (isShown: boolean) => { await act(async () => show(isShown)); await settle(); },
    open: (draft: CommentDraft) => act(async () => open(draft)),
    went: () => requests.map(({ action, ...request }) => `${action} ${"comment" in request && request.comment ? request.comment.text : ""}`.trim())
  };
}

test("words dictated into a comment stand at its caret, and Add comment waits for them", async (t) => {
  const stand = await mount(t);
  await stand.open(comment("one", "Fix now"));
  stand.boxes()[0]!.setSelectionRange(4, 4);
  await stand.press("Dictate");
  await stand.press("Add comment");
  assert.deepEqual(stand.went(), [], "not before its words are here");
  await stand.hear("this line");
  assert.deepEqual(stand.went(), ["save Fix this line now"]);
  assert.equal(stand.boxes().length, 0);
});

test("a comment whose words could not be made out is not sent, and says so", async (t) => {
  const stand = await mount(t);
  await stand.open(comment("one", ""));
  await stand.press("Dictate");
  await stand.press("Send");
  await stand.hear(new Error("The engine stopped."));
  assert.deepEqual(stand.went(), []);
  assert.match(stand.host.textContent!, /The engine stopped\./);
});

test("an empty box she dictates into stays as another one opens", async (t) => {
  const stand = await mount(t);
  await stand.open(comment("one", ""));
  await stand.press("Dictate");
  await stand.open(comment("two", ""));
  await stand.press("Stop dictation and insert text");
  await stand.hear("Said");
  assert.deepEqual(stand.boxes().map(({ value }) => value), ["Said", ""]);
  await stand.open(comment("three", ""));
  assert.deepEqual(stand.boxes().map(({ value }) => value), ["Said", ""], "one left empty gives way");
});

test("words still being made out as a comment's box goes are added to it, sent too; Cancel drops them", async (t) => {
  const stand = await mount(t);
  await stand.open(comment("one", "First"));
  await stand.press("Dictate");
  await stand.show(false);
  await stand.hear("and last");
  await stand.show(true);
  assert.deepEqual(stand.boxes().map(({ value }) => value), ["First and last"]);
  await stand.press("Dictate");
  await stand.press("Cancel");
  assert.equal(stand.boxes().length, 0);
  await stand.open(comment("two", "Second"));
  await stand.press("Dictate");
  await stand.press("Send");
  await stand.show(false);
  await stand.hear("and sent");
  assert.deepEqual(stand.went(), ["send Second and sent"], "on its way as its box went");
  assert.ok(stand.fakes.tracks.every(({ stopped }) => stopped));
});

test("what another window dictates into is not sent without it, and its empty box stays", async (t) => {
  const stand = await mount(t, [comment("one", "Old")]);
  const held = ["files", "theirs"].map((name) => ({ name: `accordagents-dictation ${name}` }));
  Object.defineProperty(navigator, "locks", { configurable: true, value: { query: async () => ({ held }) } });
  t.after(() => { Reflect.deleteProperty(navigator, "locks"); });
  await stand.sendRefused("files");
  assert.deepEqual(stand.went(), []);
  await act(async () => setStoredDraft<readonly CommentDraft[]>(draftKey("comments", `files:${stand.conversationId}`), ["theirs", "left"].map((id) => comment(id, "")), [], isEmptyDraftList));
  await stand.open(comment("mine", "Mine"));
  await settle();
  assert.deepEqual(stand.boxes().map(({ value }) => value), ["", "Mine"]);
});

test("Send all takes with it what she is dictating into a comment that waits", async (t) => {
  const stand = await mount(t, [comment("one", "Old")]);
  await stand.open({ ...comment("one", "Old"), editing: "place" });
  await stand.press("Dictate");
  await stand.send("files");
  await stand.hear("and new");
  assert.deepEqual(stand.went(), ["save Old and new", "send"]);
});

/** A card of the chat that asks her, answered with the last argument of its answer. */
async function mountCard(t: test.TestContext, card: (onRespond: (...given: unknown[]) => Promise<void>) => JSX.Element) {
  const fakes = installFakes(READY);
  const answers: unknown[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  await act(async () => root.render(<TooltipProvider>{card(async (...given) => void answers.push(given.at(-1)))}</TooltipProvider>));
  await settle();
  const find = (selector: string): HTMLElement => host.querySelector<HTMLElement>(selector)!;
  const press = async (selector: string): Promise<void> => { await act(async () => find(selector).click()); await settle(); };
  const hear = async (text: string): Promise<void> => { await act(async () => fakes.transcribe.at(-1)!.resolve({ text, language: "en" })); await settle(); };
  return { host, answers, find, press, hear, close: () => act(async () => root.unmount()) };
}
const approvalOf = (request: unknown): ChatAppToolApproval => ({
  id: "ask", status: "pending", requesterHandle: "main", requesterParticipantId: "main", createdAt: "2027-01-02T12:00:00.000Z", request
}) as unknown as ChatAppToolApproval;

test("Submit of a question card goes with the words dictated into its own answer", async (t) => {
  const set = { kind: "userQuestion", questions: [{ id: "q", question: "Which?", header: "", options: [], multiSelect: false, allowsOther: true }] } as unknown as ChatUserQuestionSet;
  const card = await mountCard(t, (onRespond) => <ChatUserQuestionCard approval={approvalOf(set)} question={set} participants={MAIN} submitting={false} onRespond={onRespond} />);
  let inputs = 0;
  card.host.addEventListener("input", () => { inputs += 1; });
  assert.ok((card.find(".chat-approval-submit") as HTMLButtonElement).disabled);
  await card.press("[data-testid=composer-dictation-start]");
  await card.press(".chat-approval-submit");
  await card.hear("The second");
  assert.deepEqual(card.answers, [{ q: { selected: [], other: "The second" } }]);
  assert.equal(inputs, 1, "guarded as typed text is (unsaved-text.ts)");
});

test("Enter on the rows of a plan waits for what she dictates to No, and sends nothing when none of it was heard", async (t) => {
  const request = { kind: "toolPermission", agentMode: "plan", toolName: "ExitPlanMode", planApproval: { plan: "x" } } as unknown as ChatClaudePlanApprovalRequest;
  const card = await mountCard(t, (onRespond) => <ChatClaudePlanApprovalCard approval={approvalOf(request)} request={request} participants={MAIN} submitting={false} onRespond={onRespond} />);
  const enter = async (): Promise<void> => { await act(async () => void card.find("[role=listbox]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))); await settle(); };
  await card.press("[data-plan-option-id=no]");
  for (const words of ["", "Smaller steps"]) {
    await card.press("[data-testid=composer-dictation-start]");
    await enter();
    assert.deepEqual(card.answers, []);
    await card.hear(words);
  }
  assert.deepEqual(card.answers, [{ optionId: "no", feedback: "Smaller steps" }]);
});

test("a comment under a task goes with the words dictated into it", async (t) => {
  const card = await mountCard(t, (onChanged) => <TaskComments task={{ id: "task", comments: [] } as unknown as TaskRecord} onChanged={() => void onChanged("read again")} />);
  const sent: string[] = [];
  Object.assign(window.consensus, { tasksRequest: async ({ body }: { body: string }) => { sent.push(body); return { ok: true, value: {} }; } });
  await card.press("[data-testid=composer-dictation-start]");
  await card.press("[data-testid=task-comment-send]");
  assert.deepEqual(sent, []);
  await card.hear("Almost done");
  assert.deepEqual([sent, card.answers, card.find("textarea").textContent], [["Almost done"], ["read again"], ""]);
  // Sent, and the task closed while its words were being made out.
  await card.press("[data-testid=composer-dictation-start]");
  await card.press("[data-testid=task-comment-send]");
  await card.close();
  await card.hear("Done now");
  assert.deepEqual(sent, ["Almost done", "Done now"]);
});

test("Save of a queued message and of a task's description waits for the words dictated into it", async (t) => {
  const queued = await mountCard(t, (onSave) => (
    <ChatQueueEditContext.Provider value={{ save: (content: string) => onSave(content), cancel: () => undefined } as unknown as QueueEditor}>
      <ChatQueuedMessageEditor edit={{ messageId: "m", phase: "editing", content: "First" }} original="First" />
    </ChatQueueEditContext.Provider>
  ));
  await queued.press("[data-testid=composer-dictation-start]");
  await queued.press("[data-testid=chat-queued-editor-save]");
  assert.deepEqual(queued.answers, []);
  await queued.hear("and second");
  assert.deepEqual(queued.answers, ["First and second"]);

  const described = await mountCard(t, (rewrite) => <BoardTaskNotes task={{ id: "task", notes: "" } as unknown as TaskRecord} rewrite={async (_field, _seen, text) => { await rewrite(text); return undefined; }} />);
  await described.press(".task-add");
  await described.press("[data-testid=composer-dictation-start]");
  await described.press("[type=submit]");
  await described.hear("It lags");
  assert.deepEqual([described.answers, described.host.querySelector("form")], [["It lags"], null]);
});
