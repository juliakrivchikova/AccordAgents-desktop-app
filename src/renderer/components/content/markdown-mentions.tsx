import { useContext } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t, useLocale } from "@/renderer/lib/i18n";
import { MentionDirectoryContext, ParticipantHoverCard, profileHandleLabel, useHoverCard } from "./participant-hover-card";
import { useChatSessionsLinks, type ChatSessionsLinks, type ChatSessionsMemberLink } from "../chat/chat-sessions-links";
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
  return <SessionsMemberChip member={member} openMember={links.openMember} />;
}

interface SessionsMemberChipProps {
  member: ChatSessionsMemberLink;
  openMember: ChatSessionsLinks["openMember"];
}

/** A member of the sessions view: its provider's logo and its task's title, opening its session. */
export const SessionsMemberChip = ({ member, openMember }: SessionsMemberChipProps): JSX.Element => {
  return (
    <button
      type="button"
      className="chat-member-chip"
      data-testid="chat-member-chip"
      data-participant-id={member.id}
      onClick={(event) => {
        event.preventDefault();
        openMember(member.id, member.focusMessageId);
      }}
    >
      {member.kind && <ProviderIcon className="chat-provider-icon is-chip" kind={member.kind} label={member.title} bare />}
      <span>{member.title}</span>
    </button>
  );
};

export function Mention({ handle }: { handle: string }): JSX.Element {
  const links = useChatSessionsLinks();
  return links ? <SessionsMention handle={handle} links={links} /> : <DirectoryMention handle={handle} />;
}

function DirectoryMention({ handle }: { handle: string }): JSX.Element {
  useLocale();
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
          aria-label={t("{handle} details", { handle: profileHandleLabel(profile.handle) })}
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
