import { CheckCircleIcon, CaretDownIcon, CaretUpIcon, CopyIcon, ArrowBendUpLeftIcon, SmileyIcon, XIcon } from "@phosphor-icons/react";
import { usePopupsDeferred } from "@/components/ui/deferred-popups";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t, useLocale } from "@/renderer/lib/i18n";
import { CHAT_REACTION_EMOJIS } from "../../../shared/chatReactions";
import { canTakeBack } from "../../../shared/paperStatus";
import { ChatMessageHoverWhen } from "./chat-message-meta";
import { IconButton } from "../primitives";
import { ChatWaitingMessageActions } from "./chat-waiting-message";
import { ChatQueuedActions } from "./chat-queue";
import { ChatMessageForkButton } from "./chat-message-fork";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";

export function ChatMessageActionsBar({ props, d, copied, copyMessage, reactionPickerOpen, setReactionPickerOpen, toggleReaction }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
  copied: boolean;
  copyMessage: () => Promise<void>;
  reactionPickerOpen: boolean;
  setReactionPickerOpen: (open: boolean) => void;
  toggleReaction: (emoji: string) => void;
}): JSX.Element {
  useLocale();
  const { message } = props;
  const { accordLaunch, processingTranscriptOpen, isStreaming, repliedRows, showThreadActions, canCopy, canReact, hasProcessingTranscript, sessionsTurn, sessions } = d;
  const reactAndReplyActions = (
    <>
      {canReact && <ChatReactionPicker open={reactionPickerOpen} onOpenChange={setReactionPickerOpen} onPick={toggleReaction} />}
      {showThreadActions && (
        <IconButton
          size="xs"
          icon={ArrowBendUpLeftIcon}
          label={t("Reply in thread")}
          tooltip={t("Reply in thread")}
          onClick={() => props.onOpenThread?.(message.id)}
        />
      )}
    </>
  );

  // An Accord launch's text is the prompt for its lead, not hers to copy.
  const copyLabel = t(copied ? "Copied" : "Copy message");
  const copyButton = !accordLaunch && (
    <IconButton
      size="xs"
      icon={copied ? CheckCircleIcon : CopyIcon}
      label={copyLabel}
      tooltip={copyLabel}
      disabled={!canCopy}
      onClick={() => void copyMessage()}
    />
  );
  if (props.queued) {
    return (
      <div className="message-actions is-queued">
        <ChatQueuedActions messageId={message.id} row={props.queued} copy={copyButton} onTakeBack={props.onStopRun} />
      </div>
    );
  }

  const streamLabel = t(processingTranscriptOpen ? "Hide full stream" : "Show full stream");
  return (
          <div className={props.waiting?.length ? "message-actions is-waiting" : "message-actions"}>
            {sessions && !isStreaming && <ChatMessageHoverWhen createdAt={message.createdAt} />}
            {isStreaming && message.metadata?.runId && props.onStopRun && (
              <IconButton
                className="message-action-stop"
                size="xs"
                tone="danger"
                icon={XIcon}
                label={t("Stop response")}
                tooltip={t("Stop response")}
                onClick={() => props.onStopRun?.(message.metadata!.runId!)}
              />
            )}
            {hasProcessingTranscript && !sessionsTurn && !repliedRows && (
              <IconButton
                size="xs"
                icon={processingTranscriptOpen ? CaretUpIcon : CaretDownIcon}
                label={streamLabel}
                tooltip={streamLabel}
                pressed={processingTranscriptOpen}
                onClick={() => props.activityDisclosure.toggleProcessingTranscript(message.id)}
              />
            )}
            {copyButton}
            <ChatMessageForkButton message={message} />
            {reactAndReplyActions}
            {props.onStopRun && props.waiting?.map((line) => (
              <ChatWaitingMessageActions key={line.runId} {...line} onTakeBack={canTakeBack(message) ? props.onStopRun : undefined} onSendNow={props.onSendNow} />
            ))}
          </div>
  );
}

/** Add reaction and its picker. In a row nobody has pointed at or focused
 *  yet (DeferredPopups) the picker is not mounted: the button alone, saying
 *  what Radix's trigger says while closed. */
function ChatReactionPicker({ open, onOpenChange, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (emoji: string) => void;
}): JSX.Element {
  useLocale();
  // Until the row is pointed at, a click on the bare button opens the picker,
  // as the Popover's trigger would (a screen reader's click comes with no pointer).
  const deferred = usePopupsDeferred();
  const addReactionLabel = t("Add reaction");
  if (deferred && !open) {
    return (
      <IconButton
        size="xs" icon={SmileyIcon} label={addReactionLabel} aria-haspopup="dialog" aria-expanded={false} data-state="closed"
        onClick={() => onOpenChange(true)}
      />
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <IconButton size="xs" icon={SmileyIcon} label={addReactionLabel} tooltip={addReactionLabel} />
      </PopoverTrigger>
      <PopoverContent align="end" className="chat-reaction-popover">
        <div className="chat-reaction-picker" aria-label={t("Choose reaction")}>
          {CHAT_REACTION_EMOJIS.map((emoji) => (
            <button type="button" className="chat-reaction-option" onClick={() => onPick(emoji)} key={emoji}>
              {emoji}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
