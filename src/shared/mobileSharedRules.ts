// The rules the phone must apply exactly as the desktop does, bundled for the
// static PWA shell by scripts/build-mobile-shell.mjs (global
// `AccordMobileShared`). The phone runs no TypeScript of its own; before this
// bundle it re-implemented these rules by hand and drifted — avatars guessed
// from the handle, internal system messages shown as chat bubbles.
export {
  CHAT_ASSISTANT_AVATAR_ASSET_ID,
  chatAvatarAssetFileName,
  chatAvatarCatalogEntry,
  resolveChatAvatarByName,
  resolveChatParticipantAvatar
} from "./chatAvatarCatalog";
// The per-message half of the desktop's timeline rule. The other half — an
// inferred member-request carrier is hidden only while its trigger is in the
// conversation — needs the message list, which a machine's delta does not
// carry; the desktop applies the whole rule before it projects for the phone.
export { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
// What a member's message shows and what is control text: the `User choice:`
// block becomes a card, so the bubble must not print it as well. One rule for
// the desktop bubble and the phone's.
export { stripChatControlBlocks } from "./chatControlBlocks";
// Who a message is for, by the rules the desktop resolves a typed message
// with: the phone resolves its own message the same way, over what it showed
// the User, and the message carries the result to every member's home.
export { CHAT_DELIVERY_POLICY_OPTIONS, chatParticipantForMentionHandle, resolveChatDeliveryTargets } from "./chatDeliveryPolicy";
// `@handle /compact` from any composer is for that member: the desktop's reading.
export { compactCommandText } from "./compactCommand";
// How a compaction card answered with "Don't ask again in this chat" reads
// once folded, the desktop's words (src/shared/compactionCard.ts).
export { compactionAnswerForChat } from "./compactionCard";
// What a Claude Code permission asks to do, read on its card before it is allowed.
export { toolPermissionInputText } from "./toolPermissionInput";
// `/goal` from the phone: the same parse and objective the desktop's composer
// makes, carried on the message.
export { nativeGoalObjective, parseNativeGoalCommand } from "./nativeGoalCommand";
// A new chat from the phone, made as the computer's New chat makes it: its
// members from what the computer prepared, its first system line and its
// title (the User, 2026-10-29).
// The sessions view's access, in each CLI's own terms: the same modes and
// words in the phone's New chat sheet as in the computer's picker.
export { MEMBER_DEFAULT_EFFORT_LABEL } from "./memberEffectiveRuntime";
export { accessConfirmation, applyChatAccessOptionById, chatAccessModeSet, chatAccessOptions, confirmsBeforeChoosing, currentChatAccessId, defaultChatAccessOption, FULL_ACCESS_CONFIRMATION, selectedChatAccessOption, startChatAccessOption } from "./chatAccessModes";
export { runsOnThisComputerOnly, THIS_COMPUTER_ONLY_REASON } from "./chatParticipantHome";
export { newChatIntro, newChatLeadStart, newChatMainSessionFor, newChatMemberFitsProject, newChatMetadata, newChatParticipants, newChatPickedMembers, newChatTitle } from "./newChat";
export { chatAttachmentExtension, normalizeChatFileFilename } from "./chatAttachments";
// The page elements picked for a message are chips, not the code in its text.
export { pickedElementLabel, splitPickedElements, withPickedElements } from "./pickedElements";
// The list row of a chat the phone started, as the server will list it.
export { mobileChatGroupLabel, mobileSnippet } from "./mobileChatRow";
// An artifact note becomes a card on the timeline: the same reading of the
// note's sentence and the same words on the desktop and the phone.
export { artifactNoteActorLabel, artifactNoteVerb, parseArtifactNoteCard } from "./artifactNoteCard";
// Each note's drafts and signatures as they stood, the same marks as the desktop's.
export { artifactNoteProgressById } from "./artifactNoteProgress";
// A document opened on the phone: read from the server, shown by the desktop's rules.
export { artifactReading } from "./artifactReading";
// A subject's document references shown as links, by the desktop's rule.
export { artifactTextPieces } from "./artifacts";
// A reference to another chat in bold text, and the marks that stay beside a chip.
export { chatReferencePieces, chipEdges } from "./markdownInline";
export { HUB_ARTIFACT_PATH } from "./hubOps";
// The message that starts an Accord becomes a card on the timeline: the same
// reading of the launch prompt on the desktop and the phone.
export { accordLaunchTitleAndBody, parseAccordLaunchCard } from "./accordLaunchCard";
// The pinned Accord card: the chat's newest Accord and its progress, and the
// notes of every Accord's document, which stay out of the chat; the same on
// the desktop and the phone.
// Her cross folds it into a line at the end of the chat, on every device;
// the line opens the same card (the User, 2026-11-16).
export {
  ACCORD_CLOSED_SOURCE, accordClosedLine, accordFoldedNoteKeys, accordLineOutcome, accordOfLaunch, accordProgressNoteHead, accordProgressStages,
  accordProgressStatus, dockedAccordFrom
} from "./accordProgress";
// An urgent alert's card: its status band, its folded line and whether it
// still waits for Got it, worded once for the desktop's card and the phone's.
export {
  HUB_ALERTS_PATH, urgentAlertAlarming, urgentAlertAwaitsGotIt, urgentAlertCountdown, urgentAlertFailureText, urgentAlertOutcome, urgentAlertStatus
} from "./urgentAlerts";
// The main session and the chat's two views (docs/main-session.md): which
// view a chat opens in, where each message lives in the sessions view, the
// task cards and the members list, by the desktop's own rules.
export {
  MAIN_SESSION_ROLE_ID, buildSessionsViewIndex, chatViewFor, isChatViewMode, isMainSessionTaskMessage, isSessionsHiddenTurnFinishedNote,
  mainSessionMemberOf, mainSessionParticipantId, mainTimelineMessages, memberSessionMessages, sessionsAnsweredMemberOf, sessionsCompactionLineWords, sessionsFormerMembers,
  sessionsTaskPlacement, sessionsViewLane, withoutLeadingMention
} from "./mainSession";
export {
  SESSIONS_REMOVED_MEMBER_DETAIL, SESSIONS_WORK_STATUS_LABELS, firstTextLine, isMainSessionDelegationRosterCard, isMemberWorking, latestTaskByMember, memberRunningSince,
  openMemberCardMessages, sessionsDelegationSummary, sessionsFormerMemberStatus, sessionsMemberActivity, sessionsMemberDetail, sessionsMemberRows,
  sessionsMemberStatus, sessionsMemberStatusLabel, sessionsMemberTitle, sessionsMembersWaitingForUser, sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel, sessionsMembersWaitingSince, sessionsRunningCount, sessionsTaskEntries, titleTaskByMember,
  sessionsCompactDuration, sessionsTaskDurationMs, sessionsTaskGroupLabel, sessionsTaskReplyLine, sessionsTaskRunningSince, sessionsTaskStatus,
  SESSIONS_REPLIED_SUMMARY, sessionsReplyEntry
} from "./mainSessionView";
// The User's messages a member has not taken yet, by the desktop's rule.
export { isWaitingReply, userQueueOf, waitingMessages, waitingMessagesOfAll } from "./waitingMessages";
// A member's handle in a message, in code and outside it: which `@handle`
// is the member's chip and what stays as written, by the desktop's rule.
export { sessionsMentionPieces } from "./mainSessionView";
// Which message is an Accord launch card: the User's own launch, and the
// main session's (accordLaunchByMainSession), by the desktop's rule.
export { accordLaunchCardForMessage } from "./accordLaunchCard";
// Fork to new chat from the phone: the same reasons the computer refuses a
// member with, its rights as it runs now, and the new chat's main session
// and title as the computer makes them.
export {
  FORK_TO_NEW_CHAT_DETAIL, FORK_TO_NEW_CHAT_LABEL, forkToNewChatReasonFromOffer, forkedChatTitle, forkedMainSessionFor, memberAsItRunsNow
} from "./forkToNewChat";
// What the app wrote (cards, failures, statuses, Activity rows), as a
// sessions-view chat shows it: no handles, a member by its task, the main
// session by nothing; by the desktop's rule.
export { sessionsMentionText, sessionsViewLabel, sessionsViewNames, sessionsViewReplyText, sessionsViewSummaryText, sessionsViewText } from "./sessionsViewText";
// Alert calls in the phone's Settings: the same contact card and logo as
// Add to contacts on the computer.
export {
  ALERT_CALL_CONTACT_FILE_NAME, ALERT_CALL_CONTACT_MIME, ALERT_CALL_CONTACT_PHONE_HINT, ALERT_CALL_LOGO_FILE_NAME, alertCallContactCard
} from "./alertCallContact";
export { ALERT_CALL_CONTACT_PHOTO_PNG_BASE64 } from "./alertCallContactPhoto";
// The bottom of the timeline: replies being written last, the User's
// messages not taken yet under them, a taken one where it was taken.
export { orderTimelineBottom, queuedBeforeReply, timelinePlacedAt, withoutRemovedMessages } from "./timelineBottom";
// A virtual machine's start to confirm: the same words on the phone's card
// as on the computer's (mockups v16 D4).
export {
  MACHINE_REMOVE_DETAIL, MACHINE_REMOVE_OPTION, MACHINE_START_CONFIRM, MACHINE_START_SHORT,
  machineRemoveDescription, machineRemoveTitle, machineStartFacts, machineStartTitle
} from "./machineStartTexts";
export { MACHINE_STARTS_CONFIRM_PATH, MACHINE_STARTS_PATH, MACHINE_STARTS_REMOVE_PATH } from "./machineDiskKey";
