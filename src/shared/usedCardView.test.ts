import assert from "node:assert/strict";
import test from "node:test";
import { CLAUDE_PLAN_KEPT_CHARS, usedChoiceView } from "./usedCards";
import { PHONE_USED_PLAN_CHARS, usedApprovalCard, usedApprovalInTimeline, usedApprovalLine, usedApprovalView } from "./usedCardView";
import type { ChatAppToolApproval, ChatMessage } from "./types";

const at = (minute: number): string => `2026-12-13T10:${String(minute).padStart(2, "0")}:00.000Z`;
const approval = (extra: Partial<ChatAppToolApproval>): ChatAppToolApproval => ({
  id: "card-1", conversationId: "chat-1", requesterParticipantId: "drew", requesterHandle: "drew", requesterRoleConfigId: "role",
  toolName: "app_tool_permission", capability: "permissions.request" as ChatAppToolApproval["capability"], status: "approved",
  request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: "ls -la" } }, summary: "Bash: ls -la",
  createdAt: at(2), updatedAt: at(3), ...extra
});
const questionRequest = {
  kind: "toolPermission", toolName: "AskUserQuestion",
  userQuestion: {
    questions: [
      { id: "q1", header: "Color", question: "Which color?", options: [{ label: "Red", description: "Warm" }, { label: "Blue" }], multiSelect: false, allowsOther: true },
      { id: "q2", question: "Token?", options: [], multiSelect: false, allowsOther: true, secret: true },
      { id: "q3", question: "Skipped?", options: [{ label: "Yes" }], multiSelect: false, allowsOther: false }
    ]
  }
};

test("a question card opens to every question, what was picked, the words typed and who answered", () => {
  const view = usedApprovalView(approval({
    request: questionRequest as ChatAppToolApproval["request"],
    questionAnswers: { q1: { selected: ["Blue"], note: "darker" }, q2: { selected: [], hidden: true } },
    answeredBy: { participantId: "main", handle: "main" }
  }));
  assert.equal(view.by, "main");
  assert.equal(view.at, at(3));
  const [color, token, skipped] = view.questions ?? [];
  assert.deepEqual(color.options.map((option) => [option.label, option.description, Boolean(option.picked)]), [["Red", "Warm", false], ["Blue", undefined, true]]);
  assert.equal(color.header, "Color");
  assert.equal(color.note, "darker");
  // A secret answer's words are never kept: it says so instead.
  assert.equal(token.ownHidden, true);
  assert.equal(token.own, undefined);
  assert.equal(skipped.options.some((option) => option.picked), false);
});

test("a cancelled question card shows its questions with nothing picked, cancelled by her", () => {
  const view = usedApprovalView(approval({ status: "cancelled", request: questionRequest as ChatAppToolApproval["request"], questionAnswers: { q1: { selected: ["Red"] } } }));
  assert.equal(view.by, "you");
  assert.equal(view.questions?.[0].options.some((option) => option.picked), false, "answers of a card not answered are not shown");
  assert.equal(usedApprovalLine(approval({ status: "cancelled", request: questionRequest as ChatAppToolApproval["request"] })).ended, "Cancelled");
  // Closed by its turn: nobody answered.
  assert.equal(usedApprovalView(approval({ status: "cancelled", error: "The turn ended.", request: questionRequest as ChatAppToolApproval["request"] })).by, undefined);
});

test("a Claude Code permission opens to its tool, command and the answer given", () => {
  const once = usedApprovalView(approval({ approvalScope: "once" }));
  assert.deepEqual(once.details?.slice(0, 2), ["Tool: Bash", "ls -la"]);
  assert.deepEqual(once.options?.filter((option) => option.picked).map((option) => option.id), ["once"]);
  const search = { kind: "toolPermission", toolName: "WebSearch", toolInput: { query: "x" } } as ChatAppToolApproval["request"];
  assert.deepEqual(usedApprovalView(approval({ request: search, approvalScope: "chat" })).options?.filter((option) => option.picked).map((option) => option.id), ["chat"]);
  assert.deepEqual(usedApprovalView(approval({ status: "denied" })).options?.filter((option) => option.picked).map((option) => option.id), ["deny"]);
});

test("a plan approval opens to the plan as kept, the row picked and her words", () => {
  const plan = { kind: "toolPermission", toolName: "ExitPlanMode", planApproval: { plan: "# Plan\n\n1. Do it.", planFilePath: "/tmp/plan.md", planCut: true } };
  const view = usedApprovalView(approval({ status: "denied", request: plan as ChatAppToolApproval["request"], planDecision: { optionId: "no", feedback: "Smaller steps" } }));
  assert.equal(view.plan?.text, "# Plan\n\n1. Do it.");
  assert.equal(view.plan?.cut, true);
  assert.equal(view.plan?.path, "/tmp/plan.md");
  assert.deepEqual(view.options?.filter((option) => option.picked).map((option) => option.id), ["no"]);
  assert.deepEqual(view.words, [{ label: "What to change", text: "Smaller steps" }]);
  assert.equal(view.ended, "Answered", "under the card, not the pick's label again");
  // An older card, answered before plans were kept: no text, never "No plan found".
  const old = usedApprovalView(approval({ request: { kind: "toolPermission", toolName: "ExitPlanMode", planApproval: {} } as ChatAppToolApproval["request"] }));
  assert.equal(old.plan?.text, undefined);
});

test("a Codex approval marks the CLI's choice given; an older card marks none", () => {
  const request = {
    kind: "codexApproval", method: "item/commandExecution/requestApproval", requestId: 7, action: "command", command: "npm test",
    options: [
      { id: "approved", label: "Yes", outcome: "approve" },
      { id: "approved_for_session", label: "Yes, and don't ask again for this command", outcome: "approve" },
      { id: "abort", label: "No, and tell Codex what to do differently", outcome: "cancel" }
    ]
  };
  const picked = usedApprovalView(approval({
    toolName: "codex_auto_review_approval", request: request as ChatAppToolApproval["request"], summary: "Run npm test",
    codexDecision: { id: "approved_for_session", label: "Yes, and don't ask again for this command" }
  }));
  assert.deepEqual(picked.options?.filter((option) => option.picked).map((option) => option.label), ["Yes, and don't ask again for this command"]);
  assert.equal(picked.summary, "Run npm test");
  const older = usedApprovalView(approval({ toolName: "codex_auto_review_approval", request: request as ChatAppToolApproval["request"], summary: "Run npm test" }));
  assert.equal(older.options?.some((option) => option.picked), false);
});

test("a used choice opens to its question, options, the recommended mark, the pick, her words", () => {
  const view = usedChoiceView({
    question: "Which way?", status: "selected", recommendedOptionId: "a", selectedOptionId: "b", note: " soon ", selectedAt: at(4),
    options: [{ id: "a", label: "A", description: "First" }, { id: "b", label: "B" }]
  });
  assert.equal(view.summary, "Which way?");
  assert.deepEqual(view.options?.map((option) => [option.id, Boolean(option.recommended), Boolean(option.picked)]), [["a", true, false], ["b", false, true]]);
  assert.deepEqual(view.words, [{ label: "Note", text: "soon" }]);
  assert.equal(view.by, "you");
  const own = usedChoiceView({ question: "Q", status: "selected", selectedOptionId: "__custom__", customAnswer: "Mine", options: [{ id: "a", label: "A" }] });
  assert.deepEqual(own.words, [{ label: "Your answer", text: "Mine" }]);
  const expired = usedChoiceView({ question: "Q", status: "cancelled", expiredAt: at(9), options: [{ id: "a", label: "A" }] });
  assert.equal(expired.by, undefined);
  assert.equal(expired.at, at(9));
});

test("which used cards leave a line: as each CLI's own history keeps a record", () => {
  // A Claude Code permission she answered: none (its tool step says it).
  assert.equal(usedApprovalInTimeline(approval({})), false);
  // Answered by the main session: the User sees what it decided.
  assert.equal(usedApprovalInTimeline(approval({ answeredBy: { participantId: "main", handle: "main" } })), true);
  // Claude Code's plan approval: "Approved Claude's plan" / "Rejected Claude's plan:".
  assert.equal(usedApprovalInTimeline(approval({ request: { kind: "toolPermission", toolName: "ExitPlanMode", planApproval: {} } as ChatAppToolApproval["request"] })), true);
  assert.equal(usedApprovalInTimeline(approval({ request: questionRequest as ChatAppToolApproval["request"] })), true);
  assert.equal(usedApprovalInTimeline(approval({ toolName: "codex_auto_review_approval" })), true);
  assert.equal(usedApprovalInTimeline(approval({ toolName: "app_scripts_request_change" })), true);
  assert.equal(usedApprovalInTimeline(approval({ status: "pending", toolName: "app_scripts_request_change" })), false);
  // A card that blocks a task leaves one; what a paper asks, answered or closed without an answer, has none (issue #49).
  const blocking = (paper?: object, status: ChatAppToolApproval["status"] = "approved"): ChatAppToolApproval => approval({
    status,
    toolName: "app_chat_ask_user",
    request: { ...questionRequest, kind: "userQuestion", blocksTask: { taskId: "t", participantId: "p", handle: "main", title: "Plan", ...(paper ? { paper } : {}) } } as unknown as ChatAppToolApproval["request"]
  });
  assert.equal(usedApprovalInTimeline(blocking()), true);
  const asked = { artifactId: "a", versionEventId: "v", version: 1, name: "Rules", decisionId: "late", question: "What if someone is late?" };
  assert.deepEqual([blocking(asked), blocking({ ...asked, wording: "Nobody waits." }), blocking(asked, "cancelled")].map(usedApprovalInTimeline), [false, false, false]);
});

test("the phone's used card stands under the reply that asked it, its plan cut short", () => {
  const reply = (id: string, participantId: string, minute: number, runId: string): ChatMessage =>
    ({ id, role: "participant", participantId, content: "", createdAt: at(minute), metadata: { runId } }) as ChatMessage;
  const messages = [reply("r1", "drew", 1, "run-1"), reply("r2", "taylor", 2, "run-2"), reply("r3", "drew", 4, "run-3")];
  const long = "x".repeat(CLAUDE_PLAN_KEPT_CHARS);
  const plan = approval({
    request: { kind: "toolPermission", toolName: "ExitPlanMode", planApproval: { plan: long } } as ChatAppToolApproval["request"],
    planDecision: { optionId: "yes-accept-edits-keep-context" }, resumeContext: { runId: "run-1", triggerMessageId: "u1" }
  });
  const card = usedApprovalCard(plan, messages);
  assert.equal(card?.sourceMessageId, "r1", "by its run");
  assert.equal(card?.status, "answered");
  assert.equal(card?.used?.plan?.text?.length, PHONE_USED_PLAN_CHARS);
  assert.equal(card?.used?.plan?.cut, true);
  // No run: the asking member's last reply before it was asked.
  assert.equal(usedApprovalCard({ ...plan, resumeContext: undefined, createdAt: at(3) }, messages)?.sourceMessageId, "r1");
  // Its reply is on another page: not on this one.
  assert.equal(usedApprovalCard({ ...plan, resumeContext: undefined, createdAt: at(0) }, messages), undefined);
  // A card that leaves no line has no phone line either.
  assert.equal(usedApprovalCard(approval({ resumeContext: { runId: "run-1", triggerMessageId: "u1" } }), messages), undefined);
});

test("a connector's used card ends on the phone in the desktop's words, with why it is not connected", () => {
  const messages = [{ id: "r1", role: "participant", participantId: "drew", content: "", createdAt: at(1), metadata: { runId: "run-1" } } as ChatMessage];
  const card = (extra: Partial<ChatAppToolApproval>) => usedApprovalCard(approval({
    toolName: "app_connector_sign_in", resumeContext: { runId: "run-1", triggerMessageId: "u1" }, consumedAt: at(3),
    request: { kind: "connectorSignIn", connector: "example", action: "add", serverUrl: "https://mcp.example.com/mcp" } as ChatAppToolApproval["request"], ...extra
  }), messages);
  assert.deepEqual([card({})?.title, card({})?.outcome], ["example", "Added"]);
  const failed = card({ error: "Codex could not connect example: no answer. Nothing was added." });
  assert.equal(failed?.outcome, "Not connected");
  assert.deepEqual([failed?.used?.by, card({})?.used?.by], [undefined, "you"], "\"Added by you\", never \"Not connected by you\"");
  assert.deepEqual(failed?.used?.details, ["https://mcp.example.com/mcp", "Codex could not connect example: no answer. Nothing was added."]);
  assert.equal(card({ status: "denied" })?.outcome, "Not now");
});
