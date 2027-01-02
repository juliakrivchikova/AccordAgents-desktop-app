import { useId, type KeyboardEvent, type ReactNode } from "react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { ChatComposerSendButton } from "./chat-composer-send-button";
import { useSendSpoken } from "./speaking-field";
import type { FieldFiles } from "./use-attached-files";
import { WritingField } from "./writing-field";

interface ChatCardFieldProps {
  /** What is dictated into it, for a card that sends it in another way too (speaking-field.ts). */
  name?: string;
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  submitting: boolean;
  canSend: boolean;
  onSend: () => void;
  /** What is attached beside its words. */
  files?: FieldFiles;
  /** Quiet actions beside the round button (Cancel). */
  children?: ReactNode;
}

/** A card's own answer, written as in the composer: one field with the
 *  composer's round button in it (the User, 2026-11-25); Enter sends it. */
export const ChatCardField = ({ name: given, value, onChange, label, placeholder, submitting, canSend, onSend, files, children }: ChatCardFieldProps): JSX.Element => {
  useLocale();
  const own = useId();
  const name = given ?? own;
  const spoken = useSendSpoken(name, () => { if (canSend) onSend(); });
  const sendOnEnter = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    spoken.send();
  };
  return (
    <WritingField className="max-h-60 min-h-5 leading-5" aria-label={label} placeholder={placeholder} rows={1} value={value} disabled={submitting}
      names={[name]} files={files} onValueChange={onChange} onKeyDown={sendOnEnter}>
      {children}
      <ChatComposerSendButton label={t("Submit")} canSend={canSend || spoken.isSpeaking} draftEmpty={false} isRunning={submitting} onSend={spoken.send} />
    </WritingField>
  );
};
