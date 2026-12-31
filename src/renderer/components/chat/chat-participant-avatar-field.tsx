import { useState } from "react";
import { CaretDownIcon, SparkleIcon } from "@phosphor-icons/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { AgentHealth, AppSettings, ChatProviderKind } from "../../../shared/types";
import { Avatar } from "../avatar/avatar";
import { AvatarStudioDialog } from "../avatar/avatar-studio-dialog";
import { useCustomAvatarLibrary } from "../avatar/custom-avatars";
import { customAvatarId } from "../../../shared/avatarStudio";
import { avatarForChatAvatarOption, avatarForChatParticipant, chatAvatarOptionsForKind, normalizedChatAvatarId } from "./chat-avatars";

export function ChatParticipantAvatarField(props: {
  kind: ChatProviderKind;
  handle: string;
  avatarId?: string;
  /** Drawing a new avatar needs the member's role for context and the ready CLIs. */
  roleLabel?: string;
  settings?: AppSettings;
  agents?: AgentHealth[];
  onSelect: (avatarId: string) => void;
}): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const currentId = normalizedChatAvatarId(props.kind, props.avatarId, props.handle);
  const options = chatAvatarOptionsForKind(props.kind);
  const customAvatars = props.settings?.chatCustomAvatars ?? [];
  useCustomAvatarLibrary(props.settings?.chatCustomAvatars);
  const canDraw = Boolean(props.settings && props.agents);
  const spec = avatarForChatParticipant(
    { id: props.handle, handle: props.handle, kind: props.kind, avatarId: props.avatarId },
    props.handle
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="chat-app-tool-inline-avatar" aria-label={t("Change avatar")}>
          <Avatar className="chat-app-tool-review-avatar" spec={spec} />
          <span className="chat-app-tool-inline-avatar-badge" aria-hidden>
            <CaretDownIcon size={11} />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="chat-app-tool-avatar-menu">
        <div className="chat-app-tool-avatar-grid" role="radiogroup" aria-label={t("Member avatar")}>
          {canDraw && (
            <button
              type="button"
              className="chat-app-tool-avatar-choice is-create"
              data-testid="avatar-create-tile"
              title={t("Draw an avatar")}
              aria-label={t("Draw an avatar")}
              onClick={() => {
                setOpen(false);
                setStudioOpen(true);
              }}
            >
              <SparkleIcon size={16} aria-hidden />
              <span>{t("Create")}</span>
            </button>
          )}
          {customAvatars.map((custom) => {
            const id = customAvatarId(custom.id);
            const selected = id === currentId;
            return (
              <button
                type="button"
                key={id}
                className={`chat-app-tool-avatar-choice ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                title={custom.label}
                onClick={() => {
                  props.onSelect(id);
                  setOpen(false);
                }}
              >
                <Avatar
                  className="chat-app-tool-avatar-choice-img"
                  spec={avatarForChatParticipant({ id: custom.id, handle: props.handle, kind: props.kind, avatarId: id }, custom.label)}
                />
              </button>
            );
          })}
          {options.map((option) => {
            const selected = option.id === currentId;
            return (
              <button
                type="button"
                key={option.id}
                className={`chat-app-tool-avatar-choice ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                title={option.label}
                onClick={() => {
                  props.onSelect(option.id);
                  setOpen(false);
                }}
              >
                <Avatar className="chat-app-tool-avatar-choice-img" spec={avatarForChatAvatarOption(option)} />
              </button>
            );
          })}
        </div>
      </PopoverContent>
      {canDraw && props.settings && props.agents && (
        <AvatarStudioDialog
          open={studioOpen}
          member={{ handle: props.handle, roleLabel: props.roleLabel, kind: props.kind }}
          settings={props.settings}
          agents={props.agents}
          onOpenChange={setStudioOpen}
          onUseAvatar={props.onSelect}
        />
      )}
    </Popover>
  );
}
