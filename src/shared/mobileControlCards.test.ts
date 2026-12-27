import assert from "node:assert/strict";
import test from "node:test";
import { approvalHasCard, controlCardFromApproval, controlCardFromChoiceMessage, controlCardFromHubCard } from "./mobileControlCards";
import { wantedHubCards } from "./hubCards";
import type { HubCard } from "./hubOps";
import { MEMBER_CLI_CODEX_APPROVAL_TOOL } from "./memberApprovalChoices";
import type { ChatAppToolApproval, ChatMessage } from "./types";

function choiceMessage(recommendedOptionId?: string): ChatMessage {
  return {
    id: "message-1",
    role: "participant",
    participantLabel: "@taylor",
    content: "Which one?",
    createdAt: "2026-09-22T19:00:00.000Z",
    metadata: {
      pendingChoice: {
        id: "choice-1",
        title: "Artifacts in search",
        question: "Should search also match text inside artifacts?",
        options: [
          { id: "both", label: "Searchable and readable", description: "Search finds text inside artifacts." },
          { id: "read", label: "Readable only", description: "Agents open artifacts they already found." }
        ],
        ...(recommendedOptionId ? { recommendedOptionId } : {}),
        status: "pending"
      }
    }
  } as unknown as ChatMessage;
}

// The phone showed a member's choice without its recommendation (the User,
// 2026-09-22): the card it is sent never carried one.
test("a choice card carries the member's recommendation and each option's description", () => {
  const card = controlCardFromChoiceMessage("conversation-1", choiceMessage("both"));
  assert.equal(card?.recommendedOptionId, "both");
  assert.deepEqual(card?.options.map((option) => option.description), [
    "Search finds text inside artifacts.",
    "Agents open artifacts they already found."
  ]);
});

test("a recommendation that names no option of the choice is left off", () => {
  assert.equal(controlCardFromChoiceMessage("conversation-1", choiceMessage("gone"))?.recommendedOptionId, undefined);
  assert.equal(controlCardFromChoiceMessage("conversation-1", choiceMessage())?.recommendedOptionId, undefined);
});

// A refused answer left the phone that sent it showing it on its way for an
// hour (the User, 2026-10-01): the card now names them while the choice waits.
test("refused answers travel with their card while the choice still waits, and not after", () => {
  const message = choiceMessage();
  const choice = message.metadata!.pendingChoice!;
  choice.refusals = [
    { operationId: "choice:choice-1:read", reason: "Selected option was not found.", at: "2026-10-01T07:47:30.450Z" },
    { operationId: "choice:choice-1:__custom__:abc", reason: "Unarchive the chat before starting a member.", at: "2026-10-01T07:48:00.000Z" }
  ];
  assert.deepEqual(controlCardFromChoiceMessage("conversation-1", message)?.refusedAnswers, [
    { operationId: "choice:choice-1:read", reason: "Selected option was not found." },
    { operationId: "choice:choice-1:__custom__:abc", reason: "Unarchive the chat before starting a member." }
  ]);
  choice.status = "selected";
  choice.selectedOptionId = "both";
  assert.equal(controlCardFromChoiceMessage("conversation-1", message)?.refusedAnswers, undefined);
});

// The phone cannot show a script's code yet, so a script that installs code is
// approved on the desktop: the phone may only decline it.
test("a scheduled script that installs code reaches the phone as decline-only", () => {
  const approval = (op: string) => ({
    id: `approval-${op}`,
    conversationId: "chat-1",
    requesterParticipantId: "p-taylor",
    requesterHandle: "taylor",
    requesterRoleConfigId: "software-engineer",
    toolName: "app_scripts_request_change",
    capability: "scripts.request",
    status: "pending",
    summary: "Add the scheduled task \"QA ping\"",
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-18T00:00:00.000Z",
    request: {
      kind: "script-change", op, scriptId: "script-0000-test", name: "QA ping", description: "d",
      hostId: "desktop", hostLabel: "This Mac", hostPhrase: "this Mac", runtime: "node", entry: "w.mjs",
      schedule: { kind: "interval", everySeconds: 60 }, scheduleText: "Every minute", timeoutSeconds: 300,
      secretNames: [], permissions: { chatIds: ["chat-1"], participantIds: [], maxWakeupsPerHour: 6 },
      chatLabels: {}, participantLabels: {}, fileCount: 1, totalBytes: 10
    }
  }) as unknown as ChatAppToolApproval;
  const create = controlCardFromApproval("chat-1", approval("create"));
  assert.deepEqual(create.options.map((option) => option.id), ["deny"]);
  assert.match(create.title, /^Approve on the desktop/);
  const disable = controlCardFromApproval("chat-1", approval("disable"));
  assert.deepEqual(disable.options.map((option) => option.id), ["allow", "deny"], "switching off installs nothing, so the phone may approve it");
});

function removalApproval(patch: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval {
  return {
    id: "removal-1",
    conversationId: "conversation-1",
    requesterParticipantId: "drew-id",
    requesterHandle: "drew",
    requesterRoleConfigId: "generic-participant",
    toolName: "app_participants_request_change",
    capability: "participants.manage",
    status: "pending",
    request: { kind: "participant_removal", operations: [
      { type: "remove_participant_from_chat", participantId: "gera-id", handle: "gera" },
      { type: "remove_participant_from_chat", participantId: "taylor-id", handle: "taylor" }
    ] },
    summary: "Remove @gera and @taylor from this chat",
    createdAt: "2026-10-26T09:00:00.000Z",
    updatedAt: "2026-10-26T09:00:00.000Z",
    ...patch
  };
}

test("a member removal reaches the phone in the desktop card's words, and stays visible while approved and waiting", () => {
  const pending = controlCardFromApproval("conversation-1", removalApproval());
  assert.equal(pending.title, "@drew wants to remove @gera and @taylor from this chat");
  assert.deepEqual(pending.options, [{ id: "allow", label: "Yes, remove @gera and @taylor" }, { id: "deny", label: "No, keep @gera and @taylor in this chat" }]);
  assert.equal(pending.status, "pending");
  assert.match(pending.summary, /Their session in this chat ends/);

  const queued = removalApproval({ status: "approved", memberRemovalQueuedAt: "2026-10-26T09:01:00.000Z" });
  assert.equal(approvalHasCard(queued), true);
  const waiting = controlCardFromApproval("conversation-1", queued);
  assert.equal(waiting.status, "answered");
  assert.equal(waiting.waiting, true);
  assert.equal(waiting.title, "Removal approved");
  assert.equal(waiting.outcome, "Waiting for running turns to finish and for your computer to apply it, then @gera and @taylor leave this chat.");
  assert.deepEqual(waiting.options, []);
  assert.equal(waiting.draftOverride, undefined, "nothing to answer");

  // Allowed by the member's Manage members setting: the same waiting card.
  const allowed = removalApproval({ status: "auto-applied", memberRemovalQueuedAt: "2026-10-26T09:01:00.000Z" });
  assert.equal(approvalHasCard(allowed), true);
  assert.deepEqual(controlCardFromApproval("conversation-1", allowed), waiting);
  assert.equal(approvalHasCard(removalApproval({ status: "auto-applied", appliedParticipantIds: ["gera-id"] })), false);

  const applied = removalApproval({ status: "approved", appliedParticipantIds: ["gera-id", "taylor-id"] });
  assert.equal(approvalHasCard(applied), false, "an applied removal has no card");
  assert.equal(approvalHasCard(removalApproval({ status: "denied" })), false);
});

test("a machine member's approved addition waits visibly until the desktop adds the member", () => {
  const addition = { ...removalApproval(), id: "addition-1", status: "auto-applied" as const, summary: "Add @helper", memberAdditionQueuedAt: "2026-10-26T09:01:00.000Z",
    request: { operations: [{ type: "add_new_participant_to_chat" as const, participant: { handle: "helper", roleConfigId: "generic-participant", kind: "claude-code" as const } }] } };
  assert.equal(approvalHasCard(addition), true);
  const card = controlCardFromApproval("conversation-1", addition);
  assert.equal(card.waiting, true);
  assert.deepEqual(card.options, []);
  assert.equal(card.title, "Addition approved");
  assert.equal(card.summary, "Add @helper");
  assert.equal(card.outcome, "Waiting for your computer to apply it.");
});

function hubCard(patch: Partial<HubCard>): HubCard {
  return { cardId: "card-1", conversationId: "conversation-1", cardKind: "permission", raisedBy: "device-mac", raisedAt: "2026-10-28T09:00:00.000Z",
    card: {}, state: "pending", ...patch };
}

test("a card on the User's server is the phone's card: answerable while it waits, showing its answer once answered, gone once settled", () => {
  const approval = { id: "approval-1", conversationId: "conversation-1", requesterParticipantId: "drew-id", requesterHandle: "drew", requesterRoleConfigId: "software-engineer",
    toolName: "Bash", capability: "shell", status: "pending", request: { command: "ls" }, summary: "Use Bash",
    createdAt: "2026-10-28T08:59:00.000Z", updatedAt: "2026-10-28T08:59:00.000Z" } as unknown as ChatAppToolApproval;
  const pending = controlCardFromHubCard(hubCard({ cardId: "approval-1", card: { approval } }));
  assert.equal(pending?.id, "approval-1", "the server's card id: the answer names it");
  assert.equal(pending?.status, "pending");
  assert.deepEqual(pending?.options.map((option) => option.id), ["allow", "deny"]);
  const answered = controlCardFromHubCard(hubCard({ cardId: "approval-1", card: { approval }, state: "answered", answer: { approve: false } }));
  assert.deepEqual([answered?.status, answered?.waiting, answered?.outcome, answered?.options], ["answered", true, "Denied. Waiting for it to be applied.", []]);
  // Answered by the chat's main session, not her (app_chat_answer_approval).
  const byMain = controlCardFromHubCard(hubCard({ cardId: "approval-1", card: { approval }, state: "answered",
    answer: { approve: true, answeredBy: { participantId: "main-id", handle: "main" } } }));
  assert.equal(byMain?.outcome, "Allowed by the main session. Waiting for it to be applied.");
  assert.equal(controlCardFromHubCard(hubCard({ card: { approval }, state: "settled" })), undefined, "a settled card is not shown");

  const removal = removalApproval();
  const roster = controlCardFromHubCard(hubCard({ cardId: removal.id, cardKind: "roster", card: { approval: removal }, state: "answered", answer: { approve: true },
    answeredAt: "2026-10-28T09:01:00.000Z" }));
  assert.deepEqual([roster?.title, roster?.waiting, roster?.outcome], ["Removal approved", true,
    "Waiting for running turns to finish and for your computer to apply it, then @gera and @taylor leave this chat."], "an approved removal waits as the desktop's does");
  // A member on a machine asked it: that machine makes it (Д2), and is named.
  const onMachine = controlCardFromHubCard(hubCard({ cardId: removal.id, cardKind: "roster", participantId: "drew-id", card: { approval: removal },
    state: "answered", answer: { approve: true } }), undefined, (participantId) => participantId === "drew-id" ? "Box" : undefined);
  assert.equal(onMachine?.outcome, "Waiting for running turns to finish and for Box to apply it, then @gera and @taylor leave this chat.");
  // Allowed by its member's Manage members setting: waiting, never a
  // question, even read before its device's own answer lands.
  for (const state of ["pending", "answered"] as const) {
    const allowed = controlCardFromHubCard(hubCard({ cardId: removal.id, cardKind: "roster", card: { approval: { ...removal, status: "auto-applied" } }, state,
      ...(state === "answered" ? { answer: { approve: true, auto: true } } : {}) }));
    assert.deepEqual([allowed?.status, allowed?.title, allowed?.waiting, allowed?.options], ["answered", "Removal approved", true, []], state);
  }
  const addition = { ...removal, id: "addition-1", status: "auto-applied" as const, summary: "Add @helper", toolName: "app_participants_request_change",
    request: { operations: [{ type: "add_new_participant_to_chat" as const, participant: { handle: "helper", roleConfigId: "generic-participant", kind: "claude-code" as const } }] } };
  const allowedAddition = controlCardFromHubCard(hubCard({ cardId: addition.id, cardKind: "roster", card: { approval: addition } }));
  assert.deepEqual([allowedAddition?.status, allowedAddition?.title, allowedAddition?.waiting, allowedAddition?.options], ["answered", "Addition approved", true, []]);
  const declined = controlCardFromHubCard(hubCard({ cardId: removal.id, cardKind: "roster", card: { approval: removal }, state: "answered", answer: { approve: false } }));
  assert.equal(declined?.outcome, "No, keep @gera and @taylor in this chat. Waiting for it to be applied.", "a worded answer is said in its words");

  const message = choiceMessage("read");
  const choice = message.metadata!.pendingChoice!;
  const asked = controlCardFromHubCard(hubCard({ cardId: choice.id, cardKind: "choice", participantId: "taylor-id", messageId: message.id,
    card: { choice, sourceMessageId: message.id } }), (participantId) => participantId === "taylor-id" ? "@taylor" : undefined);
  assert.deepEqual([asked?.id, asked?.kind, asked?.status, asked?.sourceMessageId, asked?.requesterLabel, asked?.recommendedOptionId],
    ["choice-1", "choice", "pending", "message-1", "@taylor", "read"]);
  const picked = controlCardFromHubCard(hubCard({ cardId: choice.id, cardKind: "choice", card: { choice, sourceMessageId: message.id }, state: "answered",
    answer: { selectedOptionId: "both" } }));
  assert.deepEqual([picked?.status, picked?.outcome], ["answered", "Searchable and readable"]);
  const own = controlCardFromHubCard(hubCard({ cardId: choice.id, cardKind: "choice", card: { choice, sourceMessageId: message.id }, state: "answered",
    answer: { selectedOptionId: "__custom__", customAnswer: "Neither" } }));
  assert.equal(own?.outcome, "Neither");
  const cancelled = controlCardFromHubCard(hubCard({ cardId: choice.id, cardKind: "choice", card: { choice, sourceMessageId: message.id }, state: "answered", answer: { cancel: true } }));
  assert.equal(cancelled?.outcome, "Cancelled");
  assert.equal(controlCardFromHubCard(hubCard({ cardKind: "mention", card: {} })), undefined, "a card the phone cannot show is not shown");
});

test("a used choice tells the phone what ended it and when, in the desktop line's words (the User, 2026-11-16)", () => {
  const message = choiceMessage("read");
  const choice = message.metadata!.pendingChoice!;
  const at = "2026-11-16T17:14:00.000Z";
  const withChoice = (next: Partial<typeof choice>) => ({ ...message, metadata: { pendingChoice: { ...choice, ...next } } }) as ChatMessage;
  const picked = controlCardFromChoiceMessage("conversation-1", withChoice({ status: "selected", selectedOptionId: "both", selectedAt: at }));
  assert.deepEqual([picked?.status, picked?.outcome, picked?.decidedAt], ["answered", "Searchable and readable", at]);
  const own = controlCardFromChoiceMessage("conversation-1", withChoice({ status: "selected", selectedOptionId: "__custom__", customAnswer: " Neither\n of them ", selectedAt: at }));
  assert.equal(own?.outcome, "Neither of them", "her own words, on one line");
  const cancelled = controlCardFromChoiceMessage("conversation-1", withChoice({ status: "cancelled", cancelledAt: at }));
  assert.deepEqual([cancelled?.outcome, cancelled?.decidedAt], ["Cancelled", at]);
  const expired = controlCardFromChoiceMessage("conversation-1", withChoice({ status: "cancelled", cancelledAt: at, expiredAt: at }));
  assert.equal(expired?.outcome, "Expired");
  const asking = controlCardFromChoiceMessage("conversation-1", withChoice({ status: "pending" }));
  assert.deepEqual([asking?.outcome, asking?.decidedAt], [undefined, undefined]);
  const onServer = controlCardFromHubCard(hubCard({ cardId: choice.id, cardKind: "choice", card: { choice, sourceMessageId: message.id }, state: "answered",
    answer: { selectedOptionId: "both" }, answeredAt: at }));
  assert.equal(onServer?.decidedAt, at, "answered on the server: when it was answered");
});

test("a permission card asked again after its device refused an answer tells the phone that sent it why", () => {
  const approval = { id: "approval-2", conversationId: "conversation-1", requesterParticipantId: "drew-id", requesterHandle: "drew", requesterRoleConfigId: "software-engineer",
    toolName: "Bash", capability: "shell", status: "pending", request: { command: "ls" }, summary: "Use Bash",
    createdAt: "2026-10-28T08:59:00.000Z", updatedAt: "2026-10-28T08:59:00.000Z" } as unknown as ChatAppToolApproval;
  const asked = controlCardFromHubCard(hubCard({ cardId: "approval-2", card: { approval,
    refusals: [{ operationId: "op-phone-1", reason: "A scheduled task with new code is approved on the desktop, where its code is shown.", at: "2026-10-28T09:00:00.000Z" }, { operationId: "", reason: "nameless" }] } }));
  assert.equal(asked?.status, "pending");
  assert.deepEqual(asked?.refusedAnswers, [{ operationId: "op-phone-1", reason: "A scheduled task with new code is approved on the desktop, where its code is shown." }]);
  const plain = controlCardFromHubCard(hubCard({ cardId: "approval-2", card: { approval } }));
  assert.equal(plain?.refusedAnswers, undefined);
});

test("a decided roster change keeps its card on the server until it is made, even when its member has left", () => {
  const removal = removalApproval({ status: "auto-applied", memberRemovalQueuedAt: "2026-10-26T09:01:00.000Z" });
  const chatWith = (participants: string[], approvals: ChatAppToolApproval[]) => ({
    id: "conversation-1", kind: "chat", title: "", createdAt: "", updatedAt: "", findings: [], messages: [],
    metadata: { participants: participants.map((id) => ({ id })), pendingAppToolApprovals: approvals }
  }) as unknown as Parameters<typeof wantedHubCards>[0];
  const owns = { approval: () => true, message: () => true };
  assert.deepEqual(wantedHubCards(chatWith(["gera-id"], [removal]), owns).map((card) => card.cardId), [removal.id], "its member left: still waiting");
  assert.equal(wantedHubCards(chatWith(["gera-id"], [removal]), owns)[0].selfAnswer?.approve, true);
  // A question from a member that left asks nobody.
  assert.deepEqual(wantedHubCards(chatWith(["gera-id"], [removalApproval()]), owns), []);
});

// The compaction card the User approved on 2026-11-22, on the phone as on the
// desktop: its question, its sentence, the meter from the member's context
// indicator, what the summary keeps, the box, Not now and Compact.
test("a compaction card on the phone says what the desktop card says and answers with its box", () => {
  const approval = { id: "approval-compact", conversationId: "conversation-1", requesterParticipantId: "drew-id", requesterHandle: "drew",
    requesterRoleConfigId: "software-engineer", toolName: "app_chat_request_compaction", capability: "compaction.request", status: "pending",
    request: { type: "self_compaction", instructions: "beta.3 status, your rules, open defects", contextPercentage: 82 }, summary: "Compact @drew context",
    createdAt: "2026-11-22T08:59:00.000Z", updatedAt: "2026-11-22T08:59:00.000Z" } as unknown as ChatAppToolApproval;
  const pending = controlCardFromHubCard(hubCard({ cardId: "approval-compact", card: { approval } }));
  assert.equal(pending?.title, "Compact the conversation?");
  assert.equal(pending?.summary, "After this reply the older part of the conversation is replaced by a short summary, and work continues from it.");
  assert.doesNotMatch(`${pending?.title} ${pending?.summary}`, /\bit to\b|provider session|@drew/);
  assert.deepEqual(pending?.meter, { percentage: 82, label: "82% of context used", name: "Context used" });
  assert.deepEqual(pending?.keeps, { label: "Summary keeps:", text: "beta.3 status, your rules, open defects" });
  assert.equal(pending?.chatScopeLabel, "Don't ask again in this chat");
  assert.deepEqual(pending?.options.map((option) => [option.id, option.label]), [["deny", "Not now"], ["allow", "Compact"]]);
  assert.equal(pending?.primaryOptionId, "allow");
  assert.equal(pending?.requesterLabel, "@drew", "named by the phone as its chat's view names members");
  assert.equal(pending?.draftOverride, undefined);

  const unknown = controlCardFromApproval("conversation-1", { ...approval, request: { type: "self_compaction" } } as ChatAppToolApproval);
  assert.equal(unknown.meter, undefined, "no figure, no meter");
  assert.equal(unknown.keeps, undefined);

  const always = controlCardFromHubCard(hubCard({ cardId: "approval-compact", card: { approval }, state: "answered", answer: { approve: true, scope: "chat" } }));
  assert.equal(always?.outcome, "Compact, don't ask again in this chat. Waiting for it to be applied.");
  assert.deepEqual([always?.meter, always?.chatScopeLabel, always?.options], [undefined, undefined, []]);
  const once = controlCardFromHubCard(hubCard({ cardId: "approval-compact", card: { approval }, state: "answered", answer: { approve: true, scope: "once" } }));
  assert.equal(once?.outcome, "Compact. Waiting for it to be applied.");
  const notNow = controlCardFromHubCard(hubCard({ cardId: "approval-compact", card: { approval }, state: "answered", answer: { approve: false } }));
  assert.equal(notNow?.outcome, "Not now. Waiting for it to be applied.");
  const never = controlCardFromHubCard(hubCard({ cardId: "approval-compact", card: { approval }, state: "answered", answer: { approve: false, scope: "chat" } }));
  assert.equal(never?.outcome, "Not now, don't ask again in this chat. Waiting for it to be applied.");
});

test("Claude Code's plan approval is the CLI's own card on the phone: its words, the plan, its rows, and the row she picked once answered", () => {
  const approval = { id: "plan-1", conversationId: "conversation-1", requesterParticipantId: "drew-id", requesterHandle: "drew", requesterRoleConfigId: "main-session",
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Ready to code?",
    request: { kind: "toolPermission", agentMode: "plan", toolName: "ExitPlanMode", planApproval: { plan: "# Plan\n\n1. Write hello.txt" } },
    createdAt: "2026-11-22T09:00:00.000Z", updatedAt: "2026-11-22T09:00:00.000Z" } as unknown as ChatAppToolApproval;
  const pending = controlCardFromHubCard(hubCard({ cardId: "plan-1", card: { approval } }));
  assert.equal(pending?.title, "Ready to code?");
  assert.equal(pending?.kind, "permission");
  assert.deepEqual(pending?.options, [
    { id: "yes-accept-edits-keep-context", label: "Yes, auto-accept edits" },
    { id: "yes-default-keep-context", label: "Yes, manually approve edits" },
    { id: "no", label: "No, keep planning" }
  ]);
  assert.deepEqual(pending?.plan, {
    intro: "Here is Claude's plan:",
    text: "# Plan\n\n1. Write hello.txt",
    isPlan: true,
    question: "Claude has written up a plan and is ready to execute. Would you like to proceed?",
    feedbackOptionId: "no",
    feedbackPlaceholder: "Tell Claude what to change"
  });
  const auto = controlCardFromApproval("conversation-1", { ...approval, request: { ...(approval.request as object), planApproval: { plan: "", autoModeAvailable: true } } } as ChatAppToolApproval);
  assert.equal(auto.options[0].label, "Yes, and use auto mode");
  assert.deepEqual([auto.plan?.text, auto.plan?.isPlan], ["No plan found. Please write your plan to the plan file first.", false]);

  const answered = controlCardFromHubCard(hubCard({ cardId: "plan-1", card: { approval }, state: "answered",
    answer: { approve: true, planDecision: { optionId: "yes-accept-edits-keep-context" } } }));
  assert.equal(answered?.outcome, "Yes, auto-accept edits. Waiting for it to be applied.");
  assert.equal(answered?.plan, undefined, "folded: no plan, no rows");
  assert.deepEqual(answered?.options, []);
  const kept = controlCardFromHubCard(hubCard({ cardId: "plan-1", card: { approval }, state: "answered",
    answer: { approve: false, planDecision: { optionId: "no", feedback: "Smaller steps." } } }));
  assert.equal(kept?.outcome, "No, keep planning. Waiting for it to be applied.");
});

test("a CLI's command reaches the phone apart from the words about it, and goes with the rest of the request once answered", () => {
  const request = { kind: "codexApproval", method: "item/commandExecution/requestApproval", requestId: 7, action: "command", command: "git push", cwd: "/work", options: [{ id: "accept", label: "Yes, proceed", outcome: "approve" }] };
  const approval = { id: "cli-1", conversationId: "conversation-1", requesterParticipantId: "cody-id", requesterHandle: "cody", requesterRoleConfigId: "main-session",
    toolName: MEMBER_CLI_CODEX_APPROVAL_TOOL, capability: "permissions.request", status: "pending", summary: "Codex wants to run: git push", request,
    createdAt: "2026-12-25T08:59:00.000Z", updatedAt: "2026-12-25T08:59:00.000Z" } as unknown as ChatAppToolApproval;
  const asked = controlCardFromHubCard(hubCard({ cardId: "cli-1", card: { approval } }));
  const answered = controlCardFromHubCard(hubCard({ cardId: "cli-1", card: { approval }, state: "answered", answer: { approve: true } }));
  assert.deepEqual([asked?.command, answered?.command], ["git push", undefined]);
});
