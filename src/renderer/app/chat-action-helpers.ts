import type {
  ChatFileInput,
  ChatImageInput,
  ChatParticipant,
  ChatProviderKind,
  Conversation
} from "../../shared/types";
import { CHAT_DELIVERY_POLICY_OPTIONS, resolveChatDeliveryTargets, type ChatDispatchReplyContext } from "../../shared/chatDeliveryPolicy";
import { chatParticipants } from "../components/chat/chat-conversation-data";
import { chatParticipantMentionHandle } from "../components/conversation/conversation-display";
import {
  type MainSessionProviderChoice,
  type MainSessionProviderOption,
  mainSessionProviderKey
} from "../../shared/mainSessionProviders";
import { newChatTitle } from "../../shared/newChat";
import { cliProviderMetadata } from "../../shared/cliReadiness";

/** A member's settings to save: the keys present are saved, the others
 *  stay as they are. */
export type ChatParticipantRuntimePatch = Partial<Pick<ChatParticipant,
  "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch">>;

const RUNTIME_PATCH_KEYS = ["model", "reasoningEffort", "agentMode", "permissions", "remoteExecution", "cloudRun", "homeMachineId", "skipToolchainPreflight", "autoWatch"] as const;

/** The patch's own keys, values as given (undefined included). */
export function runtimePatchFields(patch: ChatParticipantRuntimePatch): ChatParticipantRuntimePatch {
  const fields: Record<string, unknown> = {};
  for (const key of RUNTIME_PATCH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) fields[key] = patch[key];
  }
  return fields as ChatParticipantRuntimePatch;
}

/**
 * Why a sessions-view New chat refuses a send whose main session would not
 * run where the screen said: the provider chosen on the chip is no longer
 * ready, or the one shown (Settings → General's) gave way to another while
 * the readiness was checked again. Undefined when it runs where shown.
 */
export function newChatProviderChangedRefusal(
  chosen: MainSessionProviderChoice | undefined,
  shown: MainSessionProviderOption | undefined,
  resolved: MainSessionProviderOption,
  options: readonly MainSessionProviderOption[]
): string | undefined {
  if (chosen && !options.some((option) => mainSessionProviderKey(option) === mainSessionProviderKey(chosen))) {
    const name = (shown && mainSessionProviderKey(shown) === mainSessionProviderKey(chosen) ? shown.label : "") || chatProviderName(chosen.kind);
    return `${name} is not ready any more. The chat would start on ${resolved.label || chatProviderName(resolved.kind)}: check the model chip and send again.`;
  }
  if (shown && mainSessionProviderKey(shown) !== mainSessionProviderKey(resolved)) {
    return `${shown.label || chatProviderName(shown.kind)} is not ready any more. The chat would start on ${resolved.label || chatProviderName(resolved.kind)}: check the model chip and send again.`;
  }
  return undefined;
}

function chatProviderName(kind: ChatProviderKind): string {
  return cliProviderMetadata(kind).label;
}

export function initialChatTitle(initialMessage: string, imageAttachments: ChatImageInput[], fileAttachments: ChatFileInput[] = []): string {
  if (imageAttachments.length > 0) return newChatTitle(initialMessage, imageAttachments[0]?.filename, true);
  if (fileAttachments.length > 0) return newChatTitle(initialMessage, fileAttachments[0]?.filename, false);
  return newChatTitle(initialMessage);
}

/** Who a message goes to, as the app routes it (chatDeliveryPolicy.ts): its
 *  just-sent copy says so, so a busy member's queue takes it at once (timelineBottom.ts). */
export function deliveryTargetIds(conversation: Conversation, content: string, context: ChatDispatchReplyContext): string[] {
  const participants = chatParticipants(conversation);
  return resolveChatDeliveryTargets({ conversation, participants, content, context, options: CHAT_DELIVERY_POLICY_OPTIONS }).targets.map((target) => target.id);
}

export function hasMultipleMentionedParticipants(content: string, conversation: Conversation): boolean {
  const participants = chatParticipants(conversation);
  const mentioned = participants.filter((participant) =>
    new RegExp(`@${participant.handle}(?![A-Za-z0-9_-])`).test(content) ||
    new RegExp(`@${chatParticipantMentionHandle(participant, participants)}(?![A-Za-z0-9_-])`).test(content)
  );
  return mentioned.length > 1;
}
