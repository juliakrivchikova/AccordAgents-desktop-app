import { Fragment } from "react";
import type { MachineListResult } from "../../../shared/machineLink";
import type { ChatParticipant } from "../../../shared/types";
import { accordLaunchCardForMessage, accordLaunchTitleAndBody, type AccordLaunchCard } from "../../../shared/accordLaunchCard";
import { avatarForParticipant } from "../avatar/avatar";
import { ArtifactLinkedText } from "../content/markdown-links";
import { MemberChipName } from "../members/member-chips";
import { t, useLocale } from "@/renderer/lib/i18n";
import { AccordMergeIcon } from "./accord-merge-icon";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark } from "./chat-member-mark";
import { useSessionsViewLabel } from "./chat-sessions-links";
import { useMachineList } from "./use-cli-start-defaults";

// Read the same way by the desktop, the phone and the main process.
export { accordLaunchCardForMessage };

function AccordMember(props: { handle: string; participants?: ChatParticipant[]; machines: MachineListResult }): JSX.Element {
  const label = `@${props.handle}`;
  const wanted = props.handle.toLowerCase();
  // A member removed since keeps its handle, on the stand-in picture.
  const participant = props.participants?.find((item) => item.handle.toLowerCase() === wanted);
  const avatar = participant ? avatarForChatParticipant(participant, label) : avatarForParticipant(label);
  // The sessions view names the main session by nothing (its logo alone)
  // and a member as the Accord's other cards do, by the model it runs on
  // (the User, 2026-11-26): its first task here is the Accord's own draft
  // request, the same words for every member.
  const named = useSessionsViewLabel()(label) !== "";
  return (
    <span className="chat-accord-launch-member">
      {/* The handle beside it names the member; the picture is not read out
          again. The sessions view shows the provider's logo instead. */}
      <span aria-hidden="true" className="chat-accord-launch-avatar-slot">
        <ChatMemberMark className="chat-accord-launch-avatar" markClassName="is-chip" avatar={avatar} member={participant} tooltip={null} />
      </span>
      {named && <span className="chat-mention"><MemberChipName handle={props.handle} participants={props.participants} machines={props.machines} /></span>}
    </span>
  );
}

// The User's Accord launch: her message (avatar, "You", time, its controls,
// reactions and thread) whose content is this card instead of the launch
// prompt. The card has the artifact notes' shape with the Start Accord icon:
// the subject in her own words, then that it is an Accord, who leads it and
// who is in it.
export function ChatAccordLaunchCard(props: {
  card: AccordLaunchCard;
  participants?: ChatParticipant[];
}): JSX.Element {
  useLocale();
  const { card } = props;
  const { title, body } = accordLaunchTitleAndBody(card.subject);
  const machines = useMachineList();
  return (
    <div className="chat-accord-launch-card">
      <span className="chat-accord-launch-icon" aria-hidden="true">
        <AccordMergeIcon className="chat-accord-launch-glyph" />
      </span>
      <span className="chat-accord-launch-text">
        <span className="chat-accord-launch-title"><ArtifactLinkedText text={title} /></span>
        {body && <span className="chat-accord-launch-body"><ArtifactLinkedText text={body} /></span>}
        <span className="chat-accord-launch-meta">
          <span className="chat-accord-launch-kind">{t("Accord")}</span>
          <span className="chat-accord-launch-fact">
            {t("led by")} <AccordMember handle={card.facilitator} participants={props.participants} machines={machines} />
          </span>
          <span className="chat-accord-launch-fact chat-accord-launch-with">
            {t("with")}{" "}
            {card.members.map((handle, index) => (
              <Fragment key={handle}>
                {index > 0 && ", "}
                <AccordMember handle={handle} participants={props.participants} machines={machines} />
              </Fragment>
            ))}
          </span>
        </span>
      </span>
    </div>
  );
}
