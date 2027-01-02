import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { ArtifactResult, ArtifactSummary, ChatComment, ChatParticipant, Conversation, DecisionComment, PublishedArtifactReadResult } from "../../../shared/types";
import { draftKey, isEmptyDraftList, setStoredDraft, storedDraft } from "../../app/composer-draft-store";
import { lastPaperStep } from "../artifacts/paper-steps";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { CommentItem } from "./comment-item";
import { useArtifactComments, type ArtifactComments } from "./use-artifact-comments";
import { useChatComments } from "./use-chat-comments";
import type { CommentDraft } from "./use-comment-drafts";
import { waitingRows } from "./waiting-rows-model";

const TEXT = "Saved as a file.";
const members = [{ id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } }, { id: "ann", handle: "ann", name: "Export", provider: { kind: "codex-cli" } }, { id: "bo", handle: "bo", name: "Review", provider: { kind: "codex-cli" } }] as ChatCommentsView["members"];

test("a comment on a paper is for its owner whoever saved the last version, for the member she picks, and for the main session once the owner has left", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const sent: ChatComment[] = [];
  let waiting: ChatComment[] = [];
  let comments: ArtifactComments | undefined;
  const Paper = ({ owner, author, version }: { owner: string; author: string; version: number }): JSX.Element => {
    comments = useArtifactComments({ summary: { id: "paper", name: "Export", owner }, version: { version, author }, history: [{ version, author }] } as PublishedArtifactReadResult, TEXT);
    return <>{comments!.items.map((item) => <CommentItem key={item.id} item={item} comments={comments!} />)}</>;
  };
  const show = (version: number, author: string, owner = "@Ann") => act(async () => {
    const view: ChatCommentsView = {
      conversationId: "paper-chat", members, waiting, sent: [], signs: () => [], keepsAnswers: () => false, recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (comment) => { waiting = [...waiting, comment]; }, remove: async () => undefined, send: async ({ comment }) => { sent.push(comment!); return true; }
    };
    root.render(<ChatCommentsContext.Provider value={view}><Paper owner={owner} author={author} version={version} /></ChatCommentsContext.Provider>);
  });
  const names = () => host.querySelector(".comment-box [role=combobox]")?.textContent;
  const write = async (text: string) => {
    await act(async () => comments!.start({ from: 0, to: 5 }));
    await act(async () => comments!.change(comments!.items.find(({ draft }) => draft)!.id, { text }));
  };
  const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === label)!.click());

  await show(2, "bo");
  await write("Why a file?");
  assert.match(names()!, /Export/);
  await show(3, "main");
  assert.match(names()!, /Export/, "another version changes nothing under what she writes");
  await press("Send");
  await write("Which folder?");
  await press("Add comment");

  await write("Shorter");
  await act(async () => comments!.change(comments!.items.find(({ draft }) => draft)!.id, { to: "bo" }));
  await show(4, "ann");
  assert.match(names()!, /Review/, "her own pick stays");
  await press("Add comment");

  await show(5, "bo", "gone");
  await write("And now?");
  assert.match(names()!, /Main session/);
  await press("Send");
  assert.deepEqual([...sent, ...waiting].map(({ text, to }) => [text, to]), [["Why a file?", "ann"], ["And now?", "main"], ["Which folder?", "ann"], ["Shorter", "bo"]]);
  await act(async () => { root.unmount(); host.remove(); });
});

test("Send all pressed before her answer is in the paper waits for it, and sends nothing when it did not get there", async () => {
  const requests: string[] = [];
  const answers: unknown[] = [];
  let answered: (result: ArtifactResult<PublishedArtifactReadResult>) => void = () => undefined;
  Object.assign(window, { consensus: { answerPaperDecision: ({ answer }: { answer: unknown }) => new Promise((done) => { answers.push(answer); answered = done; }), chatComments: async ({ action }: { action: string }) => { requests.push(action); return {}; } } });
  let chat: ChatCommentsView | undefined;
  const conversation = { id: "chat", metadata: {}, messages: [] } as unknown as Conversation;
  const papers = [{ id: "paper", paper: {} }] as ArtifactSummary[];
  const Chat = (): null => { chat = useChatComments({ conversation, participants: [], names: undefined, papers }); return null; };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Chat />));
  const pick = { id: "a", to: "main", text: "Friday", createdAt: "", place: { kind: "decision", artifactId: "paper", decisionId: "day", question: "Which day?" } } as DecisionComment;
  const press = async (result: Parameters<typeof answered>[0]): Promise<unknown[]> => {
    requests.length = 0;
    const picked = chat!.save(pick).catch(() => undefined);
    const sent = chat!.send({ batch: "paper" }).then(() => "sent", ({ message }: Error) => message);
    await new Promise((done) => setTimeout(done));
    const early = [...requests];
    await act(async () => { answered(result); await picked; });
    return [early, await sent, requests];
  };
  assert.deepEqual(await press({ ok: false, error: { code: "invalid", message: "No connection" } } as never), [[], "No connection", []]);
  assert.deepEqual(await press({ ok: true, value: { lifecycle: "draft" } } as never), [[], "sent", ["send"]]);
  void chat!.save(pick);
  assert.deepEqual([chat!.hasUnsent!("paper"), chat!.hasUnsent!("other"), await chat!.send({ batch: "other" })], [true, false, true], "another paper does not wait for it");
  void chat!.remove("answer paper day");
  assert.deepEqual(answers.slice(-2), [{ words: "Friday" }, null], "taken back while it is on its way");
  await act(async () => root.unmount());
});

/** The chat as the app has it, over what the computer answers. */
async function mountChat(conversation: object, papers: object[], bridge: object): Promise<{ chat: () => ChatCommentsView; unmount: () => Promise<void> }> {
  Object.assign(window, { consensus: bridge });
  let chat: ChatCommentsView | undefined;
  const participants = [{ id: "main", handle: "main", roleConfigId: "main-session" }] as ChatParticipant[];
  const Chat = (): null => { chat = useChatComments({ conversation: conversation as Conversation, participants, names: undefined, papers: papers as ArtifactSummary[] }); return null; };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Chat />));
  return { chat: () => chat!, unmount: () => act(async () => root.unmount()) };
}

test("Publish takes what she is still changing of that paper as it reads now, and a finger called off sends nothing", async () => {
  const on = (id: string): ChatComment => ({ id, to: "main", text: "Old", createdAt: "", place: { kind: "artifact", artifactId: id, name: id, version: 1, passage: { from: 0, to: 1, quote: "S", before: "", after: "" } } });
  const edited = draftKey("comments", "files:publish-chat");
  setStoredDraft<readonly CommentDraft[]>(edited, ["plan", "other"].map((id) => ({ ...on(id), text: "New", editing: "batch" })), [], isEmptyDraftList);
  const requests: unknown[] = [];
  let declined: true | undefined = true;
  const write = (text: string): void => setStoredDraft<readonly CommentDraft[]>(edited, (all) => all.map((draft) => ({ ...draft, text })), [], isEmptyDraftList);
  const { chat, unmount } = await mountChat({ id: "publish-chat", metadata: { waitingComments: ["plan", "other"].map(on) }, messages: [] }, [], {
    chatComments: async ({ action, comment, batch }: { action: string; comment?: ChatComment; batch?: string }) => {
      requests.push([action, comment?.text ?? batch]);
      if (comment?.text === "New") write("New, and more");
      return action === "send" ? { declined } : {};
    }
  });
  assert.equal(await chat().send({ batch: "plan" }), false);
  assert.deepEqual([requests, storedDraft<readonly CommentDraft[]>(edited, []).map(({ id }) => id)], [[["save", "New"], ["save", "New, and more"], ["send", "plan"]], ["other"]]);
  declined = undefined;
  assert.equal(await chat().send({ batch: "plan" }), true);
  await unmount();
});

const place = { kind: "decision", artifactId: "paper", name: "Plan", version: 2, decisionId: "day", question: "Which day?", option: { label: "Friday" } };
/** A paper of this chat with her answer in it, not sent. */
const answeredIn = (conversationId: string) => ({
  lifecycle: "published", summary: { id: "paper", name: "Plan", owner: "main", conversationId, paper: { unsentAnswers: 1 } },
  version: { version: 2, content: "```decision\nid: day\nquestion: Which day?\noption: Friday\noption: Saturday\n```" },
  decisions: [{ id: "day", question: "Which day?", answer: { option: "Friday", at: "2026-12-30T20:00:00.000Z", unsent: true } }]
});

test("an answer that Send all waited for went with it: ⌘Z does not take it back", async () => {
  const value = answeredIn("undo-chat");
  const { chat, unmount } = await mountChat({ id: "undo-chat", metadata: {}, messages: [] }, [{ ...value.summary, paper: {} }], {
    answerPaperDecision: async () => ({ ok: true, value }), readArtifact: async () => ({ ok: true, value }), chatComments: async () => ({})
  });
  await act(async () => {
    void chat().save({ id: "a", to: "main", text: "Friday", createdAt: "", place } as DecisionComment);
    await chat().send({ batch: "paper" });
  });
  assert.equal(lastPaperStep("paper"), undefined);
  await unmount();
});

test("an answer in a message of hers is sent before the paper says so, another one or one picked again later is not", async () => {
  const stands = async (option: string, createdAt = "2026-12-30T20:00:01.000Z", pickedAt?: string): Promise<unknown[]> => {
    const sentComments = [{ id: "a", to: "main", text: option, createdAt, pickedAt, messageId: "m", place: { ...place, option: { label: option } } }];
    const value = answeredIn("away-chat");
    const { chat, unmount } = await mountChat({ id: "away-chat", metadata: { sentComments }, messages: [] }, [value.summary], { readArtifact: async () => ({ ok: true, value }) });
    await act(async () => undefined);
    const { waiting, sent, read } = chat();
    const seen = [waiting.length, waitingRows([], waiting, sent, new Map([["paper", value.summary as unknown as ArtifactSummary]]), read).length];
    await unmount();
    return seen;
  };
  assert.deepEqual([await stands("Friday"), await stands("Saturday"), await stands("Friday", "2026-12-30T19:00:00.000Z")], [[0, 0], [1, 1], [1, 1]]);
  assert.deepEqual(await stands("Friday", "2026-12-30T19:00:00.000Z", "2026-12-30T20:00:00.000Z"), [0, 0], "by the paper's clock, when this computer's is behind");
});
