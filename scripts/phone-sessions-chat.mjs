/** What a chat led by a main session is made of, for the scenarios about it: her messages, replies, tasks given and answered, steps of a turn, questions asked in it. */
import { member, minutesAgo } from "./phone-suite.mjs";

export const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });

export const ledByMain = (title, participants, messages, main = MAIN) => ({ title, participants: [main, ...participants], createdAt: minutesAgo(51), metadata: { mainSessionParticipantId: main.id, chatView: "sessions" }, messages });
const NAMES_A_MESSAGE = ["sourceMessageId", "triggerMessageId", "replyMessageId"];
/** The same chat made before main sessions: that member had another role there. Its messages and runs get ids of their own, as in any two chats. */
export const madeBefore = (title, participants, messages, main = MAIN) => {
  const own = (value) => {
    if (Array.isArray(value)) return value.map(own);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, key === "runId" || NAMES_A_MESSAGE.includes(key) ? `c-${held}` : own(held)]));
  };
  return { title, participants: [{ ...main, roleConfigId: "administrator" }, ...participants], createdAt: minutesAgo(52), messages: messages.map((message) => ({ ...message, id: `c-${message.id}`, metadata: own(message.metadata ?? {}) })) };
};

export const mine = (id, minutes, content, target = MAIN) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes), metadata: { deliveryTargets: [target.id] } });
export const reply = (id, minutes, author, content, metadata, status = "done") => ({ id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status, createdAt: minutesAgo(minutes), metadata });
export const note = (id, minutes, content, metadata) => ({ id, role: "system", content, status: "done", createdAt: minutesAgo(minutes), metadata });

export const task = (target, prompt, status, minutes, { doneAt, ...extra } = {}) => ({ targetParticipantId: target.id, targetHandle: target.handle, prompt, status, createdAt: minutesAgo(minutes), updatedAt: minutesAgo(doneAt ?? minutes), ...extra });
/** A member asks others: a question a member has for the main session, what that writes to them. With `delegation`, or a title for each, the tasks it gives. */
export const asks = (id, minutes, author, items, { from, status = "running", delegation } = {}) => reply(id, minutes, author, items.map((item) => `@${item.targetHandle} ${item.prompt}`).join("\n"), {
  ...(from ? { sourceMessageId: from } : {}),
  participantRequest: { id: `batch-${id}`, requesterParticipantId: author.id, requesterHandle: author.handle, source: "mcp", resumeRequester: true, status, depth: 1, createdAt: minutesAgo(minutes), updatedAt: minutesAgo(minutes), ...(from ? { triggerMessageId: from } : {}), ...(delegation ? { delegation } : {}), items }
});
export const accordOf = (subject, handles) => ["@main /accord", "", "Subject:", subject, "", `Selected accord members: ${handles.join(", ")}.`,
  "Run the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled request-members permission for you in this chat; the user can revoke it from your member controls."].join("\n");

let made = 0;
/** One step of a turn, made once `after` characters of its text were written. A question's step stands just before its card in time: that is how the card finds its place. */
export const step = (kind, label, { detail, after, minutes = 1 } = {}) => {
  made += 1;
  return { id: `step-${made}`, sequence: made, kind, label, createdAt: minutesAgo(minutes), ...(detail ? { detail } : {}), ...(after === undefined ? {} : { afterContentLength: after }) };
};

/** A member's CLI asked her in the middle of a turn, and she has answered: `picked` of the `options`. */
export async function askedAndAnswered(hub, chat, { id, run, about, minutes, header, options, picked }) {
  const approval = {
    id, conversationId: chat, requesterParticipantId: MAIN.id, requesterHandle: MAIN.handle, requesterRoleConfigId: MAIN.roleConfigId, toolName: "app_tool_permission", capability: "permissions.request", summary: header,
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: { questions: [{ id: "q1", header, question: `Pick a ${header.toLowerCase()}`, options: options.map((label) => ({ label })), multiSelect: false, allowsOther: true }] } },
    questionAnswers: { q1: { selected: [picked] } }, resumeContext: { runId: run, triggerMessageId: about }, createdAt: minutesAgo(minutes), updatedAt: minutesAgo(minutes - 0.03)
  };
  await hub.raiseApproval(chat, { ...approval, status: "pending" }, { participantId: MAIN.id });
  await hub.settleCard(chat, id, { result: "applied", approval: { ...approval, status: "approved" } });
}
