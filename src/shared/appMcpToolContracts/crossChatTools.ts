import { CHAT_REFERENCE_SYNTAX } from "../chatReferences";
import { CROSS_CHAT_TEXT_MAX_CHARS } from "../crossChat";
import { APP_CHAT_CREATE_TOOL, APP_CHAT_MESSAGE_MEMBER_TOOL } from "./toolNames";
import type { AppMcpToolContract } from "./types";

const CHANGES = { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false };
const TEXT_MAX = CROSS_CHAT_TEXT_MAX_CHARS.toLocaleString("en-US");
const REQUEST_ID = { "type": "string", "description": "Optional; send the same value again when a call got no answer: nothing is written twice." };

/** Messages to members of other chats, and new chats (shared/crossChat.ts). */
export const CROSS_CHAT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_CHAT_MESSAGE_MEMBER_TOOL,
    policyOrder: 64,
    effect: "app-managed",
    desktop: {
      "title": "Message a Member of Another Chat",
      "description": "Write to a member of another chat of this project. The message appears in that chat, marked as from you and this chat, and wakes the member wherever it runs (one at work takes it into its running turn when its CLI can). The answer says at once whether it was delivered, and if not, why (the chat is archived, the member is not in it, or the device it runs on is off: then it gets the message when that is back). What the member replies in its own chat does not come back to you: it answers with this same tool when an answer is needed, and that wakes you here. Answer a message that reached you from another chat with this tool too, when it needs an answer (never only to acknowledge). For the members of this chat use app_chat_request_participants.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "chatId": { "type": "string", "description": "The other chat's id: from the message you answer, from app_chat_create, or found with app_chat_search." },
          "member": { "type": "string", "description": "The member's handle in that chat; left out, its main session." },
          "text": { "type": "string", "description": `The message, at most ${TEXT_MAX} characters. The member sees nothing of this chat: say all it needs.` },
          "requestId": REQUEST_ID
        },
        "required": ["chatId", "text"]
      },
      "annotations": CHANGES
    }
  },
  {
    // The main session's own, as adding members is (docs/cross-chat-messages.md).
    name: APP_CHAT_CREATE_TOOL,
    policyOrder: 65,
    effect: "app-managed",
    capability: "participants.delegate",
    desktop: {
      "title": "Start a New Chat",
      "description": `Start a new chat in this project: its main session gets your message and works on it at once. For a topic of its own that User or you will go on with there (a part of your own work goes to a member with app_chat_delegate_task instead). The answer carries chatId: write there later with app_chat_message_member. The new chat's main session runs where you run, with your provider, model and mode unless you name others, and never with broader permissions than yours. Another place (place: "computer" or one of User's machines by name) only for a weighty reason: it always waits for User's approval on a card, as every new chat does while your Manage members setting is ask. The call then returns status pending_user_approval at once: once she approves, the chat is started and you are told its chatId; declined, nothing is started and you are not woken. ${CHAT_REFERENCE_SYNTAX}`,
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "title": { "type": "string", "description": "The chat's title: 2 to 6 words in User's language, naming the topic." },
          "message": { "type": "string", "description": `The first message for the new chat's main session, at most ${TEXT_MAX} characters. It sees nothing of this chat: give it the goal, the context and what is expected.` },
          "kind": { "type": "string", "enum": ["claude-code", "codex-cli", "gemini-cli", "grok-cli"], "description": "Optional CLI provider; yours when left out." },
          "model": { "type": "string", "description": "Optional model id; yours for your own provider, else the provider's default." },
          "reasoningEffort": { "type": "string", "enum": ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] },
          "place": { "type": "string", "description": "Optional, only for a weighty reason: \"computer\" (User's computer) or one of User's machines by its name in Settings → Machines. Left out: where you run." },
          "reason": { "type": "string", "description": "Optional one line on why the chat is needed, shown on User's card." },
          "requestId": REQUEST_ID
        },
        "required": ["title", "message"]
      },
      "annotations": CHANGES
    }
  }
];
