import type { ParticipantConfig } from "../../../../shared/types";
import { sessionsCompactionLineText } from "../../../../shared/mainSession";
import { codexPlanOp } from "../../../../shared/taskPlan";
import { codexContextFromEvent } from "../../cliContextUsage";
import { codexFileChangeActivity } from "../../cliToolActivity";
import {
  codexAppServerThreadId, codexAppServerToolSummary, codexAppServerTurnId, codexNativeGoalStatus, codexNativeGoalStatusLabel,
  resolveCodexAppServerTurn, settleCodexNativeGoal
} from "./appServerEvents";
import {
  appendCodexAppServerAgentText, appendCodexAppServerAgentTextDelta, codexAppServerCompletedActivityDetail,
  codexAppServerCompletedActivityOutput, codexAppServerFileChanges, codexAppServerFileChangesDetail,
  codexAppServerSubagentDetail, flushCodexAppServerAgentText, normalizeCodexAppServerCompleteText, textWithAgentMessageBoundary
} from "./appServerText";
import { codexContextUsage } from "./execOutput";
import { codexFileEdits } from "./codexFileEdits";
import { sitesOpenedByMcpCall } from "../../openedSiteCalls";
import type { CodexAppServerPendingTurn } from "./types";
import { handleCodexAppServerNotice } from "./appServerNotices";
import { emitLiveOutput, emitStatusRow, endCliStatusRow, endCliThought, showCliStatusRow } from "../runs/outputText";
import { asRecord, findStringField, stringField } from "../runs/records";
import type { CliDependencies } from "../dependencies";

/** What a live codex app-server says while it works. */
export class CodexAppServerNotifications {
  constructor(private readonly deps: Pick<CliDependencies, "debugLogs">) {}

  handleCodexAppServerNotification(
    record: Record<string, unknown>,
    participant: ParticipantConfig,
    pending: CodexAppServerPendingTurn | undefined,
    cleanupPending: () => CodexAppServerPendingTurn | undefined,
    rejectPending: (error: Error) => void,
    rejectPendingGuardianApprovals: (error: Error) => void = () => undefined,
    onCompacted: () => void = () => undefined
  ): void {
    if (!pending) {
      return;
    }
    const method = stringField(record, "method");
    const params = asRecord(record.params);
    if (!method || !params) {
      return;
    }
    this.logCodexAppServerNotificationSummary(method, params, pending);
    const eventTurnId = codexAppServerTurnId(record, params);
    const eventThreadId = codexAppServerThreadId(record, params);
    if (eventThreadId && eventThreadId !== pending.threadId) {
      if (method === "error") {
        void this.deps.debugLogs?.write("cli.codex-app-server.child-thread-error-dropped", {
          threadId: eventThreadId,
          expectedThreadId: pending.threadId,
          turnId: eventTurnId,
          message: stringField(asRecord(params.error) ?? {}, "message")
        });
      }
      return;
    }
    // Current app-server notifications always identify their thread. Keep the
    // turn-id fallback for older/experimental events that do not. A goal can
    // replace the root turn id while continuing in the same thread, whereas a
    // native subagent runs in a different thread.
    if (!eventThreadId && !pending.nativeGoal && pending.turnId && eventTurnId && eventTurnId !== pending.turnId) {
      return;
    }
    if (method === "turn/started" || method === "turn/completed" || method.startsWith("item/")) {
      pending.acceptedByProvider = true;
    }
    // The stream came back after Codex reconnected or held the answer: that wait is over.
    if (method.startsWith("item/")) for (const key of ["retryRow", "waitRow"] as const) endCliStatusRow(pending, pending.onOutput, "completed", key);
    if (handleCodexAppServerNotice(method, params, pending)) return;
    if (method === "turn/started") {
      pending.turnId = eventTurnId ?? pending.turnId;
      if (pending.nativeGoal) {
        pending.nativeGoal.turnCompleted = false;
      }
      return;
    }
    // Codex's own plan for the turn (its update_plan): the whole list each time.
    if (method === "turn/plan/updated") {
      const planOp = codexPlanOp(params);
      if (planOp) pending.onOutput?.({ kind: "tool", text: "", planOp });
      return;
    }
    if (method === "thread/goal/updated" && pending.nativeGoal) {
      const goal = asRecord(params.goal);
      const status = codexNativeGoalStatus(stringField(goal ?? {}, "status"));
      if (status) {
        pending.nativeGoal.status = status;
        if (status !== "active") {
          emitStatusRow(pending.onOutput, `Native goal ${codexNativeGoalStatusLabel(status)}`, status === "complete" ? "completed" : "failed", undefined, `Codex native goal status: ${status}`);
        }
      }
      if (pending.nativeGoal.turnCompleted && status && status !== "active") {
        settleCodexNativeGoal(participant, cleanupPending, status);
      }
      return;
    }
    if (method === "thread/goal/cleared" && pending.nativeGoal) {
      pending.nativeGoal.status = "cleared";
      if (pending.nativeGoal.turnCompleted) {
        settleCodexNativeGoal(participant, cleanupPending, "cleared");
      }
      return;
    }
    if (method === "item/autoApprovalReview/started") {
      emitLiveOutput(pending.onOutput, "tool", "Auto-reviewing approval request\n", undefined, {
        activityKind: "approval",
        activityStatus: "started"
      });
      return;
    }
    if (method === "item/autoApprovalReview/completed") {
      const review = asRecord(params.review);
      const status = stringField(review ?? {}, "status");
      const label = status === "approved"
        ? "Auto Review approved the request"
        : status === "denied"
          ? "Auto Review denied the request"
          : status === "timedOut"
            ? "Auto Review timed out"
            : status === "aborted"
              ? "Auto Review stopped"
              : "Auto Review completed";
      emitLiveOutput(pending.onOutput, "tool", `${label}\n`, undefined, {
        activityKind: "approval",
        activityStatus: status === "approved" ? "completed" : "failed",
        ...(stringField(review ?? {}, "rationale") ? { activityDetail: stringField(review ?? {}, "rationale") } : {})
      });
      return;
    }
    if (method === "item/started") {
      const item = asRecord(params.item);
      const itemType = stringField(item ?? {}, "type");
      if (itemType === "agentMessage" && pending.streamedText.trim()) {
        pending.nextAgentMessageStartsBlock = true;
      }
      // Its TUI's status line while it compacts, then "Context compacted".
      if (itemType === "contextCompaction") return showCliStatusRow(pending, pending.onOutput, "Compacting context", undefined, "compactionRow");
      const summary = codexAppServerToolSummary(item, false, pending.cwd);
      const activityItemId = stringField(item ?? {}, "id");
      if (summary) {
        if (
          activityItemId &&
          (itemType === "commandExecution" || itemType === "mcpToolCall" || itemType === "fileChange")
        ) {
          pending.activityItems.set(activityItemId, { ...summary, ...(item ? { item } : {}) });
        }
        emitLiveOutput(pending.onOutput, "tool", `${summary.label}\n`, undefined, {
          activityKind: summary.kind,
          activityStatus: "started",
          ...(activityItemId ? { activityItemId } : {}),
          ...(summary.detail ? { activityDetail: summary.detail } : {})
        });
      }
      return;
    }
    if (method === "item/agentMessage/delta") {
      const delta = stringField(params, "delta");
      if (delta) {
        const id = stringField(params, "itemId");
        if (id) {
          if (pending.streamingAgentItem?.id !== id) pending.streamingAgentItem = { id, receivedLength: 0, beforeSegment: 0 };
          pending.streamingAgentItem.receivedLength += delta.length;
        }
        appendCodexAppServerAgentTextDelta(pending, delta);
      }
      return;
    }
    if (
      method === "item/commandExecution/outputDelta" ||
      method === "item/fileChange/outputDelta" ||
      method === "item/mcpToolCall/progress"
    ) {
      // The dedicated Codex CLI keeps raw tool output out of the assistant
      // transcript. Item activity carries the user-visible tool state instead.
      return;
    }
    if (method === "item/fileChange/patchUpdated") {
      const detail = codexAppServerFileChangesDetail(params.changes);
      if (detail) {
        const activityItemId = stringField(params, "itemId");
        // A patch updated while it runs is proposed, not applied yet.
        const summary = codexFileChangeActivity(codexAppServerFileChanges(params.changes), pending.cwd, detail, false);
        if (activityItemId) {
          const prior = pending.activityItems.get(activityItemId)?.item;
          pending.activityItems.set(activityItemId, { ...summary, item: { ...(prior ?? { id: activityItemId, type: "fileChange" }), changes: params.changes } });
        }
        emitLiveOutput(pending.onOutput, "tool", `${summary.label}\n`, undefined, {
          activityKind: "file-edit",
          activityStatus: "started",
          ...(activityItemId ? { activityItemId } : {}),
          activityDetail: detail
        });
      }
      return;
    }
    if (method === "item/completed") {
      const item = asRecord(params.item);
      const itemType = stringField(item ?? {}, "type");
      const itemId = stringField(item ?? {}, "id");
      if (itemType === "agentMessage") {
        flushCodexAppServerAgentText(pending);
        const streamed = pending.streamingAgentItem;
        const offset = streamed && streamed.id === itemId ? streamed.beforeSegment : 0;
        pending.streamingAgentItem = undefined;
        const text = stringField(item ?? {}, "text")?.slice(offset);
        if (text) {
          const normalizedText = normalizeCodexAppServerCompleteText(text);
          pending.finalMessage = normalizedText;
          pending.completedAgentMessages.push(normalizedText);
          if (!pending.streamedText.trimEnd().endsWith(normalizedText.trimEnd())) {
            pending.streamedText = textWithAgentMessageBoundary(
              pending.streamedText,
              normalizedText,
              { fencedBlockEndsBlock: true }
            );
            pending.streamedText += normalizedText;
            appendCodexAppServerAgentText(pending, normalizedText, true);
          }
        }
      } else if (itemType === "reasoning") {
        endCliThought(pending, pending.onOutput, false);
      } else if (itemType === "contextCompaction") {
        onCompacted();
        if (pending.compactionRow) endCliStatusRow(pending, pending.onOutput, "completed", "compactionRow", sessionsCompactionLineText("codex-cli"));
        else emitStatusRow(pending.onOutput, sessionsCompactionLineText("codex-cli"), "completed");
      } else if (itemType === "subAgentActivity") {
        const detail = codexAppServerSubagentDetail(item);
        emitLiveOutput(pending.onOutput, "tool", "Using subagent\n", undefined, {
          activityKind: "tool",
          activityStatus: "completed",
          activityItemId: itemId ?? "subAgentActivity",
          ...(detail ? { activityDetail: detail } : {})
        });
      } else if (
        itemType === "commandExecution" ||
        itemType === "mcpToolCall" ||
        itemType === "fileChange"
      ) {
        const priorSummary = itemId ? pending.activityItems.get(itemId) : undefined;
        // What the item said as it started, with what its completion says.
        const finishedItem = priorSummary?.item && item ? { ...priorSummary.item, ...item } : item;
        const completedSummary = codexAppServerToolSummary(finishedItem, true, pending.cwd);
        const itemStatus = stringField(finishedItem ?? {}, "status");
        // An MCP tool can answer with an error of its own in a call that completed.
        const failed = itemStatus === "failed" || itemStatus === "declined"
          || (itemType === "mcpToolCall" && (Boolean(asRecord(finishedItem?.error)) || asRecord(finishedItem?.result)?.isError === true));
        // The row takes the CLI's finished words ("Ran …", "Called …"); a
        // step that failed or was declined ends failed.
        const summary = completedSummary
          ? {
            ...completedSummary,
            kind: priorSummary?.kind ?? completedSummary.kind
          }
          : priorSummary;
        if (summary) {
          const invocation = completedSummary?.detail ?? priorSummary?.detail;
          const detail = itemType === "fileChange"
            ? invocation
            : codexAppServerCompletedActivityDetail(
              invocation,
              codexAppServerCompletedActivityOutput(finishedItem)
            );
          emitLiveOutput(pending.onOutput, "tool", `${summary.label}\n`, undefined, {
            activityKind: summary.kind,
            activityStatus: failed ? "failed" : "completed",
            ...(itemId ? { activityItemId: itemId } : {}),
            ...(detail ? { activityDetail: detail } : {})
          });
        }
        if (itemType === "mcpToolCall" && !failed) {
          for (const openedSite of sitesOpenedByMcpCall(stringField(finishedItem ?? {}, "server"), stringField(finishedItem ?? {}, "tool"), finishedItem?.arguments)) {
            pending.onOutput?.({ kind: "tool", text: "", openedSite });
          }
        }
        if (itemType === "fileChange" && !failed) {
          for (const fileEdit of codexFileEdits(finishedItem?.changes, pending.cwd)) {
            pending.onOutput?.({ kind: "tool", text: "", fileEdit });
          }
        }
        if (itemId) {
          pending.activityItems.delete(itemId);
        }
      }
      return;
    }
    if (method === "thread/tokenUsage/updated") {
      pending.contextUsage = codexContextUsage(codexContextFromEvent(record), participant) ?? pending.contextUsage;
      return;
    }
    if (method === "error") {
      const error = asRecord(params.error);
      // Codex retries this itself and the turn goes on ("Reconnecting...
      // 2/5"): its CLI shows it as the turn's status, not as a failure.
      if (params.willRetry === true) {
        this.noteCodexRetry(pending, error);
        return;
      }
      endCodexStatusRows(pending, "failed");
      const failure = new Error(stringField(error ?? {}, "message") ?? "codex app-server reported an error");
      rejectPendingGuardianApprovals(failure);
      rejectPending(failure);
      return;
    }
    if (method !== "turn/completed") {
      return;
    }
    const turn = asRecord(params.turn);
    const completedTurnId = stringField(turn ?? {}, "id") ?? eventTurnId;
    if (!pending.nativeGoal && completedTurnId && pending.turnId && completedTurnId !== pending.turnId) {
      void this.deps.debugLogs?.write("cli.codex-app-server.turn-completed-ignored", {
        threadId: pending.threadId,
        expectedTurnId: pending.turnId,
        eventTurnId: completedTurnId
      });
      return;
    }
    const status = stringField(turn ?? {}, "status");
    endCodexStatusRows(pending, status === "completed" ? "completed" : "failed");
    flushCodexAppServerAgentText(pending);
    // Where the thread stands when the reply ends (a goal's last turn).
    if (completedTurnId) pending.lastCompletedTurnId = completedTurnId;
    if (status !== "completed") {
      rejectPendingGuardianApprovals(new Error(`Codex Guardian approval expired because the provider turn ${status ?? "failed"}.`));
      const current = cleanupPending();
      if (!current) {
        return;
      }
      const error = asRecord(turn?.error);
      current.reject(new Error(stringField(error ?? {}, "message") ?? `codex app-server turn ${status ?? "failed"}`));
      return;
    }
    if (pending.nativeGoal) {
      pending.nativeGoal.turnCompleted = true;
      if (pending.nativeGoal.status && pending.nativeGoal.status !== "active") {
        settleCodexNativeGoal(participant, cleanupPending, pending.nativeGoal.status);
      }
      return;
    }
    const current = cleanupPending();
    if (!current) {
      return;
    }
    resolveCodexAppServerTurn(participant, current);
  }

  /** As the CLI's status line; a 429 says the server is busy, as it does. */
  private noteCodexRetry(pending: CodexAppServerPendingTurn, error: Record<string, unknown> | undefined): void {
    const message = stringField(error ?? {}, "message")?.trim() || "Reconnecting...";
    const attempt = message.startsWith("Reconnecting... ") ? message.slice("Reconnecting... ".length) : undefined;
    const status = asRecord(asRecord(error?.codexErrorInfo)?.responseStreamDisconnected)?.httpStatusCode;
    void this.deps.debugLogs?.write("cli.codex-app-server.retrying", { threadId: pending.threadId, turnId: pending.turnId, message });
    showCliStatusRow(pending, pending.onOutput, attempt !== undefined && status === 429 ? `Server is busy, reconnecting ${attempt}` : message,
      stringField(error ?? {}, "additionalDetails")?.trim());
  }

  private logCodexAppServerNotificationSummary(
    method: string,
    params: Record<string, unknown>,
    pending: CodexAppServerPendingTurn
  ): void {
    const item = asRecord(params.item);
    const delta = stringField(params, "delta");
    const itemType = stringField(item ?? {}, "type");
    const text = stringField(item ?? {}, "text");
    const turn = asRecord(params.turn);
    void this.deps.debugLogs?.write("cli.codex-app-server.event-summary", {
      method,
      itemType,
      itemId: stringField(item ?? {}, "id"),
      turnId: stringField(turn ?? {}, "id") ?? findStringField(params, ["turnId", "turn_id"]) ?? pending.turnId,
      deltaLength: delta?.length,
      completedTextLength: text?.length
    });
  }
}

/** The turn ended: what it still showed as going on ended with it. */
function endCodexStatusRows(pending: CodexAppServerPendingTurn, status: "completed" | "failed"): void {
  endCliStatusRow(pending, pending.onOutput, status);
  endCliStatusRow(pending, pending.onOutput, status, "waitRow");
  endCliStatusRow(pending, pending.onOutput, "failed", "compactionRow");
  endCliThought(pending, pending.onOutput, false);
}
