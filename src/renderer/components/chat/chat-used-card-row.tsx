import { useMemo, useState } from "react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, tMessage, useLocale, appSentence } from "@/renderer/lib/i18n";
import type { ChatAppToolApproval } from "../../../shared/types";
import { chatParticipantReference } from "../conversation/conversation-display";
import { formatChatTime } from "./chat-format";
import { mainSessionNameIn, useSessionsViewLabel, useSessionsViewNames, useSessionsViewText } from "./chat-sessions-links";
import { sessionsViewSummaryText } from "../../../shared/sessionsViewText";
import { usedApprovalShown } from "./chat-approval-texts";
import { useCardSettleClass } from "./chat-answered-cards";
import { ChatUsedCardBody } from "./chat-used-card-body";
import { ChatCardRow } from "./chat-card-row";

/**
 * A used approval card in one line, like a folded urgent alert or choice (the
 * User, 2026-11-16 and 2026-11-18): its icon, what it was about, then who
 * asked, how it ended and when. A click opens it (the User, 2026-12-13): the
 * card as it asked, read-only, with the answer given (ChatUsedCardBody);
 * folded again by the same line. Open or folded is this window's own state.
 * It stands aligned with the messages' text and is found by its id
 * (Activity's Open in chat).
 */
export function ChatUsedApprovalLine(props: {
  approval: ChatAppToolApproval;
  /** What kind of card it was, for its accessible name (its icon says it). Every text here comes as it is shown. */
  kind: string;
  icon: PhosphorIcon;
  /** What the card was about. */
  preview: string;
  /** How it ended, in a word or two. */
  ended: string;
  /** The whole ending, instead of who asked and `ended` (a question's answer and who gave it). */
  outcome?: string;
  /** Leave out the time (a line whose ending already names one). */
  withoutTime?: boolean;
  /** More than the line says: why it ended so. */
  detail?: string;
  /** The preview is the app's words about members ("Remove @gera from this
   *  chat"), worded without handles in the sessions view; otherwise (a
   *  command, a task's name) it is shown exactly as written. */
  appPreview?: boolean;
}): JSX.Element {
  const locale = useLocale();
  // The sessions view names who asked by its task, the main session by
  // nothing, and what the card was about without handles.
  const appText = useSessionsViewText();
  const names = useSessionsViewNames();
  const requester = useSessionsViewLabel()(chatParticipantReference(props.approval.requesterHandle));
  const said = props.appPreview ? t(appSentence(props.preview)) : props.preview;
  const preview = props.appPreview ? sessionsViewSummaryText(said, names, locale === "en" ? undefined : mainSessionNameIn(said)) : said;
  // Its CLI never got the decision: said in the line, in place of who asked, and never cut.
  const missed = props.approval.decisionNotReceived && props.approval.error ? tMessage(props.approval.error) : undefined;
  const reason = missed ?? props.detail;
  const detail = reason ? appText(reason) : undefined;
  const at = props.withoutTime ? undefined : props.approval.updatedAt;
  // Answered by the chat's main session, not by her (app_chat_answer_approval),
  // or declined so a request of its could be taken at once.
  const by = props.approval.answeredBy;
  const baseEnded = props.ended;
  // "the main session", not its handle, which the sessions view leaves out.
  const ended = by
    ? by.forRequestMessageId
      ? t("{ended} by the main session for its request", { ended: baseEnded })
      : t("{ended} by the main session", { ended: baseEnded })
    : baseEnded;
  const outcome = props.outcome ?? `${requester ? `${requester} · ` : ""}${appText(ended)}`;
  const [open, setOpen] = useState(false);
  const settleClass = useCardSettleClass(props.approval.id);
  const view = useMemo(() => (open ? usedApprovalShown(props.approval, appText) : undefined), [open, props.approval, appText, locale]);
  return (
    <section
      className={`chat-used-approval is-${props.approval.status}${open ? " is-open" : ""}${settleClass}`}
      aria-label={[props.kind, `${preview}: ${outcome}${at ? ` ${formatChatTime(at)}` : ""}`, detail].filter(Boolean).join(". ")}
      data-app-tool-approval-id={props.approval.id}
      tabIndex={-1}
    >
      <ChatCardRow icon={props.icon} preview={preview} outcome={missed ? appText(ended) : outcome} at={at} open={open} onToggle={() => setOpen((current) => !current)}
        outcomeEnd={missed && ` · ${missed.replace(/[。.]$/, "")}`} />
      <Fold open={open} motion="fade">
        {view && (
          <ChatUsedCardBody
            view={view}
            conversationId={props.approval.conversationId}
            ended={baseEnded}
            // A question card's answers are shown above: not said again.
            reason={view.questions && props.approval.status === "approved" && !props.approval.error ? undefined : reason}
          />
        )}
      </Fold>
    </section>
  );
}
