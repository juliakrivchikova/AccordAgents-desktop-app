import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { type ReactTestInstance } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type TaskLive, type TaskRecord, type TaskSummary } from "../../../shared/tasks";
import type { AppSettings, ChatAppToolApproval, ChatParticipant, Conversation } from "../../../shared/types";
import type { ChatPanelMessageContext } from "../chat/chat-panel-message-props";
import { ChatTaskPanel } from "./chat-task-panel";
import { ApprovalLinkContext } from "./task-card-links";

export const noop = (): void => undefined;
export const textOf = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(textOf).join("");
export const byTestId = (id: string) => (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === id;

(globalThis as { window?: Window }).window ??= globalThis as unknown as Window;
export const bridge = window as unknown as { consensus: unknown };

export const NOW = Date.parse("2026-12-02T12:00:00.000Z");
export const board = defaultTaskBoard("/repo");

export function summary(id: string, patch: Partial<TaskSummary>): TaskSummary {
  return {
    id, project: "/repo", title: id, column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 1,
    createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", createdBy: "@main", updatedBy: "@main",
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "@main",
    labels: { column: "In progress", columnKind: "working" }, ...patch
  };
}

export const nora = { participantId: "p-nora", handle: "nora" };
export const drew = { participantId: "p-drew", handle: "drew" };
export const tasks: TaskSummary[] = [
  summary("Idle one", { assignee: drew, updatedAt: "2026-12-02T11:00:00.000Z", column: "waiting-to-deploy", labels: { column: "Waiting for delivery", columnKind: "other" } }),
  summary("Running one", { assignee: drew, progress: { done: 2, total: 6, current: "Drawing" }, labels: { column: "In progress", columnKind: "working", type: "Feature" } }),
  summary("Waiting one", { assignee: nora, column: "blocked", labels: { column: "Blocked", columnKind: "blocked", type: "Bug", priority: "Critical", priorityRed: true } }),
  summary("Closed one", { column: "done", labels: { column: "Done", columnKind: "done", type: "Bug" } })
];
export const lives = new Map<string, TaskLive>([
  ["Running one", { state: "running", step: "Drawing mockups", since: "2026-12-02T11:00:00.000Z" }],
  ["Waiting one", { state: "waiting", since: new Date(NOW - 2 * 3_600_000).toISOString() }],
  ["Idle one", { state: "idle", since: "2026-12-02T10:00:00.000Z" }]
]);

export const participants = [{ id: "p-nora", handle: "nora", roleConfigId: "software-engineer", kind: "claude-code" }] as unknown as ChatParticipant[];

export function question(patch: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval {
  return {
    id: "question-1", conversationId: "chat-1", requesterParticipantId: "p-nora", requesterHandle: "nora", requesterRoleConfigId: "software-engineer",
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Cap or stream?",
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: { questions: [
      { id: "q1", header: "Search", question: "Cap or stream?", options: [{ label: "Cap" }, { label: "Stream" }], multiSelect: false, allowsOther: false }
    ] } },
    createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z", ...patch
  } as ChatAppToolApproval;
}

/** The panel of the task "Waiting one" over a chat with these cards, the
 *  chat's handlers recording what they are given. */
export async function renderWaitingPanel(metadata: Record<string, unknown>, messages: unknown[] = [], patch: Partial<TaskRecord> = {}) {
  const record: TaskRecord = { ...tasks[2], notes: "Found: a 6 MB response.", history: [{ at: "2026-12-02T09:00:00.000Z", by: "@main", text: "Created" }], plan: [{ text: "Choose", status: "in_progress" }], fields: { points: 5 }, ...patch };
  bridge.consensus = {
    tasksRequest: async () => ({ ok: true, value: record }),
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop
  };
  const answers: Array<{ id: string; approve: boolean; questionAnswers?: unknown }> = [];
  const choices: Array<{ messageId: string; choiceId: string; response: unknown }> = [];
  const focused: string[] = [];
  const context = {
    participants, settings: { chatParticipantConfigs: [], chatRoleConfigs: [], cliProviderHosts: [] } as unknown as AppSettings,
    submittingChoiceIds: new Set<string>(), submittingApprovalIds: new Set<string>(),
    onCompactParticipant: async () => undefined,
    onRespondToAppToolApproval: async (id: string, approve: boolean, ...rest: unknown[]) => { answers.push({ id, approve, ...(rest[4] ? { questionAnswers: rest[4] } : {}) }); },
    onRespondToChoice: (messageId: string, choiceId: string, response: unknown) => { choices.push({ messageId, choiceId, response }); },
    onApproveMentions: noop, onRejectMentions: noop,
    contextUsageByParticipant: new Map(), sessionsByParticipant: new Map(), continuedMentionRequestIds: new Set<string>(),
    inferredParticipantRequestsByTrigger: new Map(), liveProgressById: new Map()
  } as unknown as ChatPanelMessageContext;
  const conversation = { id: "chat-1", kind: "chat", repoPath: "/repo", messages, metadata: { participants, ...metadata } } as unknown as Conversation;
  const fieldsBoard = { ...board, fields: [
    { id: "points", name: "Story points", kind: "number" as const, onCards: false },
    { id: "customer", name: "Customer", kind: "text" as const, onCards: false }
  ] };
  // Mounted with react-dom: the kit selects (Radix) keep their lists in a
  // portal, which react-test-renderer cannot hold.
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => {
    root.render(<TooltipProvider><ApprovalLinkContext.Provider value={(id) => focused.push(id)}>
      <ChatTaskPanel taskId="Waiting one" board={fieldsBoard} live={lives.get("Waiting one")} conversation={conversation} participants={participants}
        messageContext={context} onBack={noop} onClose={noop} onOpenMember={noop} />
    </ApprovalLinkContext.Provider></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const button = (label: string): HTMLButtonElement => [...host.querySelectorAll<HTMLButtonElement>("[data-testid=task-waiting] button")].find((item) => item.textContent === label)!;
  const close = async (): Promise<void> => {
    await domAct(async () => { root.unmount(); });
    host.remove();
  };
  return { host, answers, choices, focused, button, close };
}
