import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import { newChatProviderChangedRefusal, runtimePatchFields, type ChatParticipantRuntimePatch } from "./chat-action-helpers";
import type { ChatActions } from "./chat-action-types";
import { createChatActionShared } from "./chat-action-shared";
import { createChatConversationActions } from "./chat-conversation-actions";
import { createChatSendActions } from "./chat-send-actions";
import { createChatMemberActions } from "./chat-member-actions";
import { createChatForkAction } from "./chat-fork-action";
import { createChatResponseActions } from "./chat-response-actions";

export { newChatProviderChangedRefusal, runtimePatchFields, type ChatParticipantRuntimePatch };
export type {
  ChatActions,
  ChatRunScopeOptions,
  ForkToNewChatOptions,
  SendChatMessageOptions,
  StartChatOptions,
  StartChatAccordOptions
} from "./chat-action-types";

export function useChatActions(state: AppState, conversationActions: ConversationActions): ChatActions {
  const shared = createChatActionShared(state);
  return {
    ...createChatSendActions(state, conversationActions, shared),
    ...createChatConversationActions(state, conversationActions, shared),
    ...createChatResponseActions(state, conversationActions, shared),
    ...createChatMemberActions(state, conversationActions, shared),
    ...createChatForkAction(state, conversationActions, shared)
  };
}
