import { CheckCircleIcon, CircleDashedIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { useNames } from "../app/use-names";
import { ProviderMark } from "../kit/marks";
import type { Chat } from "../protocol/chats";
import { memberNamed, nameIn } from "../view/names";

interface ContributorsProps {
  chat: Chat;
  members: ReadonlyArray<{ handle: string; given: boolean }>;
  /** What they give: "Signed", "Proposal in". */
  label: string;
  /** Everything is in: the marks are green. */
  complete: boolean;
}

/** Whose proposal or signature a paper waits for, and who has given it. The main session is its provider's mark alone. */
export const Contributors = ({ chat, members, label, complete }: ContributorsProps): JSX.Element => {
  const names = useNames();
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
      {members.map(({ handle, given }) => {
        const member = memberNamed(chat, handle);
        return (
          <li key={handle} className="flex min-w-0 items-center gap-1.5 text-note">
            {given
              ? <CheckCircleIcon size={16} weight="fill" role="img" aria-label={label} className={cn("shrink-0", complete ? "text-ui-success" : "text-ui-text-2")} />
              : <CircleDashedIcon size={16} role="img" aria-label="Waiting" className="shrink-0 text-quiet" />}
            {member && <ProviderMark provider={member.kind} size={16} />}
            <span className="min-w-0 wrap-anywhere">{nameIn(chat, names, handle)}</span>
          </li>
        );
      })}
    </ul>
  );
};
