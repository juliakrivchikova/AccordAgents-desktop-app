import type {
  MobileComment, MobileInterimPost, MobileTaskBatch, MobileTaskItem, MobileTimelineAttachment, MobileTimelineEvent, MobileTimelineTurn
} from "../../main/services/mobileTimeline";
import type { PhoneLiveOrder, PhoneLivePiece, PhoneWorkedPiece } from "../../shared/liveReplyOrder";
import { runningReplyText } from "../../shared/runningReply";
import type { PhoneActivityRow } from "../../shared/sessionsActivity";
import type { ChatTurnFinishedNoteMetadata } from "../../shared/types";
import type { UrgentAlertCall, UrgentAlertView } from "../../shared/urgentAlerts";
import { asSent, count, isRecord, list, moment, name, oneOf, or, providerKind, shape, words, yes, yesOrNo, type Reader } from "./read";

/** One message of a chat. `liveStatus`: a running answer that has no words yet, its content only says where it stands. */
export type TimelineEvent = MobileTimelineEvent & { liveStatus?: true };
export type Attachment = MobileTimelineAttachment;

const firstOf = <T>(...readers: Reader<T>[]): Reader<T> => (value) => {
  for (const reader of readers) {
    const read = reader(value);
    if (read !== undefined) return read;
  }
  return undefined;
};

/** A kind of step this app does not know is still a step: its words are shown. */
const readActivityRow = shape<PhoneActivityRow>({
  kind: or(oneOf("thinking", "web", "shell", "read", "edit", "tool", "status", "warning"), "tool"),
  text: name
}, { folded: yes, notice: yes });

const span: Reader<[number, number]> = (value) => {
  const [from, to] = Array.isArray(value) ? value.map(count) : [];
  return from !== undefined && to !== undefined && from <= to ? [from, to] : undefined;
};

type Piece<T, K extends string> = Extract<T, Record<K, unknown>>;

const readNotice = shape<Piece<PhoneLivePiece, "notice">>({ notice: readActivityRow, key: count }, { at: moment });
const readCardPlace = shape<Piece<PhoneLivePiece, "card">>({ card: name }, { at: moment });

const readLivePiece = firstOf<PhoneLivePiece>(
  shape<Piece<PhoneLivePiece, "text">>({ text: span }, {}),
  shape<Piece<PhoneLivePiece, "steps">>({ steps: count, key: count, rows: or(list(readActivityRow), []) }, { more: count, live: yes, summary: name, at: moment }),
  readNotice,
  readCardPlace,
  shape<Piece<PhoneLivePiece, "post">>({ post: name }, {})
);

const readWorkedPiece = firstOf<PhoneWorkedPiece>(
  shape<Piece<PhoneWorkedPiece, "words">>({ words: name }, {}),
  shape<Piece<PhoneWorkedPiece, "steps">>({ steps: count, key: count, rows: or(list(readActivityRow), []) }, { label: name, more: count, at: moment }),
  readNotice,
  readCardPlace,
  shape<Piece<PhoneWorkedPiece, "earlier">>({ earlier: count }, {})
);

const readAttachment = shape<Attachment>({
  id: name,
  filename: or(name, "file"),
  mimeType: or(name, "application/octet-stream"),
  sizeBytes: or(count, 0)
}, { kind: oneOf("image", "file"), width: count, height: count });

const readTask = shape<MobileTaskItem>({
  targetParticipantId: name,
  targetHandle: or(words, ""),
  prompt: or(words, ""),
  title: or(words, ""),
  // A server from before does not say it.
  titled: or(yesOrNo, true),
  status: name as Reader<MobileTaskItem["status"]>,
  createdAt: or(moment, "")
}, {
  updatedAt: moment,
  replyMessageId: name,
  earlierReplyMessageIds: list(name),
  waitsAsRunId: name,
  error: name,
  targetKind: providerKind,
  followUpReplyMessageIds: list(name)
});

/** A state of an alert, or of its call, that only a newer server knows passes: the card then says that this app cannot show it. */
export const readUrgentAlert: Reader<UrgentAlertView> = shape<UrgentAlertView>({
  id: name,
  state: name as Reader<UrgentAlertView["state"]>,
  createdAt: or(moment, ""),
  calls: or(list(shape<UrgentAlertCall>({ attempt: or(count, 1), startedAt: or(moment, ""), status: name as Reader<UrgentAlertCall["status"]> }, { endedAt: moment, error: name })), []),
  phone: or(yesOrNo, false),
  callMode: or(oneOf("keypad", "answer"), "answer")
}, {
  telegram: shape<NonNullable<UrgentAlertView["telegram"]>>({}, { sentAt: moment, error: name }),
  callAt: moment,
  ackedAt: moment,
  ackSource: oneOf("telegram", "call", "app"),
  closedAt: moment,
  unsent: shape<NonNullable<UrgentAlertView["unsent"]>>({ reason: or(oneOf("unreachable", "outdated", "refused"), "unreachable"), retrying: or(yesOrNo, false) }, { message: name })
});

const readEventFields = shape<TimelineEvent>({
  id: name,
  // A role or a state from a newer server: the message is shown as a member's, and as one that ended, never as one that works for ever.
  role: or(oneOf("you", "participant", "system"), "participant"),
  content: (value) => typeof value === "string" ? value.trim() : "",
  status: or(oneOf("pending", "done", "error"), "done"),
  createdAt: or(moment, "")
}, {
  script: yes,
  participantLabel: name,
  attachments: list(readAttachment),
  stopped: yes,
  queued: yes,
  startedAt: moment,
  turnBeganAt: moment,
  runId: name,
  messageId: name,
  mobileEventId: name,
  threadRootId: name,
  hidden: yes,
  midTurn: yes,
  participantId: name,
  threadId: name,
  sourceMessageId: name,
  combinedRequestMessageIds: list(name),
  answersMessageId: name,
  handledMemberIds: list(name),
  turns: list(shape<MobileTimelineTurn>({ participantId: name, runId: name, state: oneOf("requested", "claimed", "stopped", "finished") }, {})),
  finishedNote: shape<ChatTurnFinishedNoteMetadata>({ messageId: name, participantId: name, participantLabel: or(words, "") }, {}),
  urgentAlert: readUrgentAlert,
  accordLaunchMessageId: name,
  accordClosed: shape<NonNullable<TimelineEvent["accordClosed"]>>({ launchMessageId: name }, { title: name }),
  accordLaunch: shape<NonNullable<TimelineEvent["accordLaunch"]>>({ facilitator: name, members: or(list(name), []) }, {}),
  compaction: shape<NonNullable<TimelineEvent["compaction"]>>({ participantId: name }, { cli: providerKind }),
  taskNotice: shape<NonNullable<TimelineEvent["taskNotice"]>>({ participantId: name }, {}),
  takenBack: shape<NonNullable<TimelineEvent["takenBack"]>>({ participantId: name, messageId: name }, {}),
  addressees: list(name),
  queueEdit: (value) => isRecord(value) && name(value.editId) && isRecord(value.states) ? asSent<NonNullable<TimelineEvent["queueEdit"]>>()(value) : undefined,
  // A comment may be a picture alone.
  comments: list(shape<MobileComment>({ id: name, place: name, text: or(words, "") }, {
    attachmentIds: list(name),
    picture: shape<NonNullable<MobileComment["picture"]>>({ id: name, filename: name }, { messageId: name, paper: name, width: count, height: count })
  })),
  staysSent: yes,
  participantRequest: shape<MobileTaskBatch>({
    id: name,
    requesterParticipantId: name,
    requesterHandle: or(words, ""),
    resumeRequester: or(yesOrNo, true),
    items: or(list(readTask), [])
  }, { autoResumeMessageId: name, requesterResumeEnded: asSent(), delegation: yes }),
  accordLaunchByMainSession: yes,
  workedMs: count,
  turnContinues: yes,
  goesOnCompacted: yes,
  placedAt: moment,
  requestAnswer: asSent(),
  interimPosts: list(shape<MobileInterimPost>({ id: name, content: words, createdAt: or(moment, "") }, { attachmentIds: list(name) })),
  activity: list(readActivityRow),
  activityMore: count,
  activitySteps: count,
  activityLiveSummary: name,
  compacting: yes,
  activityOrder: shape<PhoneLiveOrder>({ len: count, pieces: or(list(readLivePiece), []) }, {}),
  workedOrder: list(readWorkedPiece),
  liveStatus: yes
});

/** What a message without words can still say. */
const hasSubstance = (event: TimelineEvent): boolean => Boolean(
  event.content || event.attachments?.length || event.interimPosts?.length || event.compaction ||
  (event.hidden && event.status !== "pending") || (event.turnContinues && event.activity?.length) ||
  // It worked and had nothing new to say: its line says how long, and whose message it handled.
  (event.status !== "pending" && (event.workedMs !== undefined || event.handledMemberIds?.length))
);

/** A page has no mark for an answer without words, only this line in place of them. */
const isStandIn = ({ status, content, participantLabel }: TimelineEvent): boolean =>
  status === "pending" && (content === runningReplyText() || content === runningReplyText(participantLabel));

export const readEvent: Reader<TimelineEvent> = (value) => {
  const event = readEventFields(value);
  if (!event || !hasSubstance(event)) return undefined;
  return isStandIn(event) ? { ...event, liveStatus: true } : event;
};
