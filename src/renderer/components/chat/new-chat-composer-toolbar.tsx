import { useRef } from "react";
import { ArrowUpIcon, PaperclipIcon, SquareIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { AgentHealth, AppSettings, ChatParticipant } from "../../../shared/types";
import type { MainSessionProviderOption } from "../../../shared/mainSessionProviders";
import { IconButton } from "../primitives";
import { SpeechToTextButton, useComposerDictation } from "./speech-to-text-button";
import type { useChatComposerImages } from "./use-chat-composer-images";
import type { ChatParticipantDraft } from "./chat-participant-drafts";
import { NewChatAccordButton, type NewChatAccordStart } from "./new-chat-accord";
import { newChatMainSessionMember } from "./new-chat-model-chip";
import { Spinner } from "@/components/ui/spinner";

/** The New chat composer's bottom row: attach, Start Accord, dictation and
 *  the Start / Stop button. */
export function NewChatComposerToolbar(props: {
  busy: boolean;
  canSubmit: boolean;
  images: ReturnType<typeof useChatComposerImages>;
  dictation: ReturnType<typeof useComposerDictation>;
  mainSessionDraft?: ChatParticipantDraft;
  mainProvider?: MainSessionProviderOption;
  agents: AgentHealth[];
  settings: AppSettings;
  participantRoleLabel: (participant: Pick<ChatParticipant, "roleConfigId">) => string;
  setFooterSlot: (element: HTMLElement | null) => void;
  onStopStart?: () => void;
  onStartAccord?: (accord: NewChatAccordStart) => Promise<boolean>;
  onStartChat: () => void;
}): JSX.Element {
  useLocale();
  const fileInputRef = useRef<HTMLInputElement>(null);
  return (
        <div className="chat-composer-toolbar">
          <div className="chat-composer-tools">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void props.images.addFiles(files);
            }}
          />
          <IconButton label={t("Attach files")} tooltip={t("Attach files")} icon={PaperclipIcon} disabled={props.busy} onClick={() => fileInputRef.current?.click()} />
          {/* Where the chat has Start Accord: a new chat can start with one. */}
          <NewChatAccordButton
            main={props.mainSessionDraft && props.mainProvider ? newChatMainSessionMember(props.mainSessionDraft, props.mainProvider) : undefined}
            agents={props.agents}
            settings={props.settings}
            busy={props.busy || !props.onStartAccord}
            participantRoleLabel={props.participantRoleLabel}
            onStart={(accord) => props.onStartAccord?.(accord) ?? Promise.resolve(false)}
          />
          </div>
          <div className="chat-composer-actions">
          <span ref={props.setFooterSlot} className="chat-composer-footer-slot" />
          <SpeechToTextButton dictation={props.dictation} />
          {props.busy && props.onStopStart ? (
            // While the chat is being made: Stop, where the chat keeps it.
            <button type="button" className="composer-send-button is-stop" aria-label={t("Stop")} data-testid="new-chat-stop" onClick={props.onStopStart}>
              <SquareIcon size={10} weight="fill" />
            </button>
          ) : (
            <button
              type="button"
              className="composer-send-button"
              disabled={!props.canSubmit}
              aria-label={t("Start chat")}
              data-testid="new-chat-start"
              onClick={props.onStartChat}
            >
              {props.busy || props.dictation.sending ? <Spinner size={14} /> : <ArrowUpIcon size={14} weight="bold" aria-hidden />}
            </button>
          )}
          </div>
        </div>
  );
}
