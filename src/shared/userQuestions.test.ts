import assert from "node:assert/strict";
import test from "node:test";
import { isHubApprovalCardAnswer } from "./hubCards";
import { memberApprovalAnswer, memberApprovalChoices, memberApprovalDeclineChoice } from "./memberApprovalChoices";
import { controlCardFromApproval, controlCardFromHubCard } from "./mobileControlCards";
import type { ChatAppToolApproval, ChatUserQuestionSet } from "./types";
import {
  chatUserQuestionSet, claudeAnsweredToolInput, detachedQuestionNote, questionAnsweredAsMessage, claudeUserQuestionFromToolInput, codexUserInputResponse, codexUserQuestionFromParams,
  grokAskUserQuestionResponse, grokUserQuestionFromParams, keptUserQuestionAnswers, memberQuestionWay, normalizeUserQuestionAnswers, ownQuestionToolName, questionToolInstruction,
  userQuestionAnswersSummary, userQuestionCardTitle, userQuestionSummary
} from "./userQuestions";

/** Claude Code 2.1.333's AskUserQuestion input, as it reached the app's
 *  permission prompt tool in the probe of 2026-12-01. */
const CLAUDE_INPUT = {
  questions: [
    { question: "Which color do you prefer?", header: "Color", options: [{ label: "Blue", description: "Calm" }, { label: "Red", description: "Bold" }], multiSelect: false },
    { question: "Which fruits do you like?", header: "Fruits", options: [{ label: "Apple", description: "Crisp" }, { label: "Banana", description: "Soft" }, { label: "Cherry", description: "Small" }], multiSelect: true }
  ]
};

test("Claude Code's AskUserQuestion: its questions by place, her answers back in its own shape", () => {
  const set = claudeUserQuestionFromToolInput(CLAUDE_INPUT);
  assert.deepEqual(set.questions.map((question) => [question.id, question.header, question.multiSelect, question.allowsOther]),
    [["q1", "Color", false, true], ["q2", "Fruits", true, true]]);
  assert.deepEqual(set.questions[0]!.options, [{ label: "Blue", description: "Calm" }, { label: "Red", description: "Bold" }]);
  assert.equal(userQuestionCardTitle(set), "Question", "two questions: no single chip names it");
  assert.equal(userQuestionSummary(set), "Which color do you prefer? (+1 more)");

  const answers = normalizeUserQuestionAnswers(set, {
    q1: { selected: ["Blue"], note: "  navy if possible " },
    q2: { selected: ["Banana", "Apple"], other: "Mango" }
  });
  assert.deepEqual(answers.q2, { selected: ["Apple", "Banana"], other: "Mango" }, "the card's order, her words kept");
  assert.deepEqual(claudeAnsweredToolInput(CLAUDE_INPUT, set, answers), {
    ...CLAUDE_INPUT,
    answers: { "Which color do you prefer?": "Blue", "Which fruits do you like?": "Apple, Banana, Mango" },
    annotations: { "Which color do you prefer?": { notes: "navy if possible" } }
  }, "as the CLI's own dialog fills it: labels joined with \", \", notes by question text");
  // A question she skipped is not in its answers.
  const one = normalizeUserQuestionAnswers(set, { q1: { selected: [], other: "Green" }, q2: { selected: [] } });
  assert.deepEqual(claudeAnsweredToolInput(CLAUDE_INPUT, set, one).answers, { "Which color do you prefer?": "Green" });
  assert.equal(userQuestionAnswersSummary(set, answers), "Color: Blue (note: navy if possible); Fruits: Apple, Banana, \"Mango\"");
});

test("what is attached to an answer is named to a CLI that takes words alone, and is an answer by itself only where she may write her own", () => {
  const file = { id: "f1", filename: "log.txt", mimeType: "text/plain", sizeBytes: 4, storageKey: "attachments/f1.txt", createdAt: "2027-01-02T12:00:00.000Z" };
  const attached = { fileAttachments: [file, { id: "../x" }] };
  const set = claudeUserQuestionFromToolInput(CLAUDE_INPUT);
  const answers = normalizeUserQuestionAnswers(set, { q1: { selected: [], attached }, q2: { selected: ["Apple"], attached } });
  assert.deepEqual(answers.q1, { selected: [], attached: { fileAttachments: [file] } }, "one from another device is read, never trusted");
  const named = /^User attached: log\.txt \(attachment ID f1\)\. Open each with app_chat_read_attachment/;
  const claude = claudeAnsweredToolInput(CLAUDE_INPUT, set, answers) as { answers: Record<string, string>; annotations: Record<string, { notes: string }> };
  assert.match(claude.answers["Which color do you prefer?"]!, named);
  assert.equal(claude.answers["Which fruits do you like?"], "Apple");
  assert.match(claude.annotations["Which fruits do you like?"]!.notes, named);
  const codex = codexUserQuestionFromParams({ questions: [{ id: "db", question: "Which?", options: [{ label: "A" }], isOther: false }] });
  assert.match(codexUserInputResponse(codex, normalizeUserQuestionAnswers(codex, { db: { selected: ["A"], attached } })).answers.db!.answers[1]!, /^user_note: User attached: log\.txt/);
  assert.throws(() => normalizeUserQuestionAnswers(codex, { db: { selected: [], attached } }), /one of its options only/);
});

test("Claude Code's extended questions: a text question takes her words only", () => {
  const set = claudeUserQuestionFromToolInput({ title: "Before I build your deck", questions: [{ question: "What is it about?", header: "Topic", kind: "text" }] });
  assert.equal(set.title, "Before I build your deck");
  assert.equal(userQuestionCardTitle(set), "Before I build your deck");
  assert.deepEqual(set.questions[0]!.options, []);
  assert.equal(set.questions[0]!.allowsOther, true);
  assert.throws(() => claudeUserQuestionFromToolInput({ questions: [] }), /asked no question/);
  assert.throws(() => claudeUserQuestionFromToolInput({ questions: [{ header: "x" }] }), /Question 1 could not be read/);
});

test("her answers are checked against what the card asked", () => {
  const set = claudeUserQuestionFromToolInput(CLAUDE_INPUT);
  const bad: Array<[unknown, RegExp]> = [
    [undefined, /could not be read/],
    [{}, /Answer at least one question/],
    [{ q1: { selected: [] } }, /Answer at least one question/],
    [{ q9: { selected: ["Blue"] } }, /did not ask/],
    [{ q1: { selected: ["Green"] } }, /has no such option/],
    [{ q1: { selected: ["Blue", "Red"] } }, /takes one answer/],
    [{ q1: { selected: ["Blue"], other: "Teal" } }, /takes one answer/],
    [{ q1: { selected: "Blue" } }, /could not be read/],
    [{ q1: { selected: ["Blue"], other: 3 } }, /could not be read/]
  ];
  for (const [raw, error] of bad) assert.throws(() => normalizeUserQuestionAnswers(set, raw), error, JSON.stringify(raw));
  const codex = codexUserQuestionFromParams({ questions: [{ id: "mode", header: "Mode", question: "Which mode?", options: [{ label: "Fast", description: "f" }, { label: "Safe", description: "s" }], isOther: false }] });
  assert.throws(() => normalizeUserQuestionAnswers(codex, { mode: { selected: [], other: "Both" } }), /takes one of its options only/);
  // A note goes with an answer, as on the cards: alone it answers nothing.
  assert.throws(() => normalizeUserQuestionAnswers(set, { q1: { selected: [], note: "Ask me later" } }), /pick an option or write an answer; a note goes with one/);
});

test("Codex's request_user_input: ids are its own, a note as user_note, a secret never kept", () => {
  const set = codexUserQuestionFromParams({
    threadId: "t", turnId: "u", itemId: "i", isBlocking: true,
    questions: [
      { id: "db", header: "Database", question: "Which database?", options: [{ label: "SQLite", description: "File" }, { label: "Postgres", description: "Server" }], isOther: true, isSecret: false },
      { id: "token", header: "Token", question: "Paste the API token", options: null, isOther: false, isSecret: true }
    ]
  });
  assert.deepEqual(set.questions.map((question) => [question.id, question.multiSelect, question.allowsOther, question.secret === true]),
    [["db", false, true, false], ["token", false, true, true]], "a question without options takes her words; the token is secret");
  const answers = normalizeUserQuestionAnswers(set, { db: { selected: ["SQLite"], note: "keep it local" }, token: { selected: [], other: "sk-123" } });
  assert.deepEqual(codexUserInputResponse(set, answers), {
    answers: { db: { answers: ["SQLite", "user_note: keep it local"] }, token: { answers: ["sk-123"] } }
  });
  const kept = keptUserQuestionAnswers(set, answers);
  assert.deepEqual(kept.token, { selected: [], hidden: true }, "the token reached Codex and is not kept on the card");
  assert.equal(userQuestionAnswersSummary(set, kept), "Database: SQLite (note: keep it local); Token: (hidden)");
  assert.throws(() => codexUserQuestionFromParams({ questions: [{ header: "x", question: "No id?" }] }), /could not be read/);
});

test("Grok's ask_user_question: answers by question text, her words as Other with notes; wrapped params read too", () => {
  const params = {
    sessionId: "s", toolCallId: "c", mode: "default",
    questions: [
      { question: "Which framework?", options: [{ label: "React" }, { label: "Vue", description: "Lighter" }] },
      { id: "extras", question: "Which extras?", options: [{ label: "Tests" }, { label: "Docs" }], multiSelect: true }
    ]
  };
  for (const raw of [params, { method: "_x.ai/ask_user_question", params }]) {
    const set = grokUserQuestionFromParams(raw);
    assert.deepEqual(set.questions.map((question) => [question.id, question.multiSelect]), [["q1", false], ["q2", true]]);
    const answers = normalizeUserQuestionAnswers(set, { q1: { selected: [], other: "Svelte" }, q2: { selected: ["Tests", "Docs"], note: "both small" } });
    assert.deepEqual(grokAskUserQuestionResponse(raw, set, answers), {
      outcome: "accepted",
      answers: { "Which framework?": ["Other"], "Which extras?": ["Tests", "Docs"] },
      annotations: { "Which framework?": { notes: "Svelte" }, "Which extras?": { notes: "both small" } }
    });
  }
});

test("how each member asks the User: its CLI's own question tool where it has one here, else the app's", () => {
  assert.equal(ownQuestionToolName({ kind: "claude-code", cliApprovals: true, agentMode: "plan" }), "AskUserQuestion", "Claude Code's own modes: every mode");
  assert.equal(ownQuestionToolName({ kind: "claude-code", agentMode: "default" }), "AskUserQuestion", "a classic mode with its permission prompt");
  assert.deepEqual(memberQuestionWay({ kind: "claude-code", agentMode: "full-access" }), { app: true }, "a classic mode without one: the app's");
  assert.equal(ownQuestionToolName({ kind: "grok-cli" }), "ask_user_question");
  assert.deepEqual(memberQuestionWay({ kind: "codex-cli" }), { own: "request_user_input", ownPlanOnly: true, app: true }, "Codex: its own in Plan mode only");
  assert.equal(ownQuestionToolName({ kind: "codex-cli" }), undefined);
  assert.deepEqual(memberQuestionWay({ kind: "gemini-cli" }), { own: "ask_question", ownEndsTurn: true, app: false }, "agy over ACP: its own, its turn ends");
  assert.deepEqual(memberQuestionWay({ kind: "gemini-cli", hostId: "gemini-key" }), { app: true }, "agy --print on a Gemini API key cannot ask");
  assert.match(questionToolInstruction({ kind: "codex-cli" }), /request_user_input\) in Plan mode.*outside Plan mode, with `app_chat_ask_user`/);
  assert.match(questionToolInstruction({ kind: "claude-code" }), /AskUserQuestion\).*your turn waits for her answer\. When she has to see the options.*`app_chat_ask_user` instead, each option with its `picture`/);
  assert.match(questionToolInstruction({ kind: "gemini-cli" }), /your turn ends there, and her answers come as your next message/);
});

function questionApproval(set: ChatUserQuestionSet, extra: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval {
  return {
    id: "question-card", conversationId: "c", requesterParticipantId: "p", requesterHandle: "drew", requesterRoleConfigId: "r",
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending",
    request: { kind: "toolPermission", toolName: "AskUserQuestion", agentMode: "default", userQuestion: set },
    summary: userQuestionSummary(set), createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", ...extra
  } as ChatAppToolApproval;
}

test("a question card everywhere: the main session's choices, the phone's card, the server's answer", () => {
  const set = claudeUserQuestionFromToolInput(CLAUDE_INPUT);
  const approval = questionApproval(set);
  assert.equal(chatUserQuestionSet(approval.request), set);
  assert.equal(chatUserQuestionSet({ kind: "toolPermission", toolName: "Bash" }), undefined);
  // The main session: answer it, or Cancel (what a request delivered now does).
  const choices = memberApprovalChoices(approval)!;
  assert.deepEqual(choices.map((choice) => choice.id), ["answer", "cancel"]);
  assert.equal(memberApprovalDeclineChoice(approval)?.id, "cancel");
  const answers = { q1: { selected: ["Red"] } };
  assert.deepEqual(memberApprovalAnswer(choices[0]!, undefined, answers), { approve: true, questionAnswers: answers });
  assert.deepEqual(memberApprovalAnswer(choices[1]!, undefined, answers), { approve: false }, "Cancel takes no answers");
  // The phone: the same questions, Cancel offered.
  const card = controlCardFromApproval("c", approval);
  assert.deepEqual(card.questions, set.questions);
  assert.equal(card.allowsCancel, true);
  assert.deepEqual(card.options, []);
  // The server takes an answer of this shape, and refuses a broken one.
  assert.equal(isHubApprovalCardAnswer({ approve: true, questionAnswers: answers }), true);
  assert.equal(isHubApprovalCardAnswer({ approve: true, questionAnswers: { q1: { selected: "Red" } } }), false);
  assert.equal(isHubApprovalCardAnswer({ approve: true, questionAnswers: {} }), false);
  // Answered on the server: the phone says what she answered, a secret hidden.
  const raised = { cardId: approval.id, conversationId: "c", cardKind: "permission" as const, raisedBy: "desktop", raisedAt: approval.createdAt, card: { approval } };
  const answered = controlCardFromHubCard({ ...raised, state: "answered", answer: { approve: true, questionAnswers: { q1: { selected: ["Red"] } } }, answeredAt: approval.createdAt })!;
  assert.equal(answered.outcome, "Answered: Color: Red. Waiting for it to be applied.");
  assert.equal(answered.questions, undefined, "nothing left to answer");
  const cancelled = controlCardFromHubCard({ ...raised, state: "answered", answer: { approve: false }, answeredAt: approval.createdAt })!;
  assert.equal(cancelled.outcome, "Cancelled. Waiting for it to be applied.");
  const secret = codexUserQuestionFromParams({ questions: [{ id: "token", header: "Token", question: "Token?", options: null, isSecret: true }] });
  const secretCard = { ...raised, card: { approval: questionApproval(secret) } };
  const secretAnswered = controlCardFromHubCard({ ...secretCard, state: "answered", answer: { approve: true, questionAnswers: { token: { selected: [], other: "sk-1" } } }, answeredAt: approval.createdAt })!;
  assert.equal(secretAnswered.outcome, "Answered: Token: (hidden). Waiting for it to be applied.");
});

test("an option's label goes back exactly as the CLI gave it; a note alone is no answer for Grok; the server takes answers of a bounded size", () => {
  const input = { questions: [{ question: "Pick one?", header: "Pick", options: [{ label: " Spaced ", description: "" }, { label: "Plain", description: "" }], multiSelect: false }] };
  const set = claudeUserQuestionFromToolInput(input);
  assert.deepEqual(set.questions[0]!.options.map((option) => option.label), [" Spaced ", "Plain"], "not trimmed: the CLI reads its own label back");
  const answers = normalizeUserQuestionAnswers(set, { q1: { selected: [" Spaced "] } });
  assert.deepEqual(claudeAnsweredToolInput(input, set, answers).answers, { "Pick one?": " Spaced " });

  const grok = grokUserQuestionFromParams({ questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }, { question: "And?", options: [{ label: "C" }] }] });
  assert.throws(() => normalizeUserQuestionAnswers(grok, { q1: { selected: [], note: "prefer the fast path" }, q2: { selected: ["C"] } }),
    /a note goes with one/, "a note alone is never made her own words for Grok");
  // An option the card cannot show as given makes the question unreadable, never a dropped choice;
  // a Codex id too long for the server is refused, never cut.
  assert.throws(() => claudeUserQuestionFromToolInput({ questions: [{ question: "Q?", options: [{ label: "x".repeat(2_001) }, { label: "y" }] }] }), /could not|too long/);
  assert.throws(() => codexUserQuestionFromParams({ questions: [{ id: "i".repeat(601), header: "H", question: "Q?", options: null }] }), /could not be read/);

  assert.equal(isHubApprovalCardAnswer({ approve: true, questionAnswers: { q1: { selected: [], other: "x".repeat(20_001) } } }), false, "her words are bounded");
  assert.equal(isHubApprovalCardAnswer({ approve: true, questionAnswers: { q1: { selected: Array.from({ length: 33 }, (_, index) => `o${index}`) } } }), false);
  assert.equal(isHubApprovalCardAnswer({ approve: true, questionAnswers: { q1: { selected: ["A"], note: "fine" } } }), true);
});

test("an open question no call waits on says where her answer goes, and that a secret one is not passed on", () => {
  const plain: ChatUserQuestionSet = { questions: [{ id: "q1", question: "Which?", options: [{ label: "A" }], multiSelect: false, allowsOther: true }] };
  const secret: ChatUserQuestionSet = { questions: [...plain.questions, { id: "q2", question: "Token?", options: [], multiSelect: false, allowsOther: true, secret: true }] };
  assert.equal(detachedQuestionNote("drew", plain), "@drew is no longer waiting on this question. Your answer goes to it as a message.");
  assert.equal(detachedQuestionNote("drew", secret), "@drew is no longer waiting on this question. Your answer goes to it as a message. A secret answer is not passed on.");
  const request = { kind: "userQuestion", via: "app", userQuestion: plain };
  assert.equal(questionAnsweredAsMessage({ toolName: "app_chat_ask_user", request }), true);
  assert.equal(questionAnsweredAsMessage({ toolName: "app_tool_permission", request }), false);
  assert.equal(questionAnsweredAsMessage({ toolName: "app_tool_permission", request, questionDetachedAt: "2026-12-01T00:00:00.000Z" }), true);
});
