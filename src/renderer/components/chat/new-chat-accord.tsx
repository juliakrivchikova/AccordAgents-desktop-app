import { useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { ACCORD_NEEDS_AGENT_SETUP_LINE, accordCandidates, accordLaunch, type AccordChat } from "../../../shared/accordCandidates";
import { MAIN_SESSION_HANDLE } from "../../../shared/mainSession";
import type { SessionsViewNames } from "../../../shared/sessionsViewText";
import type { AgentHealth, AppSettings, ChatParticipant } from "../../../shared/types";
import { IconButton } from "../primitives";
import { AccordMergeIcon } from "./accord-merge-icon";
import { ChatAccordLauncherDialog, type ChatAccordLauncherPayload } from "./chat-accord-launcher-dialog";
import { subagentReadiness } from "./subagent-panel";
import { useMachineList } from "./use-cli-start-defaults";

/** What New chat's Accord window starts the chat with: led by its main
 *  session, with the Agents-list CLIs chosen there. */
export type NewChatAccordStart = Pick<ChatAccordLauncherPayload, "targetProviderKinds" | "targetProviderChoices" | "subject" | "attached">;

const NEW_CHAT_NAMES: SessionsViewNames = { mainHandle: MAIN_SESSION_HANDLE, titleOf: () => undefined };

/**
 * Start Accord as a new chat's first action (the User, 2026-12-03): the
 * window the chat's own button opens, for the main session New chat will
 * make and its Agents list (every CLI ready where it will run, on Settings'
 * model and effort). Start makes the chat and starts the Accord in it.
 */
export function NewChatAccordButton(props: {
  /** The main session New chat will make; none while no CLI is ready. */
  main: ChatParticipant | undefined;
  agents: AgentHealth[];
  settings: AppSettings;
  /** The chat is being made. */
  busy: boolean;
  participantRoleLabel: (participant: ChatParticipant) => string;
  onStart: (accord: NewChatAccordStart) => Promise<boolean>;
}): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  const machines = useMachineList();
  const { main, settings } = props;
  const members = main ? [main] : [];
  // The chat New chat will make: its main session its only member, in the sessions view.
  const chat: AccordChat = { metadata: { mainSessionParticipantId: main?.id, participants: members, chatView: "sessions" } };
  const ready = subagentReadiness({
    agents: props.agents, providers: settings.providers, hosts: settings.cliProviderHosts ?? [], main,
    defaults: settings.subagentDefaults, thread: undefined, machines
  }).ready;
  const candidates = accordCandidates(members, chat, { ready, defaults: settings.subagentDefaults });
  const launch = main ? accordLaunch(candidates, chat) : undefined;
  const reason = !launch ? t("Set up a CLI first: Accord runs in a chat.") : launch.kind === "ready" ? undefined : t(ACCORD_NEEDS_AGENT_SETUP_LINE);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="composer-accord-tooltip-trigger">
            <IconButton label={t("Start Accord")} icon={AccordMergeIcon} disabled={Boolean(reason) || props.busy} data-testid="new-chat-accord-button"
              onClick={() => setOpen(true)} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{reason ?? t("Start an Accord: reach agreement among chat members")}</TooltipContent>
      </Tooltip>
      <ChatAccordLauncherDialog
        open={open}
        participants={members}
        providers={candidates.providers}
        mainSession={main}
        disabled={Boolean(reason)}
        participantRoleLabel={props.participantRoleLabel}
        onOpenChange={setOpen}
        onStart={(payload) => props.onStart({
          targetProviderKinds: payload.targetProviderKinds,
          targetProviderChoices: payload.targetProviderChoices,
          subject: payload.subject,
          attached: payload.attached
        })}
        sessions
        sessionsNames={NEW_CHAT_NAMES}
      />
    </>
  );
}
