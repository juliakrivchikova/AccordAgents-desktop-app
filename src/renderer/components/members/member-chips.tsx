import type { ReactNode } from "react";
import { CheckIcon } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { MachineListResult } from "../../../shared/machineLink";
import type { ChatParticipant } from "../../../shared/types";
import { avatarForParticipant } from "../avatar/avatar";
import { avatarForChatParticipant } from "../chat/chat-avatars";
import { ChatMemberMark } from "../chat/chat-member-mark";
import { useChatSessionsLinks } from "../chat/chat-sessions-links";
import { effortText } from "../chat/use-model-effort-choices";
import { useMemberModelSummary } from "../chat/use-member-model-summary";

// Members as chips (each one's mark, name, and a check once it has done its
// part) and a status pill beside them: shared by every card that shows who
// has done what (member-chips.css).

export const memberHandleKey = (handle: string): string => handle.replace(/^@/, "").toLowerCase();

/** The model a member runs on and its effort, as its composer's chips name them ("Opus 5.5 Extra High"). */
function MemberModelLabel(props: { member: ChatParticipant; machines: MachineListResult }): JSX.Element {
  useLocale();
  const { model, effort } = useMemberModelSummary(props.member, props.machines);
  return <>{effort ? `${model} ${effortText(effort)}` : model}</>;
}

/** A member's name on a card: its handle in the classic view; in the
 *  sessions view (no handles there) the model it runs on and its effort
 *  (the User, 2026-11-26), a former member its task's title. */
export function MemberChipName(props: { handle: string; participants?: ChatParticipant[]; machines: MachineListResult }): JSX.Element {
  const links = useChatSessionsLinks();
  const key = memberHandleKey(props.handle);
  if (!links) return <>{`@${props.handle.replace(/^@/, "")}`}</>;
  const member = props.participants?.find((item) => item.handle.toLowerCase() === key);
  if (member) return <MemberModelLabel member={member} machines={props.machines} />;
  return <>{links.byHandle.get(key)?.title ?? props.handle.replace(/^@/, "")}</>;
}

export const memberChipClassName = (state?: "given" | "waiting"): string => `member-chip${state ? ` is-${state}` : ""}`;

/** What a chip holds, in a span or a button of `memberChipClassName`; `name` replaces the member's own, `plain` leaves its mark out. */
export function MemberChipContent(props: {
  handle: string; participants?: ChatParticipant[]; machines: MachineListResult; done: boolean; name?: ReactNode; plain?: boolean;
}): JSX.Element {
  useLocale();
  const label = `@${props.handle}`;
  const participant = props.participants?.find((item) => item.handle.toLowerCase() === memberHandleKey(props.handle));
  const avatar = participant ? avatarForChatParticipant(participant, label) : avatarForParticipant(label);
  return (
    <>
      {!props.plain && (
        <span aria-hidden="true" className="member-chip-avatar-slot">
          <ChatMemberMark className="member-chip-avatar" markClassName="is-chip" avatar={avatar} member={participant} tooltip={null} />
        </span>
      )}
      <span className="member-chip-name">{props.name ?? <MemberChipName handle={props.handle} participants={props.participants} machines={props.machines} />}</span>
      {props.done && <CheckIcon className="member-chip-check" size={12} aria-label={t("done")} />}
    </>
  );
}

/** `quiet`: nothing has come of it yet. `outline`: still to be done ("strong"), or never to be ("subtle"). */
export function StatusPill(props: { complete?: boolean; quiet?: boolean; outline?: "strong" | "subtle"; children: ReactNode }): JSX.Element {
  return <span className={`status-pill${props.complete ? " is-complete" : props.quiet ? " is-quiet" : props.outline ? ` is-outline-${props.outline}` : ""}`}>{props.children}</span>;
}
