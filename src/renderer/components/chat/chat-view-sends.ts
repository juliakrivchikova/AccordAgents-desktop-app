import { isEmptyDraftText, setStoredDraft, storedDraft } from "../../app/composer-draft-store";
import type { ChatAppToolApprovalRequest, ChatClaudePlanDecision, ChatUserQuestionAnswers, ChatAppToolApprovalScope, ChatFileInput, ChatImageInput, ChatSkillMention, Conversation, RepoFileMention } from "../../../shared/types";
import { mainComposerTargetIds } from "./chat-sessions-composer";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import type { ChatViewModel } from "./use-chat-view-model";

export function createChatViewSends(props: ChatConversationViewProps, model: ChatViewModel) {
  const { promptSuggestions, sessions, threadTextKey, approvalSubmission, viewport } = model;

  async function sendDraft(
    repoFileMentions: RepoFileMention[] = [],
    imageAttachments: ChatImageInput[] = [],
    skillMentions: ChatSkillMention[] = [],
    content?: string,
    fileAttachments: ChatFileInput[] = []
  ): Promise<boolean> {
    promptSuggestions.dismiss();
    // The sessions view's composer writes to the main session, whatever it names.
    const sent = await props.onSend(repoFileMentions, imageAttachments, skillMentions, content, mainComposerTargetIds(sessions?.mainSessionId), fileAttachments);
    if (sent) {
      viewport.scrollToChatBottom();
    } else {
      promptSuggestions.reload();
    }
    return sent;
  }

  async function sendThreadDraft(
    rootMessage: Conversation["messages"][number],
    repoFileMentions: RepoFileMention[] = [],
    imageAttachments: ChatImageInput[] = [],
    skillMentions: ChatSkillMention[] = [],
    contentOverride?: string,
    fileAttachments: ChatFileInput[] = []
  ): Promise<boolean> {
    const key = threadTextKey(rootMessage.id);
    const typed = storedDraft(key, "") || (contentOverride ?? "");
    const content = (contentOverride ?? typed).trim();
    if (!content && imageAttachments.length === 0 && fileAttachments.length === 0 && skillMentions.length === 0) {
      return false;
    }
    // Cleared as it goes: what is typed while it is being sent stays, and a
    // failed send gives the text back.
    setStoredDraft(key, "", "", isEmptyDraftText);
    const sent = await props.onSendThread(rootMessage, content, repoFileMentions, imageAttachments, skillMentions, fileAttachments);
    if (!sent) setStoredDraft<string>(key, (current) => current || typed, "", isEmptyDraftText);
    return sent;
  }

  function handleAppToolApproval(
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers,
    signInCallbackUrl?: string
  ): Promise<void> {
    return approvalSubmission.runWithSubmittingId(
      approvalId,
      () => props.onRespondToAppToolApproval(approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers, signInCallbackUrl)
    );
  }

  return { sendDraft, sendThreadDraft, handleAppToolApproval };
}
