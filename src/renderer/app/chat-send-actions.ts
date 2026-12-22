import type { SendChatMessageOptions, StartChatOptions } from "./chat-action-types";
import type { Conversation } from "../../shared/types";
import { splitPickedElements } from "../../shared/pickedElements";
import { applyConversationUpdate, messagePageAfterUpdate } from "../../shared/conversationUpdates";
import { newChatStartParticipants, startAccordInNewChat } from "./new-chat-start";
import { deliveryTargetIds, hasMultipleMentionedParticipants, initialChatTitle } from "./chat-action-helpers";
import { errorText, mergeProgressIntoConversation } from "./conversation-helpers";
import { buildOptimisticUserMessage, clearOptimisticMessage, isOptimisticSendContent, pruneCommittedOptimisticMessages, recordOptimisticMessage, withOptimisticMessages, withoutOptimisticMessage, withoutOptimisticMessages } from "./optimistic-messages";
import { clearNewChatChoices } from "./new-chat-draft";
import { serializeComposerDraft } from "../components/chat/chat-composer-draft-utils";
import { revokePendingImageUrls } from "../components/chat/use-chat-composer-images";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActionShared } from "./chat-action-shared";

export function createChatSendActions(state: AppState, conversationActions: ConversationActions, shared: ChatActionShared) {
  const { markOwnChatSeen, refreshPersistedProviderPreference } = shared;

  async function startChat(options: StartChatOptions = {}): Promise<boolean> {
    state.setError(undefined);
    state.setWarnings([]);
    const draftMessage = (options.content ?? state.question).trim();
    const initialMessage = serializeComposerDraft(draftMessage).trim();
    const imageAttachments = options.imageAttachments ?? [];
    const fileAttachments = options.fileAttachments ?? [];
    const repoFileMentions = options.repoFileMentions ?? [];
    const skillMentions = options.skillMentions ?? [];
    const accord = options.accord;
    if (!accord && !initialMessage && imageAttachments.length === 0 && fileAttachments.length === 0 && skillMentions.length === 0) {
      state.setError("Enter a message or attach a file to start a chat.");
      return false;
    }
    if (state.startingChatRef.current) {
      return false;
    }
    // The send shows from the press on: the CLI check below can take seconds,
    // and a press that changes nothing on screen reads as a send that did not
    // happen. New chat stays on screen with its send button busy until the
    // chat is being made (the run id below), so its choices survive a Stop or
    // a failed check; Stop works from here on too.
    state.startingChatRef.current = true;
    const runId = crypto.randomUUID();
    const creation = new AbortController();
    state.chatCreationRef.current = creation;
    state.setBusy(true);
    let createdConversationId: string | undefined;
    let firstOptimisticId: string | undefined;
    // A chat opened from the sidebar or search while this one was being
    // created is the User's later choice: once it is on screen, the new chat
    // does not take its place. An empty screen (still on New chat) shows the
    // new chat. A chat still opening counts as on screen: the new one does not
    // flash in before it.
    const openRequestAtStart = state.openConversationRequestRef.current;
    const showCreated = (created: Conversation): void => {
      state.setConversation((current) => {
        if (state.openConversationRequestRef.current === openRequestAtStart) return created;
        if (current && current.id !== created.id) return current;
        const opening = state.openConversationTargetRef.current;
        return opening && opening !== created.id ? current : created;
      });
    };
    try {
      const participants = await newChatStartParticipants(state, conversationActions, creation, accord ? "" : initialMessage);
      if (!participants) return false;
      // Stopped while the CLIs were being checked: no chat is made.
      creation.signal.throwIfAborted();
      state.setCurrentRunId(runId);
      const result = await window.consensus.createChatConversation({
        runId,
        title: accord ? initialChatTitle(accord.subject, []) : initialChatTitle(initialMessage, imageAttachments, fileAttachments),
        repoPath: state.repoPath.trim() || undefined,
        skipDefaultParticipants: participants.length === 0,
        participants
      });
      createdConversationId = result.conversation.id;
      markOwnChatSeen(result.conversation);
      creation.signal.throwIfAborted();
      state.chatCreationRef.current = undefined;
      if (accord) {
        // New chat and its Accord window stay until the Accord has started:
        // a refusal (a CLI no longer ready, an effort it lacks) leaves the
        // window with what she typed and chose, and the empty chat archived
        // below, as for a send.
        state.setWarnings(result.warnings);
        await startAccordInNewChat(state, result.conversation, accord, (shown) => { markOwnChatSeen(shown); showCreated(shown); });
        await refreshPersistedProviderPreference();
        clearNewChatChoices(state);
        await conversationActions.refreshConversations().catch(() => undefined);
        return true;
      }
      const optimisticFirst = isOptimisticSendContent(
        initialMessage,
        imageAttachments.length > 0 || fileAttachments.length > 0,
        skillMentions.length > 0,
        repoFileMentions.length > 0
      )
        ? buildOptimisticUserMessage({
            id: crypto.randomUUID(),
            content: initialMessage,
            skillMentions,
            repoFileMentions
          })
        : undefined;
      if (optimisticFirst) {
        firstOptimisticId = optimisticFirst.id;
        recordOptimisticMessage(state.optimisticMessagesRef?.current, result.conversation.id, optimisticFirst);
        showCreated(withOptimisticMessages(result.conversation, [optimisticFirst]));
      } else {
        showCreated(result.conversation);
      }
      state.setWarnings(result.warnings);
      const sendResult = await window.consensus.sendChatMessage({
        conversationId: result.conversation.id,
        runId,
        ...(optimisticFirst ? { messageId: optimisticFirst.id } : {}),
        content: initialMessage,
        repoFileMentions,
        skillMentions,
        imageAttachments,
        ...(fileAttachments.length > 0 ? { fileAttachments } : {})
      });
      if (optimisticFirst) {
        clearOptimisticMessage(state.optimisticMessagesRef?.current, result.conversation.id, optimisticFirst.id);
        firstOptimisticId = undefined;
      }
      markOwnChatSeen(sendResult.conversation);
      const remainingFirst = pruneCommittedOptimisticMessages(state.optimisticMessagesRef?.current, sendResult.conversation.id, sendResult.conversation.messages);
      showCreated(mergeProgressIntoConversation(
        withOptimisticMessages(sendResult.conversation, remainingFirst),
        state.progressLogRef.current.filter((item) => item.runId === runId)
      ));
      state.setWarnings([...result.warnings, ...sendResult.warnings]);
      await refreshPersistedProviderPreference();
      state.setQuestion("");
      state.setNewChatPendingImages((current) => {
        revokePendingImageUrls(current);
        return [];
      });
      state.setNewChatRepoFileMentions([]);
      state.setNewChatSkillMentions([]);
      state.setNewChatPluginMentions([]);
      // What was chosen on New chat was for that chat only.
      clearNewChatChoices(state);
      await conversationActions.refreshConversations().catch(() => undefined);
      return true;
    } catch (caught) {
      if (createdConversationId && firstOptimisticId) {
        clearOptimisticMessage(state.optimisticMessagesRef?.current, createdConversationId, firstOptimisticId);
      }
      const message = errorText(caught);
      if (createdConversationId) {
        const conversationId = createdConversationId;
        // A failed send can already have persisted. Check under the service's
        // mutation lock so a concurrent message is never archived as empty.
        const saved = await window.consensus.setChatArchived({
          conversationId, archived: true, onlyIfEmpty: true
        }).catch(() => window.consensus.getConversation(conversationId).catch(() => undefined));
        if (saved?.metadata.archived === true) {
          state.setConversation((current) => current?.id === conversationId ? undefined : current);
          state.setQuestion(draftMessage);
        } else if (saved) {
          showCreated(saved);
        }
        await conversationActions.refreshConversations().catch(() => undefined);
      }
      if (message.toLowerCase().includes("cancel")) {
        state.setWarnings((current) => [...current, creation.signal.aborted ? "Chat creation cancelled." : "Chat turn cancelled."]);
      } else {
        state.setError(message);
      }
      return false;
    } finally {
      state.chatCreationRef.current = undefined;
      state.setBusy(false);
      state.setCurrentRunId(undefined);
      state.startingChatRef.current = false;
    }
  }

  async function sendChatMessage(options: SendChatMessageOptions = {}): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    // The draft belongs to the chat it was typed in; by the time the send
    // settles the User may have opened another chat.
    const conversationId = state.conversation.id;
    let draftBeforeSend = state.chatMessageDraft || splitPickedElements(options.content ?? "").text;
    const content = (options.content ?? state.chatMessageDraft).trim();
    const imageAttachments = options.imageAttachments ?? [];
    const fileAttachments = options.fileAttachments ?? [];
    const skillMentions = options.skillMentions ?? [];
    if (!content && imageAttachments.length === 0 && fileAttachments.length === 0 && skillMentions.length === 0) {
      state.setError("Enter a chat message or attach a file.");
      return false;
    }
    const targetParticipantIds = options.targetParticipantIds?.length ? options.targetParticipantIds : undefined;
    // A thread or a member's panel keeps its own draft; the sessions view's
    // main composer writes to the main session from the main draft.
    const ownsMainDraft = !options.chatThreadRootId && (!targetParticipantIds || options.fromMainComposer === true);
    if (skillMentions.length > 0 && !targetParticipantIds && hasMultipleMentionedParticipants(content, state.conversation)) {
      state.setError("A selected skill runs on a single member. Mention exactly one member, or remove the skill. Other members can be brought in by the running skill itself.");
      return false;
    }
    const runId = crypto.randomUUID();
    state.setError(undefined);
    state.setWarnings([]);
    if (ownsMainDraft) {
      state.setChatMessageDraftForConversation(conversationId, (current) => {
        if (current) draftBeforeSend = current;
        return "";
      });
    }
    const optimisticMessage = isOptimisticSendContent(
      content,
      imageAttachments.length > 0 || fileAttachments.length > 0,
      skillMentions.length > 0,
      (options.repoFileMentions?.length ?? 0) > 0
    )
      ? buildOptimisticUserMessage({
          id: crypto.randomUUID(),
          content,
          threadId: options.threadId,
          parentMessageId: options.parentMessageId,
          chatThreadRootId: options.chatThreadRootId,
          skillMentions,
          repoFileMentions: options.repoFileMentions,
          targetParticipantIds: targetParticipantIds ?? (state.conversation?.id === conversationId
            ? deliveryTargetIds(state.conversation, content, { threadId: options.threadId, parentMessageId: options.parentMessageId, chatThreadRootId: options.chatThreadRootId })
            : undefined)
        })
      : undefined;
    if (optimisticMessage) {
      recordOptimisticMessage(state.optimisticMessagesRef?.current, conversationId, optimisticMessage);
      state.setConversation((current) =>
        current && current.id === conversationId ? withOptimisticMessages(current, [optimisticMessage]) : current
      );
    }
    try {
      const result = await window.consensus.sendChatMessage({
        conversationId,
        runId,
        ...(optimisticMessage ? { messageId: optimisticMessage.id } : {}),
        content,
        skillMentions,
        repoFileMentions: options.repoFileMentions,
        imageAttachments,
        ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
        threadId: options.threadId,
        parentMessageId: options.parentMessageId,
        chatThreadRootId: options.chatThreadRootId,
        ...(targetParticipantIds ? { targetParticipantIds } : {})
      });
      if (optimisticMessage) {
        clearOptimisticMessage(state.optimisticMessagesRef?.current, conversationId, optimisticMessage.id);
      }
      state.setConversation((current) => {
        if (!current || current.id !== result.conversation.id) {
          return current;
        }
        // The reply carries the whole history; keep the window the user had
        // loaded instead of turning it into every message of the chat.
        const pendingBefore = state.optimisticMessagesRef?.current.get(result.conversation.id);
        const applied = applyConversationUpdate(withoutOptimisticMessages(current, pendingBefore), result.conversation);
        const remaining = pruneCommittedOptimisticMessages(state.optimisticMessagesRef?.current, result.conversation.id, result.conversation.messages);
        const mergedPersisted = mergeProgressIntoConversation(applied.conversation, state.progressLogRef.current.filter((item) => item.runId === runId));
        state.setMessagePage((previous) => messagePageAfterUpdate(previous, mergedPersisted === applied.conversation ? applied : { ...applied, conversation: mergedPersisted }));
        return withOptimisticMessages(mergedPersisted, remaining);
      });
      if (result.warnings.length > 0) {
        state.setWarnings(result.warnings);
      }
      await refreshPersistedProviderPreference();
      return true;
    } catch (caught) {
      if (optimisticMessage) {
        clearOptimisticMessage(state.optimisticMessagesRef?.current, conversationId, optimisticMessage.id);
        state.setConversation((current) =>
          current && current.id === conversationId ? withoutOptimisticMessage(current, optimisticMessage.id) : current
        );
      }
      if (ownsMainDraft) {
        state.setChatMessageDraftForConversation(conversationId, (current) => current || draftBeforeSend);
      }
      const message = errorText(caught);
      if (message.toLowerCase().includes("cancel")) {
        state.setWarnings((current) => [...current, "Chat turn cancelled."]);
      } else {
        state.setError(message);
      }
      return false;
    }
  }

  return { startChat, sendChatMessage };
}
