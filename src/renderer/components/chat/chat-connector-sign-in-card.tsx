import { useEffect, useState, type ReactNode } from "react";
import { PlugChargingIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  ChatAppToolApproval, ChatConnectorSignInRequest, ChatParticipant
} from "../../../shared/types";
import type { RespondToChatAppToolApproval } from "../../app/chat-action-types";
import { connectorCardTitle, connectorSignInHost, newServerCardHint, signInReturnAddress, signInReturnTarget } from "../../../shared/connectorSignIn";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark } from "./chat-member-mark";
import { ChatTime } from "./chat-time";
import { ChatUsedApprovalLine } from "./chat-used-card-row";

/** What came of an answered card: a word or two for its line, and the whole
 *  of it for its tooltip. */
function connectorSignInEnding(approval: ChatAppToolApproval, request: ChatConnectorSignInRequest): { ended: string; detail: string } {
  const adding = request.action === "add";
  if (approval.status === "approved") {
    if (!approval.consumedAt) {
      return adding
        ? { ended: "Connecting", detail: `Connecting ${request.connector}…` }
        : { ended: "Reconnecting", detail: `Reconnecting ${request.connector}…` };
    }
    if (approval.error) return { ended: "Not connected", detail: approval.error };
    return adding
      ? { ended: "Added", detail: `Added ${request.connector} (${request.serverUrl}).` }
      : { ended: "Connected", detail: `Connected to ${request.connector}.` };
  }
  if (approval.status === "denied") {
    return { ended: "Not now", detail: adding ? `Not now. ${request.connector} was not added.` : `Not now. ${request.connector} stays as it was.` };
  }
  return { ended: "Closed", detail: approval.error ? `Closed: ${approval.error}` : "Closed without an answer." };
}

/** Cards whose Sign in was pressed in this window: the card asks for Done
 *  next, also after it was drawn again (another chat opened meanwhile). */
const openedSignIns = new Set<string>();

/** New servers' cards answered Connect in this window, and when: a sign-in
 *  that follows one soon opens its page by itself, as `codex mcp add` does,
 *  and only on the device she pressed Connect on. */
const connectedHere = new Map<string, number>();
const SIGN_IN_FOLLOWS_WITHIN_MS = 2 * 60_000;

function takeFollowingSignIn(approval: ChatAppToolApproval, request: ChatConnectorSignInRequest): boolean {
  const pressedAt = approval.status === "pending" && request.authUrl && request.afterApprovalId ? connectedHere.get(request.afterApprovalId) : undefined;
  if (pressedAt === undefined) return false;
  connectedHere.delete(request.afterApprovalId!);
  return Date.now() - pressedAt < SIGN_IN_FOLLOWS_WITHIN_MS;
}

/** The card a member raises when its task needs an MCP server that is not
 *  connected, or one its CLI does not have (src/shared/connectorSignIn.ts):
 *  that card shows the new server's whole address, and Connect adds it.
 *  Sign in opens the address the member's CLI gave in the browser; Done tells the member's device to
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
  const adding = request.action === "add";
  const requesterReference = chatParticipantReference(approval.requesterHandle);
  const title = appText(connectorCardTitle(requesterReference, request));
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

  // After Connect on this computer: the sign-in page at once. When it does
  // not open, the card says why and Sign in is still there. One that cannot
  // be finished from here is not opened.
  useEffect(() => {
    if (takeFollowingSignIn(approval, request) && !unreachable) void openSignIn();
  }, [approval.id]);

  function connect(): void {
    connectedHere.set(approval.id, Date.now());
    void props.onRespond(approval.id, true);
  }

  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={title}
        data-app-tool-approval-id={approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{queuedDecision.approve ? (adding ? "Connect" : request.action === "sign-in" ? "Done" : "Reconnect") : "Not now"}</strong>
          <p>Waiting for {queuedDecision.machineName} to confirm.</p>
        </div>
      </section>
    );
  }

  // Used: one line, like a folded urgent alert (the User, 2026-11-18); its
  // full outcome on hover.
  if (!pending) {
    return <ChatUsedApprovalLine approval={approval} kind="Connector sign-in" icon={PlugChargingIcon} preview={request.connector} {...connectorSignInEnding(approval, request)} />;
  }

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
          <span className="message-provider">Needs a connector</span>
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
              <p className="chat-connector-sign-in-error">Your earlier answer was not applied: {appText(approval.cardRefusals[approval.cardRefusals.length - 1].reason)}</p>
            ) : null}
            {adding && <p className="chat-connector-sign-in-address">{request.serverUrl}</p>}
            {request.reason && <p className="chat-connector-sign-in-reason">{request.reason}</p>}
            <p className="chat-connector-sign-in-hint">
              {adding
                ? appText(newServerCardHint(requesterReference, request, Boolean(approval.homeMachineId)))
                : unreachable
                ? appText(`Signing in to ${request.connector} finishes in a browser on the computer ${chatParticipantReference(approval.requesterHandle)} runs on, so it cannot be done from here.`)
                : elsewhere
                ? appText(opened
                  ? "After signing in, the browser opens a page that does not load. Copy its whole address and paste it here, then press Done."
                  : `Sign in opens ${host ?? "the sign-in page"} in your browser. ${request.connector} then sends the browser back to ${chatParticipantReference(approval.requesterHandle)}'s machine, to a page that does not load here: copy its address into this card.`)
                : signIn
                ? opened
                  ? "Finish signing in in your browser, then press Done."
                  : `Sign in opens ${host ?? "the sign-in page"} in your browser. When you have finished, press Done.`
                : "It failed to connect. Fix it (start its program, or correct its settings), then press Reconnect."}
            </p>
            {elsewhere && opened && (
              <Input
                value={returnText}
                placeholder="http://localhost:…/callback?code=…"
                aria-label="Address the browser opened after signing in"
                aria-invalid={returnWrong || undefined}
                spellCheck={false}
                autoComplete="off"
                disabled={props.submitting}
                onChange={(event) => setReturnText(event.target.value)}
              />
            )}
            {returnWrong && <p className="chat-connector-sign-in-error">This is not the address the sign-in returned to.</p>}
            {openError && <p className="chat-connector-sign-in-error">{openError}</p>}
          </div>
          <div className="chat-app-tool-review-footer">
            <button
              type="button"
              className="chat-app-tool-review-cancel"
              disabled={props.submitting}
              onClick={() => void props.onRespond(approval.id, false)}
            >
              Not now
            </button>
            {signIn && opened && !unreachable && (
              <button type="button" className="chat-app-tool-review-cancel" disabled={props.submitting} onClick={() => void openSignIn()}>
                Open again
              </button>
            )}
            <Button
              type="button"
              variant="default"
              size="sm"
              className="chat-app-tool-review-submit"
              disabled={props.submitting || (elsewhere && opened && !returnAddress)}
              onClick={() => adding ? connect() : signIn && !opened && !unreachable
                ? void openSignIn()
                : void props.onRespond(approval.id, true, undefined, undefined, undefined, undefined, undefined, returnAddress)}
            >
              {adding ? "Connect" : signIn ? (opened || unreachable ? "Done" : "Sign in") : "Reconnect"}
            </Button>
            {props.footerAction}
          </div>
        </div>
      </div>
    </section>
  );
}
