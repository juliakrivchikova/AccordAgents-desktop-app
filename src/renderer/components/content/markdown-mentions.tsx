import { useContext } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type MarkdownInlineNode } from "../../../shared/markdownInline";
import { MentionDirectoryContext, ParticipantHoverCard, profileHandleLabel, useHoverCard } from "./participant-hover-card";
import { sessionsMentionPieces } from "../../../shared/mainSessionView";
import { useChatSessionsLinks, type ChatSessionsLinks } from "../chat/chat-sessions-links";
import { ProviderIcon } from "../chat/provider-icon";

// In the sessions view (docs/main-session.md) a member is a chip with its
// provider's logo and its task's title that opens its session. Which `@handle`
// is a member's chip, in prose and in code, is one rule with the phone's
// (sessionsMentionPieces); everything else stays as written.
function SessionsMention({ handle, links }: { handle: string; links: ChatSessionsLinks }): JSX.Element {
  const member = links.byHandle.get(handle.toLowerCase());
  if (!member) {
    return <>{`@${handle}`}</>;
  }
  return (
    <button
      type="button"
      className="chat-member-chip"
      data-testid="chat-member-chip"
      data-participant-id={member.id}
      onClick={(event) => {
        event.preventDefault();
        links.openMember(member.id, member.focusMessageId);
      }}
    >
      {member.kind && <ProviderIcon className="chat-provider-icon is-chip" kind={member.kind} label={member.title} bare />}
      <span>{member.title}</span>
    </button>
  );
}

/** Inline code. In the sessions view a member's handle in it is the
 *  member's chip, between the code around it; the rest of the code stays as
 *  written. */
export function InlineCode({ text }: { text: string }): JSX.Element {
  const links = useChatSessionsLinks();
  const pieces = links ? sessionsMentionPieces(text, (handle) => links.byHandle.has(handle), (handle) => handle === links.mainHandle?.toLowerCase()) : [];
  if (!links || !pieces.some((piece) => piece.handle !== undefined)) {
    return <code>{text}</code>;
  }
  return (
    <>
      {pieces.map((piece, index) => piece.handle !== undefined
        ? <SessionsMention key={index} handle={piece.handle} links={links} />
        : piece.text.trim() ? <code key={index}>{piece.text}</code> : piece.text)}
    </>
  );
}

export function Mention({ handle }: { handle: string }): JSX.Element {
  const links = useChatSessionsLinks();
  return links ? <SessionsMention handle={handle} links={links} /> : <DirectoryMention handle={handle} />;
}

/** The sessions view's reading of a run of text and mentions: the parser's
 *  mentions are written back as text and read again by the shared rule, so
 *  only a member's exact `@handle` stays a mention (its chip). */
export function withSessionsMentions(nodes: MarkdownInlineNode[], links: ChatSessionsLinks): MarkdownInlineNode[] {
  const result: MarkdownInlineNode[] = [];
  let run = "";
  const flush = (): void => {
    if (!run) return;
    for (const piece of sessionsMentionPieces(run, (handle) => links.byHandle.has(handle), (handle) => handle === links.mainHandle?.toLowerCase())) {
      result.push(piece.handle !== undefined ? { type: "mention", handle: piece.handle } : { type: "text", text: piece.text });
    }
    run = "";
  };
  for (const node of nodes) {
    if (node.type === "text") {
      run += node.text;
    } else if (node.type === "mention") {
      run += `@${node.handle}`;
    } else {
      flush();
      result.push(node.type === "strong" ? { ...node, children: withSessionsMentions(node.children, links) } : node);
    }
  }
  flush();
  return result;
}

function DirectoryMention({ handle }: { handle: string }): JSX.Element {
  const directory = useContext(MentionDirectoryContext);
  const profile = directory?.get(handle.toLowerCase());
  const { open, setOpen, openCard, scheduleClose } = useHoverCard();

  if (!profile) {
    return <span className="chat-mention">{`@${handle}`}</span>;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <span
          className="chat-mention"
          tabIndex={0}
          role="button"
          aria-label={`${profileHandleLabel(profile.handle)} details`}
          onMouseEnter={openCard}
          onMouseLeave={scheduleClose}
          onFocus={openCard}
          onBlur={scheduleClose}
        >
          {profileHandleLabel(profile.handle)}
        </span>
      </PopoverTrigger>
      <PopoverContent
        className="chat-mention-card"
        side="top"
        align="start"
        sideOffset={6}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onMouseEnter={openCard}
        onMouseLeave={scheduleClose}
        onFocus={openCard}
        onBlur={scheduleClose}
      >
        <ParticipantHoverCard profile={profile} />
      </PopoverContent>
    </Popover>
  );
}
