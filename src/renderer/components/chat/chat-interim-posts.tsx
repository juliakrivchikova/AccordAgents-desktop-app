import { memo, useMemo } from "react";
import { HardDrivesIcon } from "@phosphor-icons/react";

import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import { ReplyText } from "../comments/reply-text";
import { MarkdownText } from "../content/markdown-text";
import { ChatImageAttachmentStrip } from "./chat-image-attachments";
import { StreamingMessageContent } from "./chat-streaming";
import { ChatInlineActivityEvent } from "./chat-inline-activity";
import { ChatLiveReplyPieces, ChatLiveSteps } from "./chat-live-steps";
import { ChatPlanCard } from "./chat-plan-card";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";
import { chatMessageImageAttachments } from "./chat-message-metadata";
import { chatInterimPostAttachmentIds, chatInterimPostsOf } from "../../../shared/interimPosts";
import { chatLiveReplyPieces } from "../../../shared/liveReplyOrder";
import type { TaskPlanStep } from "../../../shared/tasks";
import type { ChatAgentActivityEvent, ChatImageAttachment, ChatInterimPost, ChatMessage } from "../../../shared/types";

type ReplyPictures = { posts: ChatInterimPost[]; all: ChatImageAttachment[]; own: ChatImageAttachment[] };

const NO_PICTURES: ChatImageAttachment[] = [];
/** By the stored pictures list, while the posts are the same list too: the
 *  same arrays on every render of an unchanged reply (a streaming reply
 *  renders on every token, and its picture strips are memoized). */
const replyPicturesCache = new WeakMap<object, { posts: ChatInterimPost[]; pictures: ReplyPictures }>();

/** A reply's posts during its turn and its pictures: all of them, and those
 *  that are its own (a post's pictures are shown with that post). */
export function chatReplyPictures(message: ChatMessage): ReplyPictures {
  const posts = chatInterimPostsOf(message);
  const stored = message.metadata?.imageAttachments;
  if (!Array.isArray(stored) || stored.length === 0) {
    return { posts, all: NO_PICTURES, own: NO_PICTURES };
  }
  const cached = replyPicturesCache.get(stored);
  if (cached && cached.posts === posts) return cached.pictures;
  const all = chatMessageImageAttachments(message);
  const posted = posts.length > 0 ? chatInterimPostAttachmentIds(message) : undefined;
  const pictures = { posts, all, own: posted?.size ? all.filter((attachment) => !posted.has(attachment.id)) : all };
  replyPicturesCache.set(stored, { posts, pictures });
  return pictures;
}

/**
 * What a member posted during its turn, shown inside its reply
 * (shared/interimPosts.ts): the same text as the reply's own, one block after
 * another, the way a CLI shows what it writes between its tool calls. Never
 * folded with the turn's work: it is what the member said.
 */
export const ChatInterimPostBlock = memo(function ChatInterimPostBlock(props: {
  conversationId: string;
  post: ChatInterimPost;
  attachments: ChatImageAttachment[];
}): JSX.Element {
  const ids = props.post.attachmentIds ?? [];
  const pictures = ids.length > 0 ? props.attachments.filter((attachment) => ids.includes(attachment.id)) : [];
  return (
    <div className="chat-interim-post" data-post-id={props.post.id}>
      {props.post.content.trim() && <ReplyText content={props.post.content} part={props.post.id} />}
      {pictures.length > 0 && <ChatImageAttachmentStrip conversationId={props.conversationId} attachments={pictures} />}
    </div>
  );
});

/** A finished reply's posts, oldest first, above its final answer. */
export function ChatInterimPostList(props: {
  conversationId: string;
  posts: ChatInterimPost[];
  attachments: ChatImageAttachment[];
}): JSX.Element | null {
  if (props.posts.length === 0) {
    return null;
  }
  return (
    <div className="chat-interim-posts">
      {props.posts.map((post) => (
        <ChatInterimPostBlock conversationId={props.conversationId} post={post} attachments={props.attachments} key={post.id} />
      ))}
    </div>
  );
}

/**
 * A running reply of the classic view: its streamed words and its steps in
 * the order they came, as in the sessions view (the User, 2026-11-28): each
 * run of steps folded into "N steps ›" above the words that followed it, the
 * newest run, with no words after it, the live line at the bottom
 * (ChatStepRun); its notices about the run and its posts where they came.
 * Before any words or steps, its status line ("Thinking") as always, right
 * in the message as it was (no gaps of the pieces' list around it).
 */
export const StreamingContentWithInterimPosts = memo(function StreamingContentWithInterimPosts(props: {
  activityDisclosure: ChatActivityDisclosureState;
  content?: string;
  activity?: string;
  activityEvents?: ChatAgentActivityEvent[];
  statusLabel?: string;
  /** Its machine has not taken its turn yet (machineWaitOf): the live line. */
  machineWait?: AppText;
  conversationId: string;
  posts: ChatInterimPost[];
  attachments: ChatImageAttachment[];
  /** A Claude Code member: its opened steps fold as its CLI folds them. */
  foldSteps?: boolean;
  plan?: readonly TaskPlanStep[];
}): JSX.Element {
  useLocale();
  const { content, posts } = props;
  const events = props.activityEvents ?? NO_EVENTS;
  const pieces = useMemo(() => chatLiveReplyPieces(content ?? "", events, posts), [content, events, posts]);
  const placed = pieces.some((piece) => piece.kind === "text" || piece.kind === "steps");
  // A CLI that reports no events: the step its progress names is the live
  // line at the bottom, unless it only says where the run stands.
  const activity = events.length === 0 && props.activity && props.activity !== (props.statusLabel || "Thinking") ? props.activity : undefined;
  return (
    <>
      {props.plan && props.plan.length > 0 && <ChatPlanCard plan={props.plan} live />}
      {pieces.length > 0 && (
        <div className="chat-interim-stream">
          <ChatLiveReplyPieces
            pieces={pieces}
            foldSteps={props.foldSteps}
            // The words still being written stream as they always did.
            words={(text, last) => last
              ? <StreamingMessageContent activityDisclosure={props.activityDisclosure} content={text} statusLabel={props.statusLabel} stepShown />
              : <MarkdownText content={text} />}
            notice={(event) => <ChatInlineActivityEvent activityDisclosure={props.activityDisclosure} event={event} live={event.status === "started"} />}
            post={(post) => <ChatInterimPostBlock conversationId={props.conversationId} post={post} attachments={props.attachments} />}
          />
          {placed && activity && <ChatLiveSteps events={NO_EVENTS} fallback={activity} />}
        </div>
      )}
      {!placed && (
        <>
          <ChatLiveSteps events={NO_EVENTS} fallback={props.machineWait ? t(props.machineWait) : activity} fallbackIcon={props.machineWait ? HardDrivesIcon : undefined} />
          <StreamingMessageContent activityDisclosure={props.activityDisclosure} statusLabel={props.statusLabel} stepShown={Boolean(props.machineWait || activity)} />
        </>
      )}
    </>
  );
});

const NO_EVENTS: ChatAgentActivityEvent[] = [];
