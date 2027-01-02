import type { MobileAskingPaper, MobileCardTaskBlock, MobileControlCard, MobileLockedChange } from "../../shared/mobileControlCards";
import type { ChatChoiceOption, ChatImageAttachment, ChatUserQuestion, ChatUserQuestionOption, PaperToSign } from "../../shared/types";
import { asSent, count, list, moment, name, oneOf, or, shape, words, yes, yesOrNo, type Reader } from "./read";

/** A card a member waits on, or one she answered. */
export type Card = MobileControlCard;

const readQuestion = shape<ChatUserQuestion>({
  id: name,
  question: words,
  options: list(shape<ChatUserQuestionOption>({ label: words }, { description: words, picture: asSent<ChatImageAttachment>(), declines: yes })),
  multiSelect: or(yesOrNo, false),
  allowsOther: or(yesOrNo, false)
}, { header: name, secret: yes, paper: shape<NonNullable<ChatUserQuestion["paper"]>>({ artifactId: name, name: words }, {}) });

/** They are answered together: with one of them unreadable the card has none. */
const readQuestions: Reader<ChatUserQuestion[]> = (value) => {
  const read = list(readQuestion)(value);
  return Array.isArray(value) && read?.length === value.length ? read : undefined;
};

/** A kind this app does not know has no buttons it could draw, so the card is left out: the chat still says it waits. */
export const readCard = shape<Card>({
  id: name,
  kind: oneOf("permission", "choice"),
  conversationId: name,
  title: or(words, ""),
  summary: or(words, ""),
  options: or(list(shape<ChatChoiceOption>({ id: name, label: words }, { description: words })), []),
  allowsCustomAnswer: or(yesOrNo, false),
  allowsCancel: or(yesOrNo, false),
  status: or(oneOf("pending", "answered"), "pending"),
  createdAt: or(moment, "")
}, {
  details: words,
  command: name,
  requesterLabel: name,
  requesterParticipantId: name,
  holdsTurn: yes,
  machineName: name,
  recommendedOptionId: name,
  waiting: yesOrNo,
  outcome: name,
  decidedAt: moment,
  optionAnswers: asSent(),
  draftOverride: (value) => value ?? undefined,
  sourceMessageId: name,
  signInUrl: name,
  signInReturnTo: name,
  refusedAnswers: list(shape<{ operationId: string; reason: string }>({ operationId: name, reason: or(words, "") }, {})),
  meter: shape<NonNullable<Card["meter"]>>({ percentage: count, label: words, name: words }, {}),
  keeps: shape<NonNullable<Card["keeps"]>>({ label: words, text: words }, {}),
  chatScopeLabel: name,
  primaryOptionId: name,
  plan: shape<NonNullable<Card["plan"]>>({
    intro: or(words, ""),
    text: words,
    isPlan: or(yesOrNo, false),
    question: or(words, ""),
    feedbackOptionId: name,
    feedbackPlaceholder: or(words, "")
  }, {}),
  questions: readQuestions,
  proposal: yes,
  blocksTask: shape<MobileCardTaskBlock>({ taskId: name, title: or(words, ""), participantId: name, handle: name }, {
    failure: yes, lockedChange: shape<MobileLockedChange>({ artifactId: name, id: name, to: words, option: words }, { from: words }),
    paper: shape<MobileAskingPaper>({ artifactId: name, name: words, decisionId: name }, {}),
    signs: shape<PaperToSign>({ artifactId: name, name: words, version: count, requestId: name }, { conversationId: name }),
    otherChatPaper: shape<NonNullable<MobileCardTaskBlock["otherChatPaper"]>>({ artifactId: name, name: words, decisionId: name, conversationId: name }, {})
  }),
  used: asSent(),
  usedIcon: oneOf("question", "plan", "terminal", "card")
});
