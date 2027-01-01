import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { ArtifactResult, ArtifactSummary, ChatComment, Conversation, DecisionComment, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { CommentItem } from "./comment-item";
import { useArtifactComments, type ArtifactComments } from "./use-artifact-comments";
import { useChatComments } from "./use-chat-comments";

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
      conversationId: "paper-chat", members, waiting, sent: [], signs: [], keepsAnswers: () => false, recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (comment) => { waiting = [...waiting, comment]; }, remove: async () => undefined, send: async ({ comment } = {}) => { sent.push(comment!); }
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
    const sent = chat!.send().then(() => "sent", ({ message }: Error) => message);
    await new Promise((done) => setTimeout(done));
    const early = [...requests];
    await act(async () => { answered(result); await picked; });
    return [early, await sent, requests];
  };
  assert.deepEqual(await press({ ok: false, error: { code: "invalid", message: "No connection" } } as never), [[], "No connection", []]);
  assert.deepEqual(await press({ ok: true, value: { lifecycle: "draft" } } as never), [[], "sent", ["send"]]);
  void chat!.save(pick);
  void chat!.remove("answer paper day");
  assert.deepEqual(answers.slice(-2), [{ words: "Friday" }, null], "taken back while it is on its way");
  await act(async () => root.unmount());
});
