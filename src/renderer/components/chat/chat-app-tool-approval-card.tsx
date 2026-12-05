import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, ArrowElbowDownLeftIcon, SparkleIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import type {
  ChatAppToolApproval,
  ChatAppToolApprovalRequest,
  ChatAppToolApprovalScope,
  ChatClaudePlanDecision,
  ChatUserQuestionAnswers,
  ChatParticipant,
  ChatParticipantChangeRequest,
  ChatParticipantConfig,
  CliProviderHost,
  ChatRoleChangeRequest,
  ChatRoleConfig,
  ChatRoleParticipantChangeRequest
} from "../../../shared/types";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { MarkdownText } from "../content/markdown-text";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark } from "./chat-member-mark";
import { formatChatTime } from "./chat-format";
import { APP_ROSTER_REQUEST_CHANGE_TOOL, CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID, chatApprovalKeyboardAction, chatApprovalShowsGenericSkip, chatCodexApprovalRequest, chatCodexApprovalShowsCancel, chatParticipantChangeRequest, chatParticipantRequestApprovalRequest, chatPermissionChangeRequest, chatRoleChangeRequest, chatRoleParticipantChangeRequest, chatSelfCompactionRequest, chatToolPermissionRequest, participantProviderLabel } from "./chat-conversation-data";
import { chatCodexApprovalShowsCompactResult } from "./chat-codex-approval-presentation";
import { approvalOptions, approvalQuestion, approvalReason, ChatAppToolReviewFooter, ChatAppToolReviewResult, ChatAppToolReviewStatus, participantReviewChipLabel, reviewPrimaryLabel, roleReviewChipLabel, temporaryRolesForReview } from "./chat-app-tool-approval-review";
import { ChatCodexApprovalResult, ChatToolPermissionResult } from "./chat-codex-approval-result";
import { ChatAppToolPermissionOperation, ChatAppToolParticipantRequestOperation, ChatAppToolPermissionPromptOperation } from "./chat-app-tool-permission-operations";
import { ChatAppToolRosterOperation, ChatAppToolRosterPermissionEnvelope, RosterApprovalTitle, rosterApprovalQuestion } from "./chat-app-tool-roster";
import { ChatAppToolRoleChangeOperation } from "./chat-app-tool-role-operation";
import { ChatAppToolParticipantChangeOperation } from "./chat-app-tool-participant-operation";
import { ChatCodexApprovalOperation } from "./chat-codex-approval-operation";
import { ChatScriptApprovalCard } from "./chat-script-approval-card";
import { chatClaudePlanApprovalRequest, chatConnectorSignInRequest, chatEnvironmentSaveRequest, chatParticipantRemovalRequest, chatScriptChangeRequest, chatToolPermissionAllowsChatScope } from "./chat-app-tool-data";
import { ChatEnvironmentApprovalCard } from "./chat-environment-approval-card";
import { ChatClaudePlanApprovalCard } from "./chat-claude-plan-approval-card";
import { ChatUserQuestionCard } from "./chat-user-question-card";
import { chatUserQuestionSet } from "../../../shared/userQuestions";
import { ChatConnectorSignInCard } from "./chat-connector-sign-in-card";
import { ChatCompactionApprovalCard } from "./chat-compaction-approval-card";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { chatToolPermissionScopeSummary } from "../../../shared/toolPermissionScope";
import { acpApprovalCli } from "../../../shared/codexApproval";
import { ChatAppToolMemberRemovalOperation, ChatAppToolMemberRemovalResult, memberRemovalOptions, memberRemovalQuestion } from "./chat-app-tool-member-removal";

/** Scheduled-script proposals, Settings → Environment saves, connector sign-ins, compaction
 *  requests, Claude Code's plan approvals and the CLIs' own questions have their own cards;
 *  every other approval uses the generic one. */
export function ChatAppToolApprovalCard(props: Parameters<typeof GenericChatAppToolApprovalCard>[0]): JSX.Element {
  const request = chatScriptChangeRequest(props.approval);
  const signIn = chatConnectorSignInRequest(props.approval);
  const compaction = chatSelfCompactionRequest(props.approval);
  const plan = chatClaudePlanApprovalRequest(props.approval);
  const environment = chatEnvironmentSaveRequest(props.approval);
  const question = chatUserQuestionSet(props.approval.request);
  if (question) return <ChatUserQuestionCard {...props} question={question} />;
  return request
    ? <ChatScriptApprovalCard {...props} request={request} />
    : environment
      ? <ChatEnvironmentApprovalCard {...props} request={environment} />
    : signIn
      ? <ChatConnectorSignInCard {...props} request={signIn} />
      : compaction
        ? <ChatCompactionApprovalCard {...props} request={compaction} />
        : plan
          ? <ChatClaudePlanApprovalCard {...props} request={plan} />
          : <GenericChatAppToolApprovalCard {...props} />;
}

function GenericChatAppToolApprovalCard(props: {
  approval: ChatAppToolApproval;
  participants: ChatParticipant[];
  savedParticipants: ChatParticipantConfig[];
  cliProviderHosts?: CliProviderHost[];
  roles: ChatRoleConfig[];
  submitting: boolean;
  embedded?: boolean;
  /** One more button at the end of the card's row of buttons (the task box's Open in chat). */
  footerAction?: ReactNode;
  onRespond: (
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers
  ) => Promise<void>;
}): JSX.Element {
  const requester = props.participants.find((participant) => participant.id === props.approval.requesterParticipantId);
  const permissionRequest = chatPermissionChangeRequest(props.approval);
  const toolPermissionRequest = chatToolPermissionRequest(props.approval, requester?.agentMode);
  const combinedRequest = chatRoleParticipantChangeRequest(props.approval);
  const roleRequest = chatRoleChangeRequest(props.approval);
  const participantChange = chatParticipantChangeRequest(props.approval);
  const memberRemoval = chatParticipantRemovalRequest(props.approval);
  const participantRequest = chatParticipantRequestApprovalRequest(props.approval);
  const codexRequest = chatCodexApprovalRequest(props.approval);
  const showCodexCancel = chatCodexApprovalShowsCancel(codexRequest);
  const inferredParticipantRequest = participantRequest?.source === "inferred";
  const preferOnceApproval = Boolean(
    permissionRequest && permissionRequest.kind !== "portable" ||
    toolPermissionRequest?.agentMode === "auto"
  );
  const added = props.approval.toolName === APP_ROSTER_REQUEST_CHANGE_TOOL && "operations" in props.approval.request
    ? props.approval.request.operations.filter((operation) => operation.type === "add")
    : [];
  const rosterApproval = !permissionRequest && !combinedRequest && !roleRequest && !participantChange && !participantRequest && added.length > 0;
  // The sessions view names the asking member by its task and the main
  // session by nothing, in its "who" and in every sentence of the card.
  const appText = useSessionsViewText();
  const nameOf = useSessionsViewLabel();
  const [combinedDraft, setCombinedDraft] = useState<ChatRoleParticipantChangeRequest | undefined>(combinedRequest);
  const [roleDraft, setRoleDraft] = useState<ChatRoleChangeRequest | undefined>(combinedRequest?.roleRequest ?? roleRequest);
  const [participantDraft, setParticipantDraft] = useState<ChatParticipantChangeRequest | undefined>(combinedRequest?.participantRequest ?? participantChange);
  const effectiveCombinedRequest = combinedRequest
    ? combinedDraft ?? {
        ...combinedRequest,
        roleRequest: roleDraft ?? combinedRequest.roleRequest,
        participantRequest: participantDraft ?? combinedRequest.participantRequest
      }
    : undefined;
  const effectiveRoleRequest = effectiveCombinedRequest?.roleRequest ?? (roleRequest ? roleDraft ?? roleRequest : undefined);
  const effectiveParticipantChange = effectiveCombinedRequest?.participantRequest ?? (participantChange ? participantDraft ?? participantChange : undefined);
  const reviewChange = Boolean(effectiveCombinedRequest || effectiveRoleRequest || effectiveParticipantChange);
  const readOnly = props.approval.status !== "pending";
  const options: Array<{
    key: string;
    label: string;
    detail?: string;
    approve: boolean;
    scope?: ChatAppToolApprovalScope;
    codexDecisionId?: string;
  }> = codexRequest
    ? codexRequest.options.map((option) => ({
        key: option.id,
        label: option.label,
        detail: option.detail,
        approve: option.outcome === "approve",
        codexDecisionId: option.id
      }))
    : memberRemoval ? memberRemovalOptions(memberRemoval) : approvalOptions(
    props.approval,
    permissionRequest,
    effectiveRoleRequest,
    effectiveParticipantChange,
    participantRequest,
    toolPermissionRequest,
    added,
    inferredParticipantRequest
    );
  const defaultIndex = codexRequest || rosterApproval || preferOnceApproval || inferredParticipantRequest ? 0 : Math.min(1, options.length - 1);
  const [selectedIndex, setSelectedIndex] = useState(defaultIndex);
  const requesterLabel = requester ? chatParticipantDisplayName(requester) : chatParticipantReference(props.approval.requesterHandle);
  const requesterAvatar = requester
    ? avatarForChatParticipant(requester, requesterLabel)
    : avatarForParticipant(requesterLabel, props.approval.requesterParticipantId);
  const approvalPrompt = codexRequest
    ? showCodexCancel
      ? `${chatParticipantReference(props.approval.requesterHandle)} wants to retry an action denied by Codex Auto Review`
      : `${chatParticipantReference(props.approval.requesterHandle)} needs approval before ${acpApprovalCli(codexRequest.method) ?? "Codex"} can continue`
    : effectiveCombinedRequest
      ? `${chatParticipantReference(props.approval.requesterHandle)} wants to create a role and add a member`
      : memberRemoval ? memberRemovalQuestion(props.approval, memberRemoval) : approvalQuestion(props.approval, permissionRequest, effectiveRoleRequest, effectiveParticipantChange, participantRequest, toolPermissionRequest);
  const displayPrompt = appText(rosterApproval ? rosterApprovalQuestion(props.approval, added) : approvalPrompt);
  const requesterName = nameOf(requesterLabel);

  // A removal its member's setting allowed asked nobody: no decision to
  // confirm, it waits like a local member's (memberRemovalResultSummary).
  const queuedDecision = memberRemoval && props.approval.status === "auto-applied" ? undefined : props.approval.machineDecisionPending;
  // An answer the member's device could not apply: the card asks again, and
  // says why (a script's keys missing, a phone's approval of a script's code).
  const lastRefusal = props.approval.status === "pending" ? props.approval.cardRefusals?.at(-1) : undefined;
  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={displayPrompt}
        data-app-tool-approval-id={props.approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{queuedDecision.approve ? "Approval saved" : "Refusal saved"}</strong>
          <p>Waiting for machine {queuedDecision.machineName} to confirm the decision.</p>
        </div>
      </section>
    );
  }

  // Used: one line, like a folded urgent alert (the User, 2026-11-18).
  if ((reviewChange || memberRemoval) && readOnly) {
    return memberRemoval ? <ChatAppToolMemberRemovalResult approval={props.approval} request={memberRemoval} /> : (
      <ChatAppToolReviewResult
        approval={props.approval}
        roleRequest={combinedRequest?.roleRequest ?? roleRequest}
        participantChange={combinedRequest?.participantRequest ?? participantChange}
        combinedRequest={combinedRequest}
        savedParticipants={props.savedParticipants}
      />
    );
  }

  if (chatCodexApprovalShowsCompactResult(props.approval)) {
    return <ChatCodexApprovalResult approval={props.approval} />;
  }
  if (toolPermissionRequest && readOnly) return <ChatToolPermissionResult approval={props.approval} />;

  function submit(): void {
    if (readOnly) {
      return;
    }
    const option = options[Math.min(selectedIndex, options.length - 1)];
    if (option) {
      const draftOverride = option.approve
        ? effectiveCombinedRequest ?? effectiveRoleRequest ?? effectiveParticipantChange
        : undefined;
      void props.onRespond(props.approval.id, option.approve, option.scope, draftOverride, option.codexDecisionId);
    }
  }

  function approveReviewChange(): void {
    if (readOnly) {
      return;
    }
    const option = options.find((item) => item.approve);
    if (!option) {
      return;
    }
    void props.onRespond(
      props.approval.id,
      true,
      option.scope,
      effectiveCombinedRequest ?? effectiveRoleRequest ?? effectiveParticipantChange
    );
  }

  function handleOptionsKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (props.submitting) {
      return;
    }
    const action = chatApprovalKeyboardAction(event.key, selectedIndex, options.length);
    if (!action) return;
    event.preventDefault();
    if (action.type === "submit") {
      submit();
    } else {
      setSelectedIndex(action.index);
    }
  }

  return (
    <section
      className={`chat-app-tool-approval-card ${props.embedded ? "is-embedded" : ""} ${rosterApproval ? "is-roster-request" : ""} ${reviewChange ? "is-review-change" : ""} is-${props.approval.status}`}
      aria-label={displayPrompt}
      data-app-tool-approval-id={props.approval.id}
      tabIndex={-1}
    >
      <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          {requesterName && <strong>{requesterName}</strong>}
          {requester && <span className="message-provider">{reviewChange ? "Proposes changes for your approval" : participantProviderLabel(requester.kind, requester.hostLabel)}</span>}
          <span className="message-when">{formatChatTime(props.approval.createdAt)}</span>
        </div>
        <div className={`chat-app-tool-approval-panel ${rosterApproval ? "is-roster-request" : ""} ${reviewChange ? "is-review-change" : ""}`}>
          {rosterApproval && <div className="chat-app-tool-approval-eyebrow">Member request</div>}
          {reviewChange && (
            <div className="chat-app-tool-review-header">
              <div className="chat-app-tool-review-chip">
                <SparkleIcon size={13} aria-hidden />
                {effectiveCombinedRequest ? "Role + member" : effectiveRoleRequest ? roleReviewChipLabel(effectiveRoleRequest) : participantReviewChipLabel(effectiveParticipantChange)}
              </div>
            </div>
          )}
          {!reviewChange && <h3>{rosterApproval ? <RosterApprovalTitle requesterHandle={props.approval.requesterHandle} added={added} /> : displayPrompt}</h3>}
          {lastRefusal && <div className="chat-app-tool-approval-reason">Your earlier answer was not applied: {appText(lastRefusal.reason)}</div>}
          {readOnly && <ChatAppToolReviewStatus approval={props.approval} />}
          <fieldset className="chat-app-tool-review-fieldset" disabled={props.submitting}>
          {codexRequest ? (
            <ChatCodexApprovalOperation request={codexRequest} />
          ) : permissionRequest ? (
            <ChatAppToolPermissionOperation request={permissionRequest} />
          ) : toolPermissionRequest ? (
            <ChatAppToolPermissionPromptOperation request={toolPermissionRequest} />
          ) : effectiveCombinedRequest ? (
            <div className="chat-app-tool-review-stack">
              <ChatAppToolRoleChangeOperation
                request={effectiveCombinedRequest.roleRequest}
                roles={props.roles}
                savedParticipants={props.savedParticipants}
                onChange={(nextRoleRequest) => {
                  setRoleDraft(nextRoleRequest);
                  setCombinedDraft((current) => ({
                    ...(current ?? effectiveCombinedRequest),
                    roleRequest: nextRoleRequest
                  }));
                }}
              />
              <div className="chat-app-tool-review-dependency">This member will use the new role.</div>
              <ChatAppToolParticipantChangeOperation
                request={effectiveCombinedRequest.participantRequest}
                roles={[...props.roles, ...temporaryRolesForReview(effectiveCombinedRequest.roleRequest)]}
                savedParticipants={props.savedParticipants}
                cliProviderHosts={props.cliProviderHosts ?? []}
                onChange={(nextParticipantRequest) => {
                  setParticipantDraft(nextParticipantRequest);
                  setCombinedDraft((current) => ({
                    ...(current ?? effectiveCombinedRequest),
                    participantRequest: nextParticipantRequest
                  }));
                }}
              />
            </div>
          ) : effectiveRoleRequest ? (
            <ChatAppToolRoleChangeOperation
              request={effectiveRoleRequest}
              roles={props.roles}
              savedParticipants={props.savedParticipants}
              onChange={setRoleDraft}
            />
          ) : effectiveParticipantChange ? (
            <ChatAppToolParticipantChangeOperation
              request={effectiveParticipantChange}
              roles={props.roles}
              savedParticipants={props.savedParticipants}
              cliProviderHosts={props.cliProviderHosts ?? []}
              onChange={setParticipantDraft}
            />
          ) : memberRemoval ? (
            <ChatAppToolMemberRemovalOperation approval={props.approval} request={memberRemoval} />
          ) : participantRequest ? (
            <ChatAppToolParticipantRequestOperation request={participantRequest} requesterHandle={props.approval.requesterHandle} />
          ) : (
            <div className="chat-app-tool-roster-list">
              {added.map((operation, index) => (
                <ChatAppToolRosterOperation operation={operation} roles={props.roles} key={`${operation.participant.handle}-${index}`} />
              ))}
            </div>
          )}
          </fieldset>
          {approvalReason(props.approval, effectiveCombinedRequest) && !effectiveRoleRequest && !codexRequest && (
            <div className="chat-app-tool-approval-reason">
              <MarkdownText content={approvalReason(props.approval, effectiveCombinedRequest) ?? ""} />
            </div>
          )}
          {rosterApproval && <ChatAppToolRosterPermissionEnvelope operations={added} />}
          {permissionRequest && (
            <p className="chat-app-tool-scope-note">
              {appText(`Applies only to ${requesterLabel}. Allow once expires after the next run; chat grants stay enabled for this member in this chat.`)}
            </p>
          )}
          {toolPermissionRequest && (
            <p className="chat-app-tool-scope-note">
              {appText(toolPermissionRequest.agentMode === "auto"
                ? `Applies only to ${requesterLabel}. Claude Auto approvals are per occurrence and do not grant future calls.`
                : toolPermissionRequest.chatScope
                  ? `Applies only to ${requesterLabel}. Allow once approves this blocked call; the chat grant lets it ${chatToolPermissionScopeSummary(toolPermissionRequest.chatScope)} in this chat without asking.`
                  : !chatToolPermissionAllowsChatScope(toolPermissionRequest)
                    ? `Applies only to ${requesterLabel}. Allow once approves this blocked call; the next one asks again.`
                    : `Applies only to ${requesterLabel}. Allow once approves this blocked call; chat grants apply to future ${toolPermissionRequest.toolName} calls from this member in this chat.`)}
            </p>
          )}
          {participantRequest && (
            <p className="chat-app-tool-scope-note">
              {appText(`Approval runs the requested member${participantRequest.requests.length === 1 ? "" : "s"} and then returns to ${requesterLabel} after replies or errors. ${inferredParticipantRequest ? "Inferred requests are approved one time." : "Chat grants apply only to this requester and target set."}`)}
            </p>
          )}
          {codexRequest && (
            <p className="chat-app-tool-scope-note">
              This decision applies only to the blocked Codex callback. Session options stay inside this Codex session and do not create a chat-wide grant.
            </p>
          )}
          {readOnly ? null : reviewChange ? (
            <ChatAppToolReviewFooter
              primaryLabel={reviewPrimaryLabel(effectiveRoleRequest, effectiveParticipantChange, effectiveCombinedRequest)}
              submitting={props.submitting}
              onCancel={() => void props.onRespond(props.approval.id, false)}
              onApprove={approveReviewChange}
              extra={props.footerAction}
            />
          ) : (
            <>
              <div
                className="chat-approval-options"
                role="listbox"
                tabIndex={0}
                aria-label="Approval options"
                onKeyDown={handleOptionsKeyDown}
              >
                {options.map((option, index) => (
              <button
                type="button"
                role="option"
                aria-selected={index === selectedIndex}
                className={`chat-approval-option ${index === selectedIndex ? "selected" : ""}`}
                disabled={props.submitting}
                onClick={() => setSelectedIndex(index)}
                key={option.key}
              >
                <span className="chat-approval-option-num">{index + 1}.</span>
                <span className="chat-approval-option-copy">
                  <span className="chat-approval-option-label">{appText(option.label)}</span>
                  {option.detail && <span className="chat-approval-option-detail">{option.detail}</span>}
                </span>
                {index === selectedIndex && (
                  <span className="chat-approval-option-keys" aria-hidden>
                    <ArrowUpIcon size={16} />
                    <ArrowDownIcon size={16} />
                  </span>
                )}
              </button>
                ))}
              </div>
              <div className="chat-approval-footer">
                {(showCodexCancel || chatApprovalShowsGenericSkip(codexRequest)) && (
                  <button
                    type="button"
                    className="chat-approval-skip"
                    disabled={props.submitting}
                    onClick={() => void props.onRespond(
                      props.approval.id,
                      false,
                      undefined,
                      undefined,
                      showCodexCancel ? CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID : undefined
                    )}
                  >
                    {showCodexCancel ? "Cancel" : "Skip"}
                  </button>
                )}
                <Button variant="default" size="sm" className="chat-approval-submit" disabled={props.submitting} onClick={submit}>
                  <span>Submit</span>
                  <ArrowElbowDownLeftIcon size={14} aria-hidden />
                </Button>
                {props.footerAction}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
