import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

import { Textarea } from "@/components/ui/textarea";
import { t, useLocale } from "@/renderer/lib/i18n";
import { ChatComposerSendButton } from "./chat-composer-send-button";
import { useFieldDictation, useSendSpoken } from "./speaking-field";
import { SpeechToTextButton } from "./speech-to-text-button";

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
  /** Quiet actions beside the round button (Cancel). */
  children?: ReactNode;
}

/** A card's own answer, written as in the composer: one field with the
 *  composer's round button in it (the User, 2026-11-25); Enter sends it. */
export const ChatCardField = ({ name: given, value, onChange, label, placeholder, submitting, canSend, onSend, children }: ChatCardFieldProps): JSX.Element => {
  useLocale();
  const field = useRef<HTMLTextAreaElement>(null);
  const own = useId();
  const name = given ?? own;
  const dictation = useFieldDictation({ names: [name], field, value, onChange });
  const spoken = useSendSpoken(name, () => { if (canSend) onSend(); });
  const sendOnEnter = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    spoken.send();
  };
  return (
    <div className="chat-card-field" data-in-use={spoken.isSpeaking || undefined}>
      <Textarea
        ref={field}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={sendOnEnter}
        className="max-h-60 min-h-5 resize-none rounded-none border-0 bg-transparent p-0 leading-5 focus-visible:border-0 focus-visible:ring-0"
        aria-label={label}
        placeholder={placeholder}
        rows={1}
        disabled={submitting}
      />
      <div className="chat-card-field-actions">
        {children}
        <SpeechToTextButton dictation={dictation} disabled={submitting} />
        <ChatComposerSendButton label={t("Submit")} canSend={canSend || spoken.isSpeaking} draftEmpty={false} isRunning={submitting} onSend={spoken.send} />
      </div>
    </div>
  );
};
