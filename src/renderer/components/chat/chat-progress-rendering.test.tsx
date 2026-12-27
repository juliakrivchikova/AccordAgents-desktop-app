import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { ReviewProgress } from "../../../shared/types";
import { markdownBlocks } from "../../../shared/markdownBlocks";
import { chatThinkingRows, latestNonMessageProgress, liveMessageProgressById } from "./chat-conversation-progress";
import {
  useStableChatMessageActions,
  type StableChatMessageActionHandlers,
  type StableChatMessageActions
} from "./use-stable-chat-message-actions";

const NOW = "2026-07-12T12:00:00.000Z";

test("the composer's status line reads the latest step of work going on, not one of a run that waits for the User", () => {
  const step = (runId: string, participantId: string, message: string): ReviewProgress => ({
    runId, phase: "debate", message, createdAt: NOW, agentProgress: { participantId, participantLabel: participantId, state: "running" }
  });
  const progress = [step("run-a", "alice", "Reading files"), step("run-b", "bob", "Asking you")];
  assert.equal(latestNonMessageProgress(progress, () => false)?.message, "Asking you");
  assert.equal(latestNonMessageProgress(progress, (item) => item.agentProgress?.participantId === "bob")?.message, "Reading files",
    "bob waits for her card: alice's step is what goes on");
  assert.equal(latestNonMessageProgress(progress, () => true), undefined, "all of it waits: no line");
});

test("chat progress helpers clear live rows on terminal phases", () => {
  const progress: ReviewProgress[] = [
    {
      runId: "run-1",
      phase: "debate",
      message: "Agent is responding.",
      createdAt: NOW,
      agentProgress: {
        participantId: "participant-1",
        participantLabel: "@agent",
        state: "running",
        activity: "Thinking"
      }
    },
    {
      runId: "run-2",
      phase: "debate",
      message: "Agent is streaming.",
      createdAt: NOW,
      agentProgress: {
        participantId: "participant-2",
        participantLabel: "@streamer",
        state: "running",
        messageId: "message-1",
        partialContent: "Partial"
      }
    },
    {
      runId: "run-1",
      phase: "cancelled",
      message: "Cancelled.",
      createdAt: NOW
    },
    {
      runId: "run-2",
      phase: "error",
      message: "Errored.",
      createdAt: NOW
    }
  ];

  assert.deepEqual(chatThinkingRows(progress), []);
  assert.deepEqual([...liveMessageProgressById(progress).keys()], []);
});

test("markdown block parsing preserves mixed streaming-style content", () => {
  const content = [
    "### Result",
    "",
    "- one",
    "- two",
    "",
    "Plain `inline` text."
  ].join("\n");
  const blocks = markdownBlocks(content);

  assert.deepEqual(blocks.map((block) => block.type), ["heading", "ul", "paragraph"]);
  assert.equal(blocks[0].type === "heading" ? blocks[0].text : "", "Result");
  assert.deepEqual(blocks[1].type === "ul" ? blocks[1].items : [], ["one", "two"]);
});

test("stable chat message actions keep row callback identities while calling latest handlers", async () => {
  const snapshots: StableChatMessageActions[] = [];
  const calls: string[] = [];

  function Probe(props: StableChatMessageActionHandlers): null {
    snapshots.push(useStableChatMessageActions(props));
    return null;
  }

  let renderer: ReactTestRenderer | undefined;
  await act(async () => {
    renderer = create(<Probe {...stableActionHandlers("first", calls)} />);
  });
  const first = snapshots.at(-1);
  assert.ok(first);

  await act(async () => {
    renderer!.update(<Probe {...stableActionHandlers("second", calls)} />);
  });
  const second = snapshots.at(-1);
  assert.ok(second);

  assert.equal(second.onApproveMentions, first.onApproveMentions);
  assert.equal(second.onRejectMentions, first.onRejectMentions);
  assert.equal(second.onRespondToChoice, first.onRespondToChoice);
  assert.equal(second.onToggleReaction, first.onToggleReaction);
  assert.equal(second.onCompactParticipant, first.onCompactParticipant);
  assert.equal(second.onStopRun, first.onStopRun);

  second.onApproveMentions("message-1", ["participant-1"], true);
  second.onRejectMentions("message-2", ["participant-2"]);
  second.onToggleReaction("message-3", "+1");
  second.onCompactParticipant("participant-3", { threadId: "thread-1" });
  second.onStopRun("run-1");
  await second.onRespondToChoice("message-4", "choice-1", { cancel: true });

  assert.deepEqual(calls, [
    "second:approve:message-1:participant-1:true",
    "second:reject:message-2:participant-2",
    "second:reaction:message-3:+1",
    "second:compact:participant-3:thread-1",
    "second:stop:run-1",
    "second:choice-run:choice-1",
    "second:choice:message-4:choice-1:true"
  ]);

  await act(async () => renderer!.unmount());
});

function stableActionHandlers(label: string, calls: string[]): StableChatMessageActionHandlers {
  return {
    onApproveMentions: (sourceMessageId, targetParticipantIds, continueRequester) => {
      calls.push(`${label}:approve:${sourceMessageId}:${targetParticipantIds.join(",")}:${String(continueRequester)}`);
    },
    onRejectMentions: (sourceMessageId, targetParticipantIds) => {
      calls.push(`${label}:reject:${sourceMessageId}:${targetParticipantIds.join(",")}`);
    },
    onRespondToChoice: (sourceMessageId, choiceId, response) => {
      calls.push(`${label}:choice:${sourceMessageId}:${choiceId}:${String(response.cancel === true)}`);
    },
    onToggleReaction: (messageId, emoji) => {
      calls.push(`${label}:reaction:${messageId}:${emoji}`);
    },
    onCompactParticipant: (participantId, context) => {
      calls.push(`${label}:compact:${participantId}:${context?.threadId ?? ""}`);
    },
    onStopRun: (runId) => {
      calls.push(`${label}:stop:${runId}`);
    },
    runChoiceWithSubmittingId: async (id, task) => {
      calls.push(`${label}:choice-run:${id}`);
      await task();
    }
  };
}

test("a reply's pictures are the same arrays on every render while its posts and pictures are unchanged", async () => {
  const { chatReplyPictures } = await import("./chat-interim-posts");
  const picture = (id: string) => ({ id, filename: `${id}.png`, mimeType: "image/png" as const, sizeBytes: 1, width: 1, height: 1, storageKey: id, createdAt: "2026-11-21T10:00:00.000Z" });
  const metadata = {
    imageAttachments: [picture("a"), picture("b")],
    interimPosts: [{ id: "post", content: "See this.", createdAt: "2026-11-21T10:00:01.000Z", attachmentIds: ["a"] }]
  };
  const message = { id: "r", role: "participant" as const, content: "Writing", createdAt: "2026-11-21T10:00:00.000Z", status: "pending" as const, metadata };
  const first = chatReplyPictures(message);
  const next = chatReplyPictures({ ...message, content: "Writing more" });
  assert.equal(next.all, first.all, "a new token does not make new picture arrays");
  assert.equal(next.own, first.own);
  assert.deepEqual(first.own.map((attachment) => attachment.id), ["b"], "a post's picture is shown with the post");
  const morePosts = chatReplyPictures({ ...message, metadata: { ...metadata, interimPosts: [...metadata.interimPosts, { id: "p2", content: "And this.", createdAt: "2026-11-21T10:00:02.000Z", attachmentIds: ["b"] }] } });
  assert.deepEqual(morePosts.own, [], "a new post is read again");
});
