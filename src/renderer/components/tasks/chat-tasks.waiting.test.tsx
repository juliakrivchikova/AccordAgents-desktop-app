import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import type { ChatAppToolApproval, ChatPendingChoice, ChatTaskBlock, DecisionPlace } from "../../../shared/types";
import { EMPTY_QUESTION_DRAFT } from "../chat/question-draft";
import { choiceDraft, choiceQuestion, choiceResponse } from "./task-wait-answers";
import { question, renderWaitingPanel } from "./chat-tasks.test-helpers";

test("a task waiting for the User shows its question in one amber box, answered as in the chat, and Open in chat marks the chat's own", async () => {
  const panel = await renderWaitingPanel({ pendingAppToolApprovals: [question(), question({ id: "other", requesterParticipantId: "p-drew" })] });
  const { host, answers, focused, button } = panel;
  try {
    const box = host.querySelector<HTMLElement>("[data-testid=task-waiting]")!;
    const cards = box.querySelector<HTMLElement>("[data-testid=task-cards]")!;
    assert.ok(cards.hasAttribute("data-card-copy"), "a copy: a jump marks the chat's own card");
    assert.equal(cards.querySelectorAll("[data-testid=task-card]").length, 1, "only its assignee's cards");
    // One box, the question once (mockup v5, 02): no card frame or title in
    // it, and a lone question's chip ("Search") is not said again.
    assert.equal(box.querySelectorAll(".chat-app-tool-approval-panel, .chat-app-tool-approval-card, h3").length, 0);
    assert.equal(box.querySelectorAll(".chat-question-header").length, 0);
    assert.equal((box.textContent ?? "").split("Cap or stream?").length, 2);
    // Submit is primary only once something is picked; it sends the CLI's answer.
    assert.equal(button("Submit").disabled, true);
    assert.equal(button("Submit").dataset.variant, "outline");
    await domAct(async () => { box.querySelector<HTMLInputElement>("input[type=radio]")!.click(); });
    assert.equal(button("Submit").dataset.variant, "default");
    await domAct(async () => { button("Submit").click(); });
    assert.deepEqual(answers, [{ id: "question-1", approve: true, questionAnswers: { q1: { selected: ["Cap"] } } }]);
    await domAct(async () => { button("Cancel").click(); });
    assert.deepEqual(answers[1], { id: "question-1", approve: false });
    await domAct(async () => { button("Open in chat").click(); });
    assert.deepEqual(focused, ["question-1"]);
    assert.match(box.querySelector(".task-waitbox-title")?.textContent ?? "", /^Waits for answer/);
    assert.match(box.querySelector(".task-waitbox-age")?.textContent ?? "", /^ · \d+[smhd]/, "its age apart, small letters (mockup v5, 02)");
    assert.equal(host.querySelector(".chat-task-panel-crumb")?.tagName, "SPAN", "a crumb, not the header's title");
    assert.match(host.querySelector("[data-testid=task-plan]")?.textContent ?? "", /0\/1Choose/);
    assert.equal(host.querySelector("[data-testid=task-column]")?.textContent, "Blocked");
    // The panel leaves out a field with no value; then the mockup's order.
    const fields = host.querySelector(".task-fields")?.textContent ?? "";
    assert.match(fields, /Story points/);
    assert.doesNotMatch(fields, /Customer/);
    const order = ["task-waiting", "task-assignee", "task-plan", "task-notes", "task-links", "task-subscribers", "task-history"]
      .map((id) => host.querySelector(`[data-testid=${id}]`)!);
    order.slice(1).forEach((node, index) => assert.ok(order[index]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING, `${node.dataset.testid} after ${order[index]!.dataset.testid}`));
  } finally {
    await panel.close();
  }
});

test("several waiting cards stack in the one box: a choice answered with its option, a question its turn left in one grey line", async () => {
  const choiceMessage = {
    id: "m-choice", role: "participant", participantId: "p-nora", participantLabel: "@nora", content: "", createdAt: "2026-12-02T09:30:00.000Z",
    metadata: { pendingChoice: { id: "choice-1", title: "Search", question: "Which way?", status: "pending",
      options: [{ id: "o-cap", label: "Cap" }, { id: "o-stream", label: "Stream", description: "Three days" }] },
    pendingMentions: [{ targetParticipantId: "p-drew", targetHandle: "drew", status: "pending" }], requesterContinuationRequested: true }
  };
  const twoQuestions = question({ questionDetachedAt: "2026-12-02T10:30:00.000Z", request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: { questions: [
    { id: "q1", header: "Search", question: "Cap or stream?", options: [{ label: "Cap" }], multiSelect: false, allowsOther: false },
    { id: "q2", header: "Tests", question: "Which tests?", options: [{ label: "Unit" }, { label: "E2E" }], multiSelect: true, allowsOther: true }
  ] } } as ChatAppToolApproval["request"] });
  const panel = await renderWaitingPanel({ pendingAppToolApprovals: [twoQuestions] }, [choiceMessage]);
  const { host, choices } = panel;
  try {
    const box = host.querySelector<HTMLElement>("[data-testid=task-waiting]")!;
    const cards = [...box.querySelectorAll<HTMLElement>("[data-testid=task-card]")];
    assert.equal(cards.length, 2, "both in the one box, oldest first");
    assert.equal(box.querySelectorAll(".task-waitbox, .chat-choice-card").length, 0, "no box or card inside the box");
    // The choice: its question once, no title, its option's id sent.
    assert.doesNotMatch(cards[0]!.textContent ?? "", /Search/);
    await domAct(async () => { cards[0]!.querySelectorAll<HTMLInputElement>("input[type=radio]")[1]!.click(); });
    await domAct(async () => { [...cards[0]!.querySelectorAll("button")].find((item) => item.textContent === "Submit")!.click(); });
    assert.deepEqual(choices, [{ messageId: "m-choice", choiceId: "choice-1", response: { selectedOptionId: "o-stream" } }]);
    // The same message asks to bring in @drew too, and says its requester goes on after.
    assert.match(cards[0]!.textContent ?? "", /Asks to bring in @drew\./);
    assert.ok([...cards[0]!.querySelectorAll("button")].some((item) => item.textContent === "Ask @drew, then return to @nora"));
    assert.equal([...cards[0]!.querySelectorAll("button")].filter((item) => item.textContent === "Open in chat").length, 1);
    // Several questions: each one's chip; checkboxes where it takes several;
    // its turn gone: one short line, not the chat's paragraph.
    assert.deepEqual([...cards[1]!.querySelectorAll(".chat-question-header")].map((node) => node.textContent), ["Search", "Tests"]);
    assert.equal(cards[1]!.querySelectorAll("input[type=checkbox]").length, 3);
    assert.equal(cards[1]!.querySelector("[data-testid=task-card-detached]")?.textContent, "No longer waiting: your answer goes as a message.");
  } finally {
    await panel.close();
  }
});

const place = (artifactId: string, decisionId: string, more: Partial<DecisionPlace> = {}): DecisionPlace =>
  ({ kind: "decision", artifactId, name: artifactId === "plan" ? "Meeting plan" : "Budget", version: 1, decisionId, question: "?", ...more });
/** A card that holds the task for this member. */
const blocking = (id: string, minute: number, block: Partial<ChatTaskBlock>, [participantId, handle] = ["p-nora", "nora"]): ChatAppToolApproval => question({ id, toolName: "app_chat_ask_user", createdAt: `2026-12-02T10:0${minute}:00.000Z`,
  requesterParticipantId: participantId, request: { ...question().request as object, kind: "userQuestion", blocksTask: { taskId: "Waiting one", title: "Waiting one", participantId, handle, ...block } } as never });
const asks = (paper: DecisionPlace, minute: number, member?: [string, string]): ChatAppToolApproval => blocking(`${paper.artifactId}-${paper.decisionId}`, minute, { paper }, member);
const signs = (minute: number, member?: [string, string]): ChatAppToolApproval => blocking("sign", minute, { signs: { artifactId: "spec", name: "Spec", version: 2, requestId: "r" } }, member);
const paperRows = (within: ParentNode | null | undefined): (string | null)[] => [...within!.querySelectorAll("[data-testid=task-paper-asks]")].map((row) => row.textContent);

test("a paper that holds the task is one row in the box: its questions, a request to change its locked text among them, or her signature; what she has sent leaves it, and every other card stays one", async () => {
  const pendingAppToolApprovals = [asks(place("plan", "day"), 1), question(), signs(1), asks(place("budget", "size", { conversationId: "chat-2" }), 2), asks(place("plan", "lock:1", { wording: "On Friday" }), 3)];
  const sent = (...decisionIds: string[]) => decisionIds.map((decisionId) => ({ id: decisionId, messageId: "m", to: "p-nora", text: "Yes", createdAt: "2026-12-02T10:30:00.000Z", place: place("plan", decisionId) }));
  for (const [sentComments, rows] of [
    [[], ["Meeting plan2 decisions needed", "Budget1 decision needed", "SpecSignature needed"]],
    [sent("day"), ["Meeting plan1 decision needed", "Budget1 decision needed", "SpecSignature needed"]],
    [sent("day", "lock:1"), ["Budget1 decision needed", "SpecSignature needed"]]
  ] as const) {
    const { host, close } = await renderWaitingPanel({ pendingAppToolApprovals, sentComments });
    try {
      assert.deepEqual(paperRows(host.querySelector("[data-testid=task-waiting]")), rows);
      assert.equal(host.querySelectorAll("[data-testid=task-waiting] [data-testid=task-card]").length, 1, "the question of no paper");
    } finally {
      await close();
    }
  }
});

test("a split task shows under each member what holds that very one, and in the box only what holds its lead", async () => {
  const [lead, other]: [string, string][] = [["p-main", "main"], ["p-drew", "drew"]];
  const day = place("plan", "day");
  const pendingAppToolApprovals = [asks(day, 1), question(), signs(2, other), asks(place("plan", "lock:1"), 2, other), asks(place("budget", "size"), 3, lead), question({ id: "beside", requesterParticipantId: "p-max" })];
  const waitingComments = [{ id: "picked", to: "p-nora", text: "Yes", createdAt: "2026-12-02T10:30:00.000Z", place: day }];
  const part = ([participantId, handle]: [string, string]) => ({ participantId, handle, column: "blocked", columnName: "Blocked", columnKind: "blocked" as const });
  const { host, close } = await renderWaitingPanel({ pendingAppToolApprovals, waitingComments, mainSessionParticipantId: "p-main" }, [], {
    assignee: { participantId: "p-main", handle: "main" }, members: [part(["p-nora", "nora"]), part(other), { ...part(["p-max", "max"]), columnNote: "Waits for a build" }],
    cards: ["p-nora", "p-drew", "p-main"].map((toId) => ({ id: toId, kind: "question", question: "?", askedAt: toId === "p-main" ? new Date(Date.now() - 90_000).toISOString() : "2026-12-02T10:00:00.000Z", byId: toId, by: toId, toId, to: toId, state: "open" }))
  });
  try {
    const [nora, drew, max] = [...host.querySelectorAll<HTMLElement>("[data-testid=task-member]")];
    assert.deepEqual([nora, drew, max].map((row) => row!.dataset.waits), ["true", "true", undefined], "one blocked by something else does not wait for her");
    assert.deepEqual([nora, drew, max, host.querySelector("[data-testid=task-waiting]")].map(paperRows),
      [["Meeting plan1 decision needed"], ["Meeting plan1 decision needed", "SpecSignature needed"], [], ["Budget1 decision needed"]], "an answer picked for one is not counted to the other");
    assert.deepEqual([...host.querySelectorAll("[data-testid=task-card]")].map((card) => card.closest("[data-testid=task-member]")), [nora, max], "questions of no paper, under who asked them, whether or not they hold it");
    assert.equal(host.querySelector(".task-waitbox-age")?.textContent, " · 1m", "since the lead waits, not its members");
  } finally {
    await close();
  }
});

test("every other card in the box: its own buttons and Open in chat in one row; answered for a machine, Open in chat under its line", async () => {
  const at = (minute: number) => `2026-12-02T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const bash = { kind: "toolPermission", agentMode: "default", toolName: "Bash", toolInput: { command: "touch probe" } };
  const approvals = [
    question({ id: "perm-1", summary: "Use Bash", request: bash as never, createdAt: at(1) }),
    question({ id: "plan-1", summary: "Ready to code?", request: { kind: "toolPermission", agentMode: "plan", toolName: "ExitPlanMode", planApproval: { plan: "1. Fix" } } as never, createdAt: at(2) }),
    question({ id: "compact-1", toolName: "app_chat_request_compaction", capability: "compaction.request", summary: "Compact",
      request: { type: "self_compaction", instructions: "keep the plan", contextPercentage: 82 } as never, createdAt: at(3) }),
    question({ id: "env-1", toolName: "app_environment_save", summary: "Save a key",
      request: { kind: "environment-save", name: "API_TOKEN", fromFile: "/tmp/token", state: "absent", changesHowProgramsStart: false } as never, createdAt: at(4) }),
    question({ id: "signin-1", toolName: "app_connector_sign_in", summary: "Sign in to Slack", request: { kind: "connectorSignIn", connector: "Slack", action: "reconnect" } as never, createdAt: at(5) }),
    question({ id: "queued-1", summary: "Use Bash", request: bash as never, machineDecisionPending: { approve: true, machineName: "aws-1" } as never, createdAt: at(6) })
  ];
  const panel = await renderWaitingPanel({ pendingAppToolApprovals: approvals });
  const { host, answers, focused } = panel;
  try {
    const cards = [...host.querySelectorAll<HTMLElement>("[data-testid=task-card]")];
    assert.equal(cards.length, approvals.length);
    const rows = [".chat-approval-footer", ".chat-approval-footer", ".chat-compaction-card-foot", ".chat-compaction-card-foot", ".chat-app-tool-review-footer"];
    rows.forEach((row, index) => {
      const card = cards[index]!;
      const opens = card.querySelectorAll("[data-testid=task-card-open-in-chat]");
      assert.equal(opens.length, 1, `${approvals[index]!.id}: Open in chat once`);
      assert.equal(opens[0]!.parentElement, card.querySelector(row), `${approvals[index]!.id}: in the card's own row (${row}), not on a line under it`);
      assert.ok(opens[0]!.parentElement!.querySelectorAll("button").length > 1, `${approvals[index]!.id}: beside the card's own buttons`);
      assert.equal(card.querySelectorAll(".task-card-actions").length, 0, `${approvals[index]!.id}: no second row`);
    });
    // Answered, waiting for its machine: the card's line, no buttons of its own, Open in chat under it.
    const queued = cards[5]!;
    assert.match(queued.textContent ?? "", /Approval saved.*Waiting for aws-1/);
    assert.equal(queued.querySelectorAll("[data-testid=task-card-open-in-chat]").length, 1);
    assert.equal(queued.querySelector("[data-testid=task-card-open-in-chat]")!.parentElement!.className, "task-card-actions");
    const inCard = (card: HTMLElement, label: string): HTMLButtonElement => [...card.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label)!;
    await domAct(async () => { inCard(cards[0]!, "Skip").click(); });
    assert.deepEqual(answers.at(-1), { id: "perm-1", approve: false });
    await domAct(async () => { inCard(cards[2]!, "Open in chat").click(); });
    await domAct(async () => { inCard(queued, "Open in chat").click(); });
    assert.deepEqual(focused, ["compact-1", "queued-1"]);
  } finally {
    await panel.close();
  }
});

test("a choice's answer from the task's box: an option with its note, her own words, or nothing yet", () => {
  const choice = { id: "c", title: "T", question: "Q?", status: "pending", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], recommendedOptionId: "b" } as ChatPendingChoice;
  assert.deepEqual(choiceDraft(choice).selected, ["B (Recommended)"], "what it recommends, picked and marked as in the chat");
  const written = choiceDraft({ ...choice, selectedOptionId: "__custom__", customAnswer: "mine", note: "n" });
  assert.deepEqual([written.otherOn, written.other, written.note], [true, "mine", "n"], "her earlier words, as the chat's card keeps them");
  // Two options with one label stay two: the second is numbered, and answers with its own id.
  const twins = { ...choice, options: [{ id: "x", label: "Retry" }, { id: "y", label: "Retry" }, { id: "z", label: "Retry (2)" }] } as ChatPendingChoice;
  assert.deepEqual(choiceQuestion(twins).options.map((option) => option.label), ["Retry", "Retry (2)", "Retry (2) (3)"]);
  assert.deepEqual(choiceResponse(twins, { ...EMPTY_QUESTION_DRAFT, selected: ["Retry (2)"] }), { selectedOptionId: "y" });
  assert.deepEqual(choiceResponse(choice, { ...EMPTY_QUESTION_DRAFT, selected: ["A"], note: " why " }), { selectedOptionId: "a", note: "why" });
  assert.deepEqual(choiceResponse(choice, { ...EMPTY_QUESTION_DRAFT, otherOn: true, other: " mine " }), { selectedOptionId: "__custom__", customAnswer: "mine" });
  assert.equal(choiceResponse(choice, { ...EMPTY_QUESTION_DRAFT, otherOn: true, other: "  ", note: "x" }), undefined);
  assert.equal(choiceResponse(choice, EMPTY_QUESTION_DRAFT), undefined);
});
