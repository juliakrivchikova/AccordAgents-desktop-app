import React, { useEffect, useRef, useState } from "react";
import { CheckIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton } from "../primitives";
import type { Conversation } from "../../../shared/types";
import { ChatViewTitleMenu } from "./chat-view-switch";

export function normalizeChatTitle(value: string): string {
  return value.trim().slice(0, 80) || "Chat";
}

export function ChatTopBarTitle(props: {
  conversation: Pick<Conversation, "id" | "title">;
  onRenameTitle: (title: string) => Promise<boolean>;
}): JSX.Element {
  useLocale();
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(props.conversation.title);
  const [titleSaving, setTitleSaving] = useState(false);
  const titleEditorRef = useRef<HTMLDivElement>(null);
  const normalizedTitleDraft = normalizeChatTitle(titleDraft);
  const titleSaveDisabled = titleSaving || !titleDraft.trim() || normalizedTitleDraft === props.conversation.title;

  function startTitleRename(): void {
    setTitleDraft(props.conversation.title);
    setRenamingTitle(true);
  }

  function cancelTitleRename(): void {
    setTitleDraft(props.conversation.title);
    setRenamingTitle(false);
  }

  async function saveTitleRename(): Promise<void> {
    if (titleSaveDisabled) {
      return;
    }
    setTitleSaving(true);
    try {
      const saved = await props.onRenameTitle(titleDraft);
      if (saved) {
        setRenamingTitle(false);
      }
    } finally {
      setTitleSaving(false);
    }
  }

  function handleTitleKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.preventDefault();
      void saveTitleRename();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelTitleRename();
    }
  }

  useEffect(() => {
    setRenamingTitle(false);
    setTitleSaving(false);
    setTitleDraft(props.conversation.title);
  }, [props.conversation.id]);

  useEffect(() => {
    if (!renamingTitle) {
      setTitleDraft(props.conversation.title);
    }
  }, [props.conversation.title, renamingTitle]);

  useEffect(() => {
    if (!renamingTitle) {
      return;
    }
    window.requestAnimationFrame(() => {
      const input = titleEditorRef.current?.querySelector("input");
      input?.focus();
      input?.select();
    });
  }, [renamingTitle]);

  return (
    <div className="topbar-chat-title">
      {renamingTitle ? (
        <div className="topbar-chat-title-editor" ref={titleEditorRef}>
          <Input
            value={titleDraft}
            maxLength={80}
            aria-label={t("Chat name")}
            disabled={titleSaving}
            data-testid="chat-title-input"
            onChange={(event) => setTitleDraft(event.target.value)}
            onKeyDown={handleTitleKeyDown}
          />
          <IconButton
            size="xs"
            icon={CheckIcon}
            label={t("Save chat name")}
            tooltip={t("Save chat name")}
            disabled={titleSaveDisabled}
            data-testid="chat-title-save"
            onClick={() => void saveTitleRename()}
          />
          <IconButton
            size="xs"
            icon={XIcon}
            label={t("Cancel chat name edit")}
            tooltip={t("Cancel chat name edit")}
            disabled={titleSaving}
            data-testid="chat-title-cancel"
            onClick={cancelTitleRename}
          />
        </div>
      ) : (
        <div className="topbar-chat-title-row">
          <span className="topbar-chat-title-text">{props.conversation.title}</span>
          <ChatViewTitleMenu />
          <IconButton
            size="xs"
            icon={PencilSimpleIcon}
            label={t("Edit chat name")}
            tooltip={t("Edit chat name")}
            data-testid="chat-title-edit"
            onClick={startTitleRename}
          />
        </div>
      )}
    </div>
  );
}
