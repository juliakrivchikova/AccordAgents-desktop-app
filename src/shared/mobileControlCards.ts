/**
 * The cards a phone shows: a permission a member is waiting on, and a choice it
 * asked the User to make.
 *
 * Requirement 1 of docs/parity-requirements.md is that a participant behaves
 * the same wherever it runs, and the resolution extends that to the device the
 * User answers from. So the phone is given the same data the desktop card is
 * built from - the same summary, the same options, the same native identifiers
 * that have to travel back with the answer - rather than a simplified copy it
 * could answer differently.
 *
 * Nothing here decides anything. It is a projection of what the conversation
 * already holds, so a card cannot exist on the phone that does not exist on the
 * machine that raised it.
 */

import type {
  ChatAppToolApproval, ChatChoiceOption, ChatCodexApprovalRequest, ChatMessage, ChatParticipantChangeRequest, ChatParticipantRemovalRequest, ChatPendingChoice, ChatUserQuestion,
  ChatTaskBlock, ChatUserQuestionAnswers, Conversation, DecisionPlace, PaperToSign
} from "./types";
import { chatUserQuestionSet, detachedQuestionNote, userQuestionAnswersSummary, userQuestionCardTitle } from "./userQuestions";
import { APP_CONNECTOR_SIGN_IN_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL } from "./appMcpToolContracts/toolNames";
import {
  COMPACTION_CARD_CHAT_SCOPE,
  COMPACTION_CARD_COMPACT,
  COMPACTION_CARD_KEEPS,
  COMPACTION_CARD_METER_NAME,
  COMPACTION_CARD_NOT_NOW,
  compactionCardEnding,
  compactionCardSentence,
  compactionCardTitle,
  compactionMeterLabel,
  selfCompactionRequestOf
} from "./compactionCard";
import { connectorCardTitle, connectorSignInHost, isConnectorSignInRequest, newServerCardHint, signInReturnTarget } from "./connectorSignIn";
import {
  CLAUDE_PLAN_APPROVAL_INTRO, CLAUDE_PLAN_APPROVAL_QUESTION, CLAUDE_PLAN_APPROVAL_TITLE, CLAUDE_PLAN_FEEDBACK_PLACEHOLDER, CLAUDE_PLAN_KEEP_PLANNING_ID,
  claudePlanApprovalOption, claudePlanApprovalOptions, claudePlanShown, isClaudePlanApprovalRequest
} from "./claudePlanApproval";
import { acpApprovalCli, codexApprovalFacts, isCodexGuardianDeniedApprovalMethod } from "./codexApproval";
import type { HubCard } from "./hubOps";
import { MEMBER_CLI_CODEX_APPROVAL_TOOL, memberApprovalAnswer, memberApprovalChoices } from "./memberApprovalChoices";
import { approvalInstallsScriptCode, isChatScriptChangeRequest, scriptChangeTakesKeys } from "./scripts";
import { choiceOutcome, usedChoiceView, type UsedCardView } from "./usedCards";
import { approvalHoldsTurn, type SessionsWaitingApproval } from "./mainSessionView";
import { phoneConfirms } from "./lockedChange";
import { taskBlockOf } from "./taskCards";

export type MobileControlCardKind = "permission" | "choice";

export interface MobileControlCard {
  id: string;
  kind: MobileControlCardKind;
  conversationId: string;
  title: string;
  /** What is being asked, in the words the desktop uses. */
  summary: string;
  /** What the desktop card shows under it, one line each: a CLI's command,
   *  its plan, the access it asks for, the files it changes. */
  details?: string;
  /** The command a CLI asks to run, as its request keeps it: the summary or
   *  the details hold it too, among other words. */
  command?: string;
  requesterLabel?: string;
  /** The member that asked, by id (a permission it asked). */
  requesterParticipantId?: string;
  /** Its member's turn stops until the User answers (shared
   *  approvalHoldsTurn): the side panel shows it waiting for her. */
  holdsTurn?: true;
  /** The machine whose member raised it, when it is not this one. */
  machineName?: string;
  options: ChatChoiceOption[];
  /** The option the member recommends, marked and picked up front the way
   *  the desktop card does. */
  recommendedOptionId?: string;
  /** A choice may be answered in free text as well as by option. */
  allowsCustomAnswer: boolean;
  allowsCancel: boolean;
  status: "pending" | "answered";
  /** Answered, and what was approved has not happened yet (a member removal
   *  waits for running turns and for the desktop to apply it): shown where a
   *  pending card is, without buttons, until it has. */
  waiting?: boolean;
  /** What was decided, once it has been. */
  outcome?: string;
  /** When it was decided: the used card's line says it beside the outcome. */
  decidedAt?: string;
  createdAt: string;
  /** The answer each option gives, by option id, when the options are a
   *  member's CLI's own choices (Codex's, Grok's, Antigravity's approval):
   *  sent back as is, as the desktop card sends it. */
  optionAnswers?: Record<string, MobileCardOptionAnswer>;
  /** Carried back unchanged with the answer. */
  draftOverride?: unknown;
  /** The message a choice belongs to; the answer names it. */
  sourceMessageId?: string;
  /** A connector sign-in card: the address the member's CLI gave for it,
   *  opened by the card's Sign in link. */
  signInUrl?: string;
  /** A connector sign-in that returns to the member's computer: where the
   *  browser lands after signing in (its origin and path), so the card asks
   *  for that page's whole address and sends it with Done. */
  signInReturnTo?: string;
  /** Answers to a still pending choice that were refused, named by the
   *  operation id each was sent under, so the phone that sent one stops waiting. */
  refusedAnswers?: Array<{ operationId: string; reason: string }>;
  /** A compaction card's context meter, as the desktop card draws it. */
  meter?: { percentage: number; label: string; name: string };
  /** A compaction card's "Summary keeps:" line. */
  keeps?: { label: string; text: string };
  /** A box beside the answers that, ticked, makes an approval hold for the
   *  rest of the chat (scope "chat"), labelled as the desktop's is. */
  chatScopeLabel?: string;
  /** The answer the card's primary button gives (drawn last, filled). */
  primaryOptionId?: string;
  /** Claude Code's plan approval ("Ready to code?"), as the CLI shows it:
   *  its words around the plan, the plan (markdown), and its "No, keep
   *  planning" row, which takes her words. Each option's id is the CLI's
   *  own value, carried back as the answer's planDecision. */
  plan?: ControlCardPlan;
  /** A member's CLI asking with its own question tool: its questions,
   *  answered together as the answer's questionAnswers, or cancelled. */
  questions?: ChatUserQuestion[];
  /** Its only question is a proposal (proposalParts): answered by a button
   *  per option, the first one recommended, or in her own words. */
  proposal?: true;
  /** The task it blocks: it goes on waiting when she writes in the chat. */
  blocksTask?: MobileCardTaskBlock;
  /** A used card, opened: what it asked and the answer given, as the
   *  desktop's opened line shows it (src/shared/usedCards.ts). */
  used?: UsedCardView;
  /** A used approval's line icon, as the desktop's. */
  usedIcon?: "question" | "plan" | "terminal" | "card";
}

/** What the phone is told of the task a card blocks (ChatTaskBlock). */
export type MobileCardTaskBlock = Pick<ChatTaskBlock, "taskId" | "title" | "participantId" | "handle" | "failure"> & {
  /** It asks to change locked text of a paper: `option` lets it change, once the phone made sure that it is the User. */
  lockedChange?: MobileLockedChange;
  /** It asks a question of this paper of the chat: the phone leads there. */
  paper?: MobileAskingPaper;
  /** The same of another chat's paper. Apart from `paper`: a phone app before this field looks for that one in the card's own chat, and answers such a question on its card. */
  otherChatPaper?: MobileAskingPaper & { conversationId: string };
  /** It asks her to sign this paper. */
  signs?: PaperToSign;
};

export type MobileAskingPaper = Pick<DecisionPlace, "artifactId" | "name" | "decisionId">;

const mobilePaper = ({ artifactId, name, decisionId, conversationId }: DecisionPlace): Pick<MobileCardTaskBlock, "paper" | "otherChatPaper"> =>
  conversationId ? { otherChatPaper: { artifactId, name, decisionId, conversationId } } : { paper: { artifactId, name, decisionId } };

export interface MobileLockedChange {
  artifactId: string;
  id: string;
  /** What the text becomes. */
  to: string;
  /** The piece of the locked text it takes the place of; absent, all of it. */
  from?: string;
  option: string;
}

/** What one of a CLI's choices answers its card with: the CLI's own
 *  decision, by its id. */
export type MobileCardOptionAnswer = ReturnType<typeof memberApprovalAnswer>;

export interface ControlCardPlan {
  intro: string;
  /** The plan, or the CLI's words in its place (an empty or too large one). */
  text: string;
  /** The plan itself (markdown), not the CLI's words in its place. */
  isPlan: boolean;
  question: string;
  feedbackOptionId: string;
  feedbackPlaceholder: string;
}

const ALLOW = { id: "allow", label: "Allow" };
const DENY = { id: "deny", label: "Deny" };

/** A member as the desktop card names it: the Chat Assistant by that name,
 *  any other member by its handle (chatParticipantReference). */
function memberReference(handle: string): string {
  const normalized = handle.trim().replace(/^@/, "");
  const lower = normalized.toLowerCase();
  return lower === "assistant" || lower === "admin" ? "Chat Assistant" : `@${normalized}`;
}

/** "@a", "@a and @b", "@a, @b, and @c" -- as the desktop card says it. */
function handleList(handles: string[]): string {
  const named = handles.map(memberReference);
  if (named.length <= 1) return named[0] ?? "";
  if (named.length === 2) return `${named[0]} and ${named[1]}`;
  return `${named.slice(0, -1).join(", ")}, and ${named[named.length - 1]}`;
}

function removalRequest(approval: ChatAppToolApproval): ChatParticipantRemovalRequest | undefined {
  const request = approval.request as Partial<ChatParticipantRemovalRequest> | undefined;
  return approval.toolName === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL && request?.kind === "participant_removal" &&
    Array.isArray(request.operations) && request.operations.length > 0 &&
    request.operations.every((operation) => typeof operation?.handle === "string" && typeof operation.participantId === "string")
    ? request as ChatParticipantRemovalRequest
    : undefined;
}

/** How long a task created without a card keeps its card standing on the
 *  server at most: it is settled right after it is raised, and a machine that
 *  stopped in between settles it with its next save after this. */
const CREATED_TASK_CARD_MS = 60_000;

/** Whether a card should be shown for this approval: one that asks, an
 *  approved roster change that has not happened yet, and a task a machine's
 *  member just created without a card. */
export function approvalHasCard(approval: ChatAppToolApproval): boolean {
  return approval.status === "pending" ||
    (approval.status === "auto-applied" && typeof approval.taskCreatedAt === "string" && Date.now() - Date.parse(approval.taskCreatedAt) < CREATED_TASK_CARD_MS) ||
    ((approval.status === "approved" || approval.status === "auto-applied") &&
      (typeof approval.memberRemovalQueuedAt === "string" || typeof approval.memberAdditionQueuedAt === "string")) ||
    // A sign-in answered Done stays until its member's device has reconnected
    // the server and recorded what came of it.
    (approval.status === "approved" && approval.toolName === APP_CONNECTOR_SIGN_IN_TOOL && !approval.consumedAt);
}

/** The card for one app-tool approval, in exactly the shape the desktop card
 *  is built from. Pending ones are shown, and an approved roster change until
 *  it has happened (approvalHasCard); an answered approval has no record the
 *  phone keeps. */
export function controlCardFromApproval(conversationId: string, approval: ChatAppToolApproval): MobileControlCard {
  const card = approvalCardBody(conversationId, approval);
  // Which member asks, by id, and whether its turn waits for the answer: the
  // phone's side panel shows that member as waiting for the User, by the
  // desktop's rule (shared sessionsMembersWaitingForUser).
  return {
    ...card,
    ...(typeof approval.requesterParticipantId === "string" && approval.requesterParticipantId ? { requesterParticipantId: approval.requesterParticipantId } : {}),
    // On a card that blocks its task a member waits between its turns.
    ...(!card.blocksTask && approvalHoldsTurn(approval) ? { holdsTurn: true as const } : {})
  };
}

/** The phone's card as the rule of who waits for the User reads it
 *  (sessionsMembersWaitingSince). */
export function waitingApprovalOfCard({ requesterParticipantId, holdsTurn, blocksTask, createdAt }: MobileControlCard): SessionsWaitingApproval {
  return {
    status: "pending",
    createdAt,
    ...(requesterParticipantId ? { requesterParticipantId } : {}),
    ...(holdsTurn ? { holdsTurn } : {}),
    ...(blocksTask ? { request: { kind: "userQuestion", blocksTask } } : {})
  };
}

function approvalCardBody(conversationId: string, approval: ChatAppToolApproval): MobileControlCard {
  const removal = removalRequest(approval);
  if (removal) {
    // The desktop's removal card, word for word: who asks, who leaves, what
    // happens, and the two answers it offers.
    const handles = handleList(removal.operations.map((operation) => operation.handle));
    const one = removal.operations.length === 1;
    const requester = handleList([approval.requesterHandle]);
    const base = {
      id: approval.id,
      kind: "permission" as const,
      conversationId,
      requesterLabel: requester,
      machineName: (approval as { machineName?: string }).machineName,
      allowsCustomAnswer: false,
      allowsCancel: false,
      createdAt: approval.createdAt
    };
    if ((approval.status === "approved" || approval.status === "auto-applied") && typeof approval.memberRemovalQueuedAt === "string") {
      // The waiting result, with what the phone cannot see: whether the
      // device that applies it (the asking member's own) is on.
      return {
        ...base,
        title: "Removal approved",
        summary: "",
        options: [],
        status: "answered",
        waiting: true,
        outcome: `Waiting for running turns to finish and for ${base.machineName ? base.machineName : "your computer"} to apply it, then ${handles} ${one ? "leaves" : "leave"} this chat.`
      };
    }
    return {
      ...base,
      title: `${requester} wants to remove ${handles} from this chat`,
      summary: `${one ? "Its" : "Their"} session in this chat ends and open requests to or from ${one ? "it" : "them"} are cancelled. ` +
        `This happens once ${requester}'s turn has ended and no member is running.`,
      options: [{ id: "allow", label: `Yes, remove ${handles}` }, { id: "deny", label: `No, keep ${handles} in this chat` }],
      status: approval.status === "pending" ? "pending" : "answered",
      ...(approval.status === "pending" ? { draftOverride: approval.request } : {})
    };
  }
  if (approval.status !== "pending" && typeof approval.memberAdditionQueuedAt === "string") {
    return {
      id: approval.id,
      kind: "permission",
      conversationId,
      title: "Addition approved",
      summary: approval.summary || "",
      requesterLabel: approval.requesterHandle ? memberReference(approval.requesterHandle) : undefined,
      machineName: (approval as { machineName?: string }).machineName,
      options: [],
      allowsCustomAnswer: false,
      allowsCancel: false,
      status: "answered",
      waiting: true,
      // The device the asking member runs on applies it (Д2).
      outcome: `Waiting for ${(approval as { machineName?: string }).machineName || "your computer"} to apply it.`,
      createdAt: approval.createdAt
    };
  }
  if (approval.toolName === APP_CONNECTOR_SIGN_IN_TOOL && isConnectorSignInRequest(approval.request)) {
    // The desktop's sign-in card: Sign in opens the address, Done has the
    // member's device reconnect the server, Not now declines.
    const request = approval.request;
    const requester = handleList([approval.requesterHandle]);
    const signIn = request.action === "sign-in" && Boolean(connectorSignInHost(request.authUrl));
    // Its sign-in returns to the member's computer, which a phone is not:
    // she pastes the address the browser landed on.
    const remote = signIn && request.callbackOnMemberComputer === true;
    const returnTarget = remote ? signInReturnTarget(request.authUrl) : undefined;
    // Where it returns is not in its address (a pushed request): nothing to paste.
    const unreachable = remote && !returnTarget;
    const adding = request.action === "add";
    const title = connectorCardTitle(requester, request);
    const base = {
      id: approval.id,
      kind: "permission" as const,
      conversationId,
      title,
      requesterLabel: requester,
      machineName: (approval as { machineName?: string }).machineName,
      allowsCustomAnswer: false,
      allowsCancel: false,
      createdAt: approval.createdAt
    };
    if (approval.status === "approved") {
      return { ...base, summary: "", options: [], status: "answered", waiting: true, outcome: `${adding ? "Connecting" : "Reconnecting"} ${request.connector}…` };
    }
    if (adding) {
      return {
        ...base,
        summary: [request.reason, newServerCardHint(requester, request, Boolean(approval.homeMachineId))].filter(Boolean).join(" "),
        details: request.serverUrl,
        options: [{ id: "allow", label: "Connect" }, { id: "deny", label: "Not now" }],
        status: "pending"
      };
    }
    return {
      ...base,
      summary: [
        request.reason,
        unreachable
          ? `Signing in to ${request.connector} finishes in a browser on the computer ${requester} runs on, so it cannot be done from this phone.`
          : returnTarget
          ? `Sign in opens ${connectorSignInHost(request.authUrl)} in your browser. After signing in, the browser opens a page that does not load: copy its whole address, paste it here and tap Done.`
          : signIn
            ? `Sign in opens ${connectorSignInHost(request.authUrl)} in your browser. When you have finished, tap Done.`
            : "It failed to connect. Fix it (start its program, or correct its settings), then tap Reconnect."
      ].filter(Boolean).join(" "),
      options: [{ id: "allow", label: signIn ? "Done" : "Reconnect" }, { id: "deny", label: "Not now" }],
      status: "pending",
      ...(signIn && !unreachable ? { signInUrl: request.authUrl } : {}),
      ...(returnTarget ? { signInReturnTo: `${returnTarget.origin}${returnTarget.pathname}` } : {})
    };
  }
  const compaction = selfCompactionRequestOf(approval);
  if (compaction) {
    // The desktop's card, word for word (src/shared/compactionCard.ts).
    const percentage = compaction.contextPercentage;
    return {
      id: approval.id,
      kind: "permission",
      conversationId,
      title: compactionCardTitle(compaction),
      summary: compactionCardSentence(compaction),
      requesterLabel: approval.requesterHandle ? `@${approval.requesterHandle}` : undefined,
      machineName: (approval as { machineName?: string }).machineName,
      options: [{ id: "deny", label: COMPACTION_CARD_NOT_NOW }, { id: "allow", label: COMPACTION_CARD_COMPACT }],
      primaryOptionId: "allow",
      chatScopeLabel: COMPACTION_CARD_CHAT_SCOPE,
      ...(percentage !== undefined ? { meter: { percentage, label: compactionMeterLabel(percentage), name: COMPACTION_CARD_METER_NAME } } : {}),
      ...(compaction.instructions ? { keeps: { label: COMPACTION_CARD_KEEPS, text: compaction.instructions } } : {}),
      allowsCustomAnswer: false,
      allowsCancel: false,
      status: "pending",
      createdAt: approval.createdAt
    };
  }
  const question = chatUserQuestionSet(approval.request);
  if (question) {
    // A member's CLI asking with its own question tool: the desktop's
    // question card (src/shared/userQuestions.ts). Neither a card that
    // blocks a task nor a proposal has a Cancel (the User, 2026-12-26).
    const block = taskBlockOf(approval);
    const lockedChange = block?.paper && phoneConfirms(block.paper);
    return {
      id: approval.id,
      kind: "permission",
      conversationId,
      title: userQuestionCardTitle(question),
      // Its member no longer waits on it: her answer goes to it as a message.
      summary: approval.questionDetachedAt ? detachedQuestionNote(approval.requesterHandle, question) : "",
      requesterLabel: approval.requesterHandle ? `@${approval.requesterHandle}` : undefined,
      machineName: (approval as { machineName?: string }).machineName,
      options: [],
      allowsCustomAnswer: false,
      allowsCancel: !block && !question.proposal,
      status: "pending",
      createdAt: approval.createdAt,
      questions: question.questions,
      ...(question.proposal ? { proposal: true as const } : {}),
      ...(block ? { blocksTask: { taskId: block.taskId, title: block.title, participantId: block.participantId, handle: block.handle, ...(block.failure ? { failure: true as const } : {}), ...(lockedChange ? { lockedChange } : {}), ...(block.paper ? mobilePaper(block.paper) : {}), ...(block.signs ? { signs: block.signs } : {}) } } : {})
    };
  }
  if (isClaudePlanApprovalRequest(approval.request)) {
    // Claude Code's own plan approval, word for word (claudePlanApproval.ts).
    const planApproval = approval.request.planApproval;
    const shown = claudePlanShown(planApproval);
    return {
      id: approval.id,
      kind: "permission",
      conversationId,
      title: CLAUDE_PLAN_APPROVAL_TITLE,
      summary: "",
      requesterLabel: approval.requesterHandle ? `@${approval.requesterHandle}` : undefined,
      machineName: (approval as { machineName?: string }).machineName,
      options: claudePlanApprovalOptions(planApproval).map((option) => ({ id: option.id, label: option.label })),
      allowsCustomAnswer: false,
      allowsCancel: false,
      status: "pending",
      createdAt: approval.createdAt,
      plan: {
        intro: CLAUDE_PLAN_APPROVAL_INTRO,
        text: shown,
        isPlan: shown === planApproval.plan,
        question: CLAUDE_PLAN_APPROVAL_QUESTION,
        feedbackOptionId: CLAUDE_PLAN_KEEP_PLANNING_ID,
        feedbackPlaceholder: CLAUDE_PLAN_FEEDBACK_PLACEHOLDER
      }
    };
  }
  const cliChoices = approval.toolName === MEMBER_CLI_CODEX_APPROVAL_TOOL ? memberApprovalChoices(approval) : undefined;
  if (cliChoices) {
    // Codex's, Grok's or Antigravity's own approval: its choices in its words
    // and order, each answering with the CLI's decision, as the desktop's card.
    const request = approval.request as ChatCodexApprovalRequest;
    const requester = memberReference(approval.requesterHandle);
    return {
      id: approval.id,
      kind: "permission",
      conversationId,
      title: isCodexGuardianDeniedApprovalMethod(request.method)
        ? `${requester} wants to retry an action denied by Codex Auto Review`
        : `${requester} needs approval before ${acpApprovalCli(request.method) ?? "Codex"} can continue`,
      summary: approval.summary || "",
      ...detailsOf(request, approval.summary || ""),
      ...(request.command ? { command: request.command } : {}),
      requesterLabel: approval.requesterHandle ? `@${approval.requesterHandle}` : undefined,
      machineName: (approval as { machineName?: string }).machineName,
      options: cliChoices.map((choice) => ({ id: choice.id, label: choice.label, ...(choice.detail ? { description: choice.detail } : {}) })),
      optionAnswers: Object.fromEntries(cliChoices.map((choice) => [choice.id, memberApprovalAnswer(choice)])),
      allowsCustomAnswer: false,
      allowsCancel: false,
      status: "pending",
      createdAt: approval.createdAt
    };
  }
  // A script that installs code is approved where its code can be read, one
  // switched on with keys where they are typed: the phone shows it as a card
  // it may only decline.
  const desktopOnly = approvalInstallsScriptCode(approval);
  const takesKeys = isChatScriptChangeRequest(approval.request) && scriptChangeTakesKeys(approval.request);
  return {
    id: approval.id,
    kind: "permission",
    conversationId,
    title: desktopOnly ? `Approve on the desktop: ${approval.summary}` : approval.summary || "Permission request",
    summary: desktopOnly
      ? takesKeys
        ? `${approval.summary}. Its keys are entered on the desktop, so it is approved there. You can decline it here.`
        : `${approval.summary}. The phone cannot show the task's code yet, so it is approved on the desktop. You can decline it here.`
      : approval.summary || "",
    requesterLabel: approval.requesterHandle ? `@${approval.requesterHandle}` : undefined,
    machineName: (approval as { machineName?: string }).machineName,
    options: desktopOnly ? [DENY] : [ALLOW, DENY],
    allowsCustomAnswer: false,
    allowsCancel: false,
    status: "pending",
    createdAt: approval.createdAt,
    ...newChatDetails(approval),
    ...(approval.request ? { draftOverride: approval.request } : {})
  };
}

/** The first message of the chat a main session asks to start: what she
 *  approves, as the desktop's card shows it. */
function newChatDetails(approval: ChatAppToolApproval): { details?: string } {
  const text = (approval.request as Partial<ChatParticipantChangeRequest> | undefined)?.newChat?.text;
  return text ? { details: text } : {};
}

/** Answers as a card may say them: a secret question's words hidden. */
function hiddenSecrets(questions: ChatUserQuestion[], answers: ChatUserQuestionAnswers | undefined): ChatUserQuestionAnswers | undefined {
  if (!answers) return undefined;
  return Object.fromEntries(Object.entries(answers).map(([id, answer]) => {
    if (!questions.find((item) => item.id === id)?.secret || (!answer.other && !answer.note)) return [id, answer];
    return [id, { selected: answer.selected, hidden: true }];
  }));
}

/** What a CLI's approval card shows under its summary on the desktop, as
 *  lines: the command (unless the summary says it), the plan, the parsed
 *  command's steps, the facts (codexApprovalFacts) and the files. */
function detailsOf(request: ChatCodexApprovalRequest, summary: string): { details?: string } {
  const lines = [
    ...(request.command && !summary.includes(request.command) ? [request.command] : []),
    ...(request.plan ? [request.plan] : []),
    ...(request.mcpArguments ? [request.mcpArguments] : []),
    ...(request.commandActions ?? []).map((action) => `${action.name ?? action.type} ${action.path ?? action.query ?? action.command}`),
    ...codexApprovalFacts(request).map((fact) => `${fact.label}: ${fact.value}`),
    ...(request.fileChanges ?? []).map((change) => `${change.change} ${change.path}`)
  ];
  return lines.length > 0 ? { details: lines.join("\n") } : {};
}

/** The card for the choice a member asked in this message, answered or not;
 *  undefined when the message asks nothing. */
export function controlCardFromChoiceMessage(conversationId: string, message: ChatMessage): MobileControlCard | undefined {
  const choice = message.metadata?.pendingChoice;
  if (!choice) return undefined;
  const outcome = choice.status === "pending" ? undefined : choiceOutcome({ ...choice, options: choice.options ?? [] });
  return {
    id: choice.id,
    kind: "choice",
    conversationId,
    title: choice.title || "Choice",
    summary: choice.question || "",
    requesterLabel: message.participantLabel,
    options: choice.options ?? [],
    ...(choice.recommendedOptionId && choice.options?.some((option) => option.id === choice.recommendedOptionId)
      ? { recommendedOptionId: choice.recommendedOptionId }
      : {}),
    allowsCustomAnswer: true,
    allowsCancel: true,
    status: choice.status === "pending" ? "pending" : "answered",
    // Worded as the desktop's one line says it (usedCards.ts), and opened
    // as the desktop's.
    ...(outcome ? { outcome: outcome.text, ...(outcome.at ? { decidedAt: outcome.at } : {}), used: usedChoiceView({ ...choice, options: choice.options ?? [] }) } : {}),
    createdAt: message.createdAt,
    sourceMessageId: message.id,
    ...(choice.status === "pending" && choice.refusals?.length
      ? { refusedAnswers: choice.refusals.map((refusal) => ({ operationId: refusal.operationId, reason: refusal.reason })) }
      : {})
  };
}

/** What an answered card waits for: the member's own device applies it. */
export const HUB_CARD_ANSWERED_WAITING = "Waiting for it to be applied.";

/**
 * The card the phone shows for a card on the User's server (Д9): raised by
 * the device the member runs on, answered once from any device, settled by
 * the device that raised it. The card a device raises carries what the
 * desktop card is built from — an app-tool approval (a permission or a
 * roster change) or a member's pending choice with the message that asked
 * it — so the phone shows the very same card. Pending, it is answered on the
 * phone; answered, it shows the answer and waits for the member's device;
 * settled, it is not shown (a choice keeps its record under its message,
 * read from the message itself). The card's id is the server's card id: the
 * answer names it. Undefined for a card the phone cannot show.
 */
export function controlCardFromHubCard(
  card: HubCard,
  participantLabel?: (participantId: string) => string | undefined,
  /** The machine a member runs on, by name (absent: the computer). */
  memberMachineName?: (participantId: string) => string | undefined
): MobileControlCard | undefined {
  if (card.state === "settled") return undefined;
  const raised = card.card as { approval?: ChatAppToolApproval; choice?: ChatPendingChoice; sourceMessageId?: unknown; refusals?: unknown };
  if ((card.cardKind === "permission" || card.cardKind === "roster") && raised.approval && typeof raised.approval === "object") {
    // A task created without a card asks nothing: it is settled right away.
    if (raised.approval.status === "auto-applied" && raised.approval.taskCreatedAt) return undefined;
    const pending = controlCardFromApproval(card.conversationId, { ...raised.approval, status: "pending" });
    const base: MobileControlCard = { ...pending, id: card.cardId, createdAt: raised.approval.createdAt || card.raisedAt };
    // Decided by its member's own device (its Manage members setting allowed
    // it): never a question, even read before that device's answer lands.
    const decidedThere = raised.approval.status === "auto-applied";
    if (card.state === "pending" && !decidedThere) {
      // Answers the member's device could not apply, asked again (a phone's
      // approval of a script's code, say): the phone that sent one says why.
      const refused = Array.isArray(raised.refusals)
        ? raised.refusals.filter((item): item is { operationId: string; reason: string } =>
          Boolean(item) && typeof (item as { operationId?: unknown }).operationId === "string" && Boolean((item as { operationId: string }).operationId) &&
          typeof (item as { reason?: unknown }).reason === "string")
        : [];
      return refused.length ? { ...base, refusedAnswers: refused.map((item) => ({ operationId: item.operationId, reason: item.reason })) } : base;
    }
    const approve = decidedThere || card.answer?.approve === true;
    // An approved roster change waits as the desktop's card waits ("Removal
    // approved … then @x leaves this chat", "Addition approved").
    if (approve && (card.cardKind === "roster" || raised.approval.toolName === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL)) {
      const queuedAt = card.answeredAt ?? card.raisedAt;
      // Applied by the device the asking member runs on (Д2): named.
      const machineName = card.participantId ? memberMachineName?.(card.participantId) : undefined;
      const waiting = controlCardFromApproval(card.conversationId, {
        ...raised.approval, status: "approved",
        ...(machineName ? { machineName } : {}),
        ...(removalRequest(raised.approval) ? { memberRemovalQueuedAt: queuedAt } : { memberAdditionQueuedAt: queuedAt })
      });
      return { ...waiting, id: card.cardId, createdAt: base.createdAt };
    }
    const planDecision = (card.answer as { planDecision?: { optionId?: unknown } } | undefined)?.planDecision;
    const planPick = isClaudePlanApprovalRequest(raised.approval.request) && typeof planDecision?.optionId === "string"
      ? claudePlanApprovalOption(raised.approval.request.planApproval, planDecision.optionId)
      : undefined;
    // A CLI's own choice, by the decision it answered with.
    const decisionId = card.answer?.codexDecisionId;
    const cliPick = base.optionAnswers && typeof decisionId === "string"
      ? base.options.find((option) => base.optionAnswers?.[option.id]?.codexDecisionId === decisionId)
      : undefined;
    const chosen = planPick ?? cliPick ?? base.options.find((option) => option.id === (approve ? "allow" : "deny"));
    // A card that words its answers (a removal: "Yes, remove @x", a plan:
    // "Yes, auto-accept edits", a CLI's "Allow for this Codex session") says
    // the one given; a plain permission says
    // Allowed or Denied; a compaction ends as its folded line on the desktop
    // does.
    const question = chatUserQuestionSet(raised.approval.request);
    const questionAnswers = (card.answer as { questionAnswers?: ChatUserQuestionAnswers } | undefined)?.questionAnswers;
    const declinedFor = typeof (card.answer as { declinedByMessageId?: unknown } | undefined)?.declinedByMessageId === "string";
    const said = question
      ? approve ? `Answered: ${userQuestionAnswersSummary(question, hiddenSecrets(question.questions, questionAnswers))}` : declinedFor ? "Declined: you wrote to it instead" : "Cancelled"
      : selfCompactionRequestOf(raised.approval)
        ? compactionCardEnding({ status: approve ? "approved" : "denied", approvalScope: card.answer?.scope === "chat" ? "chat" : "once" }).ended
        : chosen && chosen.label !== ALLOW.label && chosen.label !== DENY.label ? chosen.label : approve ? "Allowed" : "Denied";
    const { optionAnswers: _answers, details: _details, command: _command, draftOverride: _draft, meter: _meter, keeps: _keeps, chatScopeLabel: _scope, primaryOptionId: _primary, plan: _plan,
      questions: _questions, ...shown } = base;
    // Answered by the chat's main session (app_chat_answer_approval), not her.
    const by = (card.answer as { answeredBy?: unknown } | undefined)?.answeredBy;
    const byMain = by && typeof by === "object" ? " by the main session" : "";
    return { ...shown, options: [], status: "answered", waiting: true, outcome: `${said}${byMain}. ${HUB_CARD_ANSWERED_WAITING}` };
  }
  if (card.cardKind === "choice" && raised.choice && typeof raised.choice === "object") {
    const sourceMessageId = typeof raised.sourceMessageId === "string" && raised.sourceMessageId ? raised.sourceMessageId : card.messageId;
    const message = {
      id: sourceMessageId ?? card.cardId,
      role: "participant",
      content: "",
      createdAt: card.raisedAt,
      ...(card.participantId ? { participantId: card.participantId } : {}),
      ...(card.participantId && participantLabel?.(card.participantId) ? { participantLabel: participantLabel(card.participantId) } : {}),
      metadata: { pendingChoice: { ...raised.choice, status: "pending" } }
    } as ChatMessage;
    const pending = controlCardFromChoiceMessage(card.conversationId, message);
    if (!pending) return undefined;
    const base: MobileControlCard = { ...pending, id: card.cardId, ...(sourceMessageId ? { sourceMessageId } : { sourceMessageId: undefined }) };
    if (card.state === "pending") return base;
    const answer = card.answer ?? {};
    // Worded as the desktop's one line says it (usedCards.ts).
    const decided = {
      status: answer.cancel === true ? "cancelled" as const : "selected" as const,
      options: base.options,
      ...(typeof answer.selectedOptionId === "string" ? { selectedOptionId: answer.selectedOptionId } : {}),
      ...(typeof answer.customAnswer === "string" ? { customAnswer: answer.customAnswer } : {}),
      ...(typeof answer.note === "string" ? { note: answer.note } : {}),
      ...(card.answeredAt ? { selectedAt: card.answeredAt, cancelledAt: card.answeredAt } : {})
    };
    const outcome = choiceOutcome(decided);
    const { refusedAnswers: _refused, ...shown } = base;
    return {
      ...shown, status: "answered", outcome: outcome?.text ?? "Answered", ...(outcome?.at ? { decidedAt: outcome.at } : {}),
      used: usedChoiceView({ ...decided, question: base.summary, ...(base.recommendedOptionId ? { recommendedOptionId: base.recommendedOptionId } : {}) })
    };
  }
  return undefined;
}

export function controlCardsFromConversation(conversation: Conversation): MobileControlCard[] {
  const cards: MobileControlCard[] = [];
  const approvals = (conversation.metadata as { pendingAppToolApprovals?: ChatAppToolApproval[] } | undefined)
    ?.pendingAppToolApprovals ?? [];
  for (const approval of approvals) {
    // A task created without a card asks nothing.
    if (!approvalHasCard(approval) || approval.status === "auto-applied" && approval.taskCreatedAt) continue;
    cards.push(controlCardFromApproval(conversation.id, approval));
  }
  for (const message of conversation.messages) {
    const card = controlCardFromChoiceMessage(conversation.id, message);
    if (card) cards.push(card);
  }
  return cards;
}

/** True when two card sets would look identical on the phone, so an unchanged
 *  set is not re-sent on every snapshot. */
export function sameControlCards(left: readonly MobileControlCard[], right: readonly MobileControlCard[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
