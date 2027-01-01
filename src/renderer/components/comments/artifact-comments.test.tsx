import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { ChatComment, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { CommentItem } from "./comment-item";
import { useArtifactComments, type ArtifactComments } from "./use-artifact-comments";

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
