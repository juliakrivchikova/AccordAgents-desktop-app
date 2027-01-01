import { ArrowUpRightIcon, ChatCircleIcon, FileTextIcon, type Icon } from "@phosphor-icons/react";
import { memo, useMemo, type ReactNode } from "react";
import { Markdown, MarkdownPieces, NotedMarkdown, type MarkdownParts, type MarkdownPiece } from "@/components/content/markdown";
import type { MarkdownNotes } from "@/components/content/markdown-notes";
import { DOCUMENT_INLINE } from "../../shared/documentText";
import { inlineNodeText, parseMarkdownInline } from "../../shared/markdownInline";
import { sessionsMentionPieces } from "../../shared/mainSessionView";
import { useNav, usePhone } from "../app/nav";
import type { Place } from "../app/places";
import { useStore } from "../data/store";
import { ProviderMark } from "../kit/marks";
import { memberNamed, type LinkedMember } from "../view/sessions";
import { CodeBlock, TableFrame } from "./message-code";

const INLINE = { emphasis: true, keepsFileLinks: true };
/** Its words are counted as on the computer, so what stands on them is on the same ones (the stars of emphasis: markdown.tsx). */
const PAPER_INLINE = { emphasis: true, ...DOCUMENT_INLINE };

interface MessageTextProps {
  chatId: string;
  text: string;
  /** A document's: a handle in it stays a handle. */
  asWritten?: boolean;
  /** How a document's questions are drawn. Keep it the same function between renders. */
  card?: MarkdownParts["card"];
  /** How a document's pictures are drawn; without it they are words. The same function between renders too. */
  picture?: (name: string, label: string) => ReactNode;
  /** What stands under a document's words. */
  notes?: MarkdownNotes;
}

/** Words with their Markdown, as members write them, in the size of the text around them. While another message is written these are not drawn again. */
export const MessageText = memo(({ chatId, text, asWritten = false, card, picture, notes }: MessageTextProps): JSX.Element => {
  const parts = useParts(chatId, text.includes("@"), asWritten, card, picture);
  return notes ? <NotedMarkdown content={text} parts={parts} notes={notes} /> : <Markdown content={text} parts={parts} />;
});
MessageText.displayName = "MessageText";

/** No words are a member: each stays as it was written. */
const AS_WRITTEN = (text: string): Array<{ text: string }> => [{ text }];

const useParts = (chatId: string, hasHandles: boolean, asWritten: boolean, card: MarkdownParts["card"], picture: MessageTextProps["picture"]): MarkdownParts => {
  const { sessions } = usePhone();
  const names = useStore(sessions, (state) => hasHandles && !asWritten && state
    ? { main: state.main.handle.toLowerCase(), members: [...state.members.values()].map(({ handle }) => handle.toLowerCase()) }
    : undefined);
  return useMemo(() => ({
    code: (content, language, words) => <CodeBlock text={content} language={language} words={words} />,
    table: (table) => <TableFrame>{table}</TableFrame>,
    piece: (piece) => piece.type === "picture" ? picture?.(piece.name, piece.label)
      : asWritten && piece.type === "mention" ? <>@{piece.handle}</> : <Piece piece={piece} chatId={chatId} />,
    mentions: asWritten ? AS_WRITTEN : names && ((words) => sessionsMentionPieces(words, (handle) => names.members.includes(handle), (handle) => handle === names.main)),
    inline: picture ? PAPER_INLINE : INLINE,
    card,
    dir: "auto"
  }), [chatId, names, asWritten, card, picture]);
};

const FILE_LABEL: Pick<MarkdownParts, "piece"> = { piece: (piece) => (piece.type === "code" ? <code dir="ltr">{piece.text}</code> : inlineNodeText(piece)) };

const Piece = ({ piece, chatId }: { piece: Exclude<MarkdownPiece, { type: "picture" }>; chatId: string }): JSX.Element => {
  switch (piece.type) {
    case "code":
      return <code dir="ltr">{piece.text}</code>;
    case "command":
      return <>/{piece.command}</>;
    case "mention":
      return <Mention handle={piece.handle} chatId={chatId} />;
    case "chatLink":
      return <ChatLink to={piece.conversationId} label={piece.label} chatId={chatId} />;
    case "messageLink":
      return <Way to={{ kind: "chat", chatId, messageId: piece.messageId }}>{piece.label ?? "a message"}</Way>;
    case "artifactLink":
      return <Way to={{ kind: "document", chatId, documentId: piece.artifactId }} icon={FileTextIcon}>{piece.label ?? "Paper"}</Way>;
    // It lies on the computer: there is nothing here to open, only to read where it is (INLINE leaves it as written itself).
    case "fileLink":
      return <>[<MarkdownPieces pieces={parseMarkdownInline(piece.label, INLINE)} parts={FILE_LABEL} />]({[piece.path, piece.line, piece.column].filter(Boolean).join(":")})</>;
    case "externalLink":
      return <WebLink url={piece.url} label={piece.label} />;
  }
};

/** Its arrow never starts a line: it holds on to the last letter. */
export const WebLink = ({ url, label }: { url: string; label: string }): JSX.Element => {
  const last = [...label].at(-1) ?? "";
  return (
    <a href={url} target="_blank" rel="noreferrer" className="font-medium text-ui-link active:opacity-60">
      {label.slice(0, label.length - last.length)}<span className="whitespace-nowrap">{last}<ArrowUpRightIcon size={14} aria-hidden className="ms-0.5 inline" /></span>
    </a>
  );
};

interface WayProps {
  to: Place;
  icon?: Icon;
  start?: ReactNode;
  children: ReactNode;
}

/** A way inside the app, in the middle of a text and copied with it. */
const Way = ({ to, icon: Mark, start, children }: WayProps): JSX.Element => {
  const nav = useNav();
  return (
    <button type="button" className="phone-way select-text" onClick={() => nav.go(to)}>
      {Mark && <Mark size={16} aria-hidden />}{start}{children}
    </button>
  );
};

/** By the title it has now. Only its words where there is nothing to open: the chat on the screen, or one this phone does not list. */
const ChatLink = ({ to, label, chatId }: { to: string; label: string; chatId: string }): JSX.Element => {
  const title = useStore(usePhone().chats, (chats) => chats.find((chat) => chat.id === to)?.title);
  if (to === chatId || title === undefined) return <>{label}</>;
  return <Way to={{ kind: "chat", chatId: to }} icon={ChatCircleIcon}>{title}</Way>;
};

/** Where a main session leads the chat a member is its task and opens its session; elsewhere its handle. */
const Mention = ({ handle, chatId }: { handle: string; chatId: string }): JSX.Element => {
  const member = useStore(usePhone().sessions, (sessions) => sessions && memberNamed(sessions, handle));
  return member ? <MemberWay member={member} chatId={chatId} /> : <span className="font-medium">@{handle}</span>;
};

export const MemberWay = ({ member, chatId }: { member: LinkedMember; chatId: string }): JSX.Element => (
  <Way to={{ kind: "session", chatId, memberId: member.id, messageId: member.messageId }} start={member.kind && <ProviderMark provider={member.kind} size={16} />}>
    {member.title}
  </Way>
);
