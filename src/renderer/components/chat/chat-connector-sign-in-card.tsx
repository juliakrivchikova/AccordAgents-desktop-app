import { useState, type ReactNode } from "react";
import { PlugChargingIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import type {
  ChatAppToolApproval, ChatConnectorSignInRequest, ChatParticipant
} from "../../../shared/types";
import type { RespondToChatAppToolApproval } from "../../app/chat-action-types";
import { connectorSignInHost, signInReturnAddress, signInReturnTarget } from "../../../shared/connectorSignIn";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark } from "./chat-member-mark";
import { ChatTime } from "./chat-time";
import { ChatUsedApprovalLine } from "./chat-used-card-row";

function connectorSignInTitle(handle: string, request: ChatConnectorSignInRequest): string {
  const who = chatParticipantReference(handle);
  return request.action === "sign-in"
    ? t("{who} needs you to sign in to {connector}", { who, connector: request.connector })
    : t("{who} can't reach {connector}", { who, connector: request.connector });
}

/** What came of an answered card: a word or two for its line, and the whole
 *  of it for its tooltip. */
function connectorSignInEnding(approval: ChatAppToolApproval, request: ChatConnectorSignInRequest): { ended: string; detail: string } {
  if (approval.status === "approved") {
    if (!approval.consumedAt) return { ended: t("Reconnecting"), detail: t("Reconnecting {connector}…", { connector: request.connector }) };
    return approval.error
      ? { ended: t("Not connected"), detail: t(approval.error) }
      : { ended: t("Connected"), detail: t("Connected to {connector}.", { connector: request.connector }) };
  }
  if (approval.status === "denied") return { ended: t("Not now"), detail: t("Not now. {connector} stays as it was.", { connector: request.connector }) };
  return { ended: t("Closed"), detail: approval.error ? t("Closed: {error}", { error: t(approval.error) }) : t("Closed without an answer.") };
}

/** Cards whose Sign in was pressed in this window: the card asks for Done
 *  next, also after it was drawn again (another chat opened meanwhile). */
const openedSignIns = new Set<string>();

/** The card a member raises when its task needs an MCP server that is not
 *  connected (src/shared/connectorSignIn.ts). Sign in opens the address the
 *  member's CLI gave in the browser; Done tells the member's device to
 *  reconnect the server, Not now declines. A sign-in that returns to a cloud
 *  member's machine asks for the address the browser landed on, which Done
 *  hands to the member's CLI there. */
export function ChatConnectorSignInCard(props: {
  approval: ChatAppToolApproval;
  request: ChatConnectorSignInRequest;
  participants: ChatParticipant[];
  submitting: boolean;
  embedded?: boolean;
  /** One more button at the end of the card's row of buttons (the task box's Open in chat). */
  footerAction?: ReactNode;
  onRespond: RespondToChatAppToolApproval;
}): JSX.Element {
  useLocale();
  const { approval, request } = props;
  const requester = props.participants.find((participant) => participant.id === approval.requesterParticipantId);
  const requesterLabel = requester ? chatParticipantDisplayName(requester) : chatParticipantReference(approval.requesterHandle);
  // The sessions view names who asks by its task, the main session by nothing.
  const appText = useSessionsViewText();
  const requesterName = useSessionsViewLabel()(requesterLabel);
  const requesterAvatar = requester
    ? avatarForChatParticipant(requester, requesterLabel)
    : avatarForParticipant(requesterLabel, approval.requesterParticipantId);
  const pending = approval.status === "pending";
  const signIn = request.action === "sign-in" && Boolean(request.authUrl);
  const host = connectorSignInHost(request.authUrl);
  const [opened, setOpenedState] = useState(() => openedSignIns.has(approval.id));
  const setOpened = (value: boolean): void => {
    if (value) openedSignIns.add(approval.id);
    setOpenedState(value);
  };
  // A sign-in that returns to the member's computer: for a member on a
  // machine the browser here cannot bring it back, so the User pastes where
  // it landed.
  const remote = signIn && request.callbackOnMemberComputer === true && Boolean(approval.homeMachineId);
  const elsewhere = remote && Boolean(signInReturnTarget(request.authUrl));
  // Where it returns is not in its address (a pushed request): it can only be
  // finished on the machine.
  const unreachable = remote && !elsewhere;
  const [returnText, setReturnText] = useState("");
  const returnAddress = elsewhere ? signInReturnAddress(request.authUrl, returnText) : undefined;
  const returnWrong = elsewhere && returnText.trim() !== "" && !returnAddress;
  const [openError, setOpenError] = useState<string | undefined>();
  const title = appText(connectorSignInTitle(approval.requesterHandle, request));
  const queuedDecision = approval.machineDecisionPending;

  async function openSignIn(): Promise<void> {
    if (!request.authUrl) return;
    setOpenError(undefined);
    try {
      await window.consensus.openExternal(request.authUrl);
      setOpened(true);
    } catch (error) {
      setOpenError(error instanceof Error ? error.message : String(error));
    }
  }

  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={title}
        data-app-tool-approval-id={approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{t(queuedDecision.approve ? (request.action === "sign-in" ? "Done" : "Reconnect") : "Not now")}</strong>
          <p>{t("Waiting for {machine} to confirm.", { machine: queuedDecision.machineName })}</p>
        </div>
      </section>
    );
  }

  // Used: one line, like a folded urgent alert (the User, 2026-11-18); its
  // full outcome on hover.
  if (!pending) {
    return <ChatUsedApprovalLine approval={approval} kind={t("Connector sign-in")} icon={PlugChargingIcon} preview={request.connector} {...connectorSignInEnding(approval, request)} />;
  }

  const targetHost = host ?? t("the sign-in page");
  const requesterRef = chatParticipantReference(approval.requesterHandle);
  return (
    <section
      className={`chat-app-tool-approval-card is-review-change chat-connector-sign-in-card ${props.embedded ? "is-embedded" : ""} is-${approval.status}`}
      aria-label={title}
      data-app-tool-approval-id={approval.id}
      tabIndex={-1}
    >
      <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          {requesterName && <strong>{requesterName}</strong>}
          <span className="message-provider">{t("Needs a connector")}</span>
          <ChatTime className="message-when" at={approval.createdAt} />
        </div>
        <div className="chat-app-tool-approval-panel is-review-change">
          <div className="chat-app-tool-review-header">
            <div className="chat-app-tool-review-chip">
              <PlugChargingIcon size={13} aria-hidden />
              {request.connector}
            </div>
          </div>
          <div className="chat-connector-sign-in-content">
            <h3 className="chat-connector-sign-in-title">{title}</h3>
            {approval.cardRefusals?.length ? (
              <p className="chat-connector-sign-in-error">{t("Your earlier answer was not applied:")} {t(appText(approval.cardRefusals[approval.cardRefusals.length - 1].reason))}</p>
            ) : null}
            {request.reason && <p className="chat-connector-sign-in-reason">{request.reason}</p>}
            <p className="chat-connector-sign-in-hint">
              {unreachable
                ? appText(t("Signing in to {connector} finishes in a browser on the computer {requester} runs on, so it cannot be done from here.", { connector: request.connector, requester: requesterRef }))
                : elsewhere
                ? appText(opened
                  ? t("After signing in, the browser opens a page that does not load. Copy its whole address and paste it here, then press Done.")
                  : t("Sign in opens {host} in your browser. {connector} then sends the browser back to {requester}'s machine, to a page that does not load here: copy its address into this card.", { host: targetHost, connector: request.connector, requester: requesterRef }))
                : signIn
                ? opened
                  ? t("Finish signing in in your browser, then press Done.")
                  : t("Sign in opens {host} in your browser. When you have finished, press Done.", { host: targetHost })
                : t("It failed to connect. Fix it (start its program, or correct its settings), then press Reconnect.")}
            </p>
            {elsewhere && opened && (
              <Input
                value={returnText}
                placeholder="http://localhost:…/callback?code=…"
                aria-label={t("Address the browser opened after signing in")}
                aria-invalid={returnWrong || undefined}
                spellCheck={false}
                autoComplete="off"
                disabled={props.submitting}
                onChange={(event) => setReturnText(event.target.value)}
              />
            )}
            {returnWrong && <p className="chat-connector-sign-in-error">{t("This is not the address the sign-in returned to.")}</p>}
            {openError && <p className="chat-connector-sign-in-error">{openError}</p>}
          </div>
          <div className="chat-app-tool-review-footer">
            <button
              type="button"
              className="chat-app-tool-review-cancel"
              disabled={props.submitting}
              onClick={() => void props.onRespond(approval.id, false)}
            >
              {t("Not now")}
            </button>
            {signIn && opened && !unreachable && (
              <button type="button" className="chat-app-tool-review-cancel" disabled={props.submitting} onClick={() => void openSignIn()}>
                {t("Open again")}
              </button>
            )}
            <Button
              type="button"
              variant="default"
              size="sm"
              className="chat-app-tool-review-submit"
              disabled={props.submitting || (elsewhere && opened && !returnAddress)}
              onClick={() => signIn && !opened && !unreachable
                ? void openSignIn()
                : void props.onRespond(approval.id, true, undefined, undefined, undefined, undefined, undefined, returnAddress)}
            >
              {t(signIn ? (opened || unreachable ? "Done" : "Sign in") : "Reconnect")}
            </Button>
            {props.footerAction}
          </div>
        </div>
      </div>
    </section>
  );
}
