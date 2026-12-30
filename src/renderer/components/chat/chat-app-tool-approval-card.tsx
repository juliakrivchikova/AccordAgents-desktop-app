import { useState, type KeyboardEvent, type ReactNode } from "react";
import { SparkleIcon } from "@phosphor-icons/react";

import type {
  ChatAppToolApproval,
  ChatParticipant,
  ChatParticipantChangeRequest,
  ChatParticipantConfig,
  CliProviderHost,
  ChatRoleChangeRequest,
  ChatRoleConfig,
  ChatRoleParticipantChangeRequest
} from "../../../shared/types";
import type { RespondToChatAppToolApproval } from "../../app/chat-action-types";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { MarkdownText } from "../content/markdown-text";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark, useChatSessionsPresentation } from "./chat-member-mark";
import { ChatTime } from "./chat-time";
import { APP_ROSTER_REQUEST_CHANGE_TOOL, CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID, chatApprovalKeyboardAction, chatApprovalShowsGenericSkip, chatCodexApprovalRequest, chatCodexApprovalShowsCancel, chatParticipantChangeRequest, chatParticipantRequestApprovalRequest, chatPermissionChangeRequest, chatRoleChangeRequest, chatRoleParticipantChangeRequest, chatSelfCompactionRequest, chatToolPermissionRequest, participantProviderLabel } from "./chat-conversation-data";
import { chatCodexApprovalShowsCompactResult } from "./chat-codex-approval-presentation";
import { ChatAppToolNewChatResult } from "./chat-app-tool-new-chat";
import { approvalOptions, approvalQuestion, approvalReason, ChatAppToolReviewFooter, ChatAppToolReviewResult, ChatAppToolReviewStatus, participantReviewChipLabel, reviewPrimaryLabel, roleReviewChipLabel, temporaryRolesForReview } from "./chat-app-tool-approval-review";
import { ChatCodexApprovalResult, ChatToolPermissionResult } from "./chat-codex-approval-result";
import { ChatAppToolPermissionOperation, ChatAppToolParticipantRequestOperation, ChatAppToolPermissionPromptOperation } from "./chat-app-tool-permission-operations";
import { ChatAppToolRosterOperation, ChatAppToolRosterPermissionEnvelope, RosterApprovalTitle, rosterApprovalQuestion } from "./chat-app-tool-roster";
import { ChatAppToolRoleChangeOperation } from "./chat-app-tool-role-operation";
import { ChatAppToolParticipantChangeOperation } from "./chat-app-tool-participant-operation";
import { ChatCodexApprovalOperation } from "./chat-codex-approval-operation";
import { ChatScriptApprovalCard } from "./chat-script-approval-card";
import { chatClaudePlanApprovalRequest, chatConnectorSignInRequest, chatEnvironmentSaveRequest, chatParticipantRemovalRequest, chatScriptChangeRequest } from "./chat-app-tool-data";
import { ChatEnvironmentApprovalCard } from "./chat-environment-approval-card";
import { ChatClaudePlanApprovalCard } from "./chat-claude-plan-approval-card";
import { ChatUserQuestionCard } from "./chat-user-question-card";
import { chatUserQuestionSet } from "../../../shared/userQuestions";
import { ChatConnectorSignInCard } from "./chat-connector-sign-in-card";
import { ChatCompactionApprovalCard } from "./chat-compaction-approval-card";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { acpApprovalCli } from "../../../shared/codexApproval";
import { ChatApprovalOptions, type ChatApprovalOption } from "./chat-approval-options";
import { ChatApprovalScopeNotes } from "./chat-approval-scope-notes";
import { ChatAppToolMemberRemovalOperation, ChatAppToolMemberRemovalResult, memberRemovalOptions, memberRemovalQuestion } from "./chat-app-tool-member-removal";
import { addsNewMembersOnly, ChatAppToolMemberAddition, ChatAppToolMemberAdditionReason } from "./chat-app-tool-member-addition";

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
  onRespond: RespondToChatAppToolApproval;
}): JSX.Element {
  useLocale();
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
  // A chat with a main session asks to add a member with the composer's chips only (the User, 2026-12-22).
  const sessionsView = useChatSessionsPresentation();
  const memberAddition = sessionsView && !effectiveCombinedRequest && addsNewMembersOnly(effectiveParticipantChange) ? effectiveParticipantChange : undefined;
  const readOnly = props.approval.status !== "pending";
  const options: ChatApprovalOption[] = codexRequest
    ? codexRequest.options.map((option) => ({
        key: option.id,
        label: tMessage(option.label),
        detail: option.detail ? tMessage(option.detail) : undefined,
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
      ? t("{requester} wants to retry an action denied by Codex Auto Review", { requester: chatParticipantReference(props.approval.requesterHandle) })
      : t("{requester} needs approval before {cli} can continue", { requester: chatParticipantReference(props.approval.requesterHandle), cli: acpApprovalCli(codexRequest.method) ?? "Codex" })
    : effectiveCombinedRequest
      ? t("{requester} wants to create a role and add a member", { requester: chatParticipantReference(props.approval.requesterHandle) })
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
          <strong>{queuedDecision.approve ? t("Approval saved") : t("Refusal saved")}</strong>
          <p>{t("Waiting for {machine} to confirm the decision.", { machine: queuedDecision.machineName })}</p>
        </div>
      </section>
    );
  }

  // Used: one line, like a folded urgent alert (the User, 2026-11-18).
  if (participantChange?.newChat && readOnly) return <ChatAppToolNewChatResult approval={props.approval} />;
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
          {requester && <span className="message-provider">{memberAddition ? t(memberAddition.newChat ? "Asks to start a chat" : "Asks to add a member") : reviewChange ? t("Proposes changes for your approval") : participantProviderLabel(requester.kind, requester.hostLabel)}</span>}
          <ChatTime className="message-when" at={props.approval.createdAt} />
        </div>
        <div className={`chat-app-tool-approval-panel ${rosterApproval ? "is-roster-request" : ""} ${reviewChange ? "is-review-change" : ""}`}>
          {rosterApproval && <div className="chat-app-tool-approval-eyebrow">{t("Member request")}</div>}
          {reviewChange && !memberAddition && (
            <div className="chat-app-tool-review-header">
              <div className="chat-app-tool-review-chip">
                <SparkleIcon size={13} aria-hidden />
                {effectiveCombinedRequest ? t("Role + member") : effectiveRoleRequest ? roleReviewChipLabel(effectiveRoleRequest) : participantReviewChipLabel(effectiveParticipantChange)}
              </div>
            </div>
          )}
          {!reviewChange && <h3>{rosterApproval ? <RosterApprovalTitle requesterHandle={props.approval.requesterHandle} added={added} /> : displayPrompt}</h3>}
          {lastRefusal && <div className="chat-app-tool-approval-reason">{t("Your earlier answer was not applied:")} {appText(tMessage(lastRefusal.reason))}</div>}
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
              <div className="chat-app-tool-review-dependency">{t("This member will use the new role.")}</div>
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
          ) : memberAddition ? (
            <ChatAppToolMemberAddition request={memberAddition} hosts={props.cliProviderHosts ?? []} disabled={props.submitting} onChange={setParticipantDraft} />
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
          {memberAddition ? <ChatAppToolMemberAdditionReason request={memberAddition} mainSession={requester} /> : approvalReason(props.approval, effectiveCombinedRequest) && !effectiveRoleRequest && !codexRequest && (
            <div className="chat-app-tool-approval-reason">
              <MarkdownText content={approvalReason(props.approval, effectiveCombinedRequest) ?? ""} />
            </div>
          )}
          {rosterApproval && <ChatAppToolRosterPermissionEnvelope operations={added} />}
          <ChatApprovalScopeNotes
            permissionRequest={permissionRequest}
            toolPermissionRequest={toolPermissionRequest}
            participantRequest={participantRequest}
            codexRequest={codexRequest}
            inferredParticipantRequest={inferredParticipantRequest}
            requesterLabel={requesterLabel}
            appText={appText}
          />
          {readOnly ? null : reviewChange ? (
            <ChatAppToolReviewFooter
              primaryLabel={reviewPrimaryLabel(effectiveRoleRequest, effectiveParticipantChange, effectiveCombinedRequest)}
              submitting={props.submitting}
              onCancel={() => void props.onRespond(props.approval.id, false)}
              onApprove={approveReviewChange}
              extra={props.footerAction}
            />
          ) : (
            <ChatApprovalOptions
              options={options}
              selectedIndex={selectedIndex}
              defaultIndex={defaultIndex}
              submitting={props.submitting}
              appText={appText}
              skipLabel={showCodexCancel || chatApprovalShowsGenericSkip(codexRequest) ? t(showCodexCancel ? "Cancel" : "Skip") : undefined}
              onSkip={() => void props.onRespond(
                props.approval.id,
                false,
                undefined,
                undefined,
                showCodexCancel ? CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID : undefined
              )}
              footerAction={props.footerAction}
              onSelect={setSelectedIndex}
              onKeyDown={handleOptionsKeyDown}
              onSubmit={submit}
            />
          )}
        </div>
      </div>
    </section>
  );
}
