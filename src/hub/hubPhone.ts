import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { AccordRecord, ArtifactFile, ChatAppToolApproval, ChatAttachment, ChatMessage, ChatParticipant, ChatSavedPromptConfig, Conversation, ConversationOpenResult, ConversationSummary, OpenDecisions, OpenSignRequest, PaperOnPage } from "../shared/types";
import { CHAT_DELIVERY_POLICY_OPTIONS, resolveChatDeliveryTargets } from "../shared/chatDeliveryPolicy";
import { matchingChatSavedPrompts } from "../shared/chatSavedPrompts";
import { PHONE_ATTACHMENT_MAX_BYTES } from "../shared/chatAttachments";
import { compactsByHerAnswer } from "../shared/forkToNewChat";
import { COMPACT_COMMAND_DESCRIPTION, GOAL_COMMAND_DESCRIPTION } from "../shared/slashSuggestions";
import { isDeviceEventBlobReference, type DeviceEventBlobReference } from "../shared/deviceEventBlobs";
import type { HubComposerCatalog, HubDevice, HubPhoneDisplay, HubPhoneForkSource, HubPhoneScope } from "../shared/hubProtocol";
import { mainSessionParticipantId } from "../shared/mainSession";
import type { HubCard } from "../shared/hubOps";
import { controlCardFromChoiceMessage, controlCardFromHubCard, type MobileControlCard } from "../shared/mobileControlCards";
import { usedApprovalCard } from "../shared/usedCardView";
import { buildMobileChatList, buildMobileTimelinePage, mobileChatMembers, mobileListedChats } from "../main/services/mobileChatCatalog";
import { timelineEventsFromSnapshot, type MobileChatListItem, type MobileTimelineEvent, type MobileTimelineTurn } from "../main/services/mobileTimeline";
import { TURN_FINISHED_NOTE_ID_PREFIX, TURN_FINISHED_NOTE_REMOVALS_PER_PAGE } from "../shared/turnFinishedNote";
import { answerFiles, type HubApprovalCardPayload } from "../shared/hubCards";
import { chatUserQuestionSet, optionPictures } from "../shared/userQuestions";
import { OPEN_CARDS_MAX } from "../main/services/hubOpsStore";
import type { StorageService } from "../main/services/storage";
import { newestRequests } from "./phoneRequests";
import { liveTimelineEvents, scopeCovers, withAnsweredMessages, withSettledApprovals, type HubProgress, type HubWaker } from "./hubPhoneState";
/**
 * The phone reads the User's chats from her own server: the chat list, a
 * chat's pages and what changed, from the server's copy of every chat, and
 * the cards, live progress, composer catalog, pictures and notices that go
 * with them. The desktop does not have to be awake for any of it. A phone
 * proves itself with its own signature (it is on the roster since it
 * enrolled with the owner's invite) and reads only what its invite allowed.
 */

export const HUB_PHONE_PATHS = new Set([
  "/v1/phone/chats", "/v1/phone/timeline", "/v1/phone/changes", "/v1/phone/progress", "/v1/phone/composer",
  "/v1/phone/attachment", "/v1/phone/avatar", "/v1/phone/notices", "/v1/phone/seen", "/v1/phone/machines", "/v1/phone/wake",
  "/v1/phone/new-chat"
]);

/** An id a phone names in its query (a chat's, a member's): present, of a
 *  sane length, without control characters; undefined otherwise. */
function idParam(query: URLSearchParams, name: string): string | undefined {
  const value = query.get(name) ?? "";
  return value && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined;
}

export const PHONE_ERROR_NO_SCOPE = "phone_scope_missing";
export const PHONE_ERROR_CHAT_NOT_FOUND = "chat_not_found";

/** How long a changes request waits for news before answering empty. */
const CHANGES_WAIT_MAX_MS = 25_000;
/** Conversations whose last change the feed remembers; older news is a reset. */
const FEED_MEMORY = 2_000;
/** Waiting changes requests, all phones together and per device. */
const WAITERS_MAX = 256;
const WAITERS_PER_DEVICE_MAX = 4;
/** The newest messages read for a chat's live progress (its running rows). */
const LIVE_PROGRESS_WINDOW = 40;
/** At most this many live runs of a chat whose message is beyond the newest
 *  ones are read by id for each live poll. */
const LIVE_PROGRESS_FAR_RUNS_MAX = 8;
/** Chats whose newest messages are held between phone requests. */
const OPENED_CACHE_MAX = 4;
/** How long the live poll reuses a chat's settled approvals (it asks every
 *  second or two; a card settled since stands by its time until then). */
const LIVE_SETTLED_CARDS_TTL_MS = 5_000;
/** A body this large or larger is compressed for a phone that accepts it. */
const GZIP_MIN_BYTES = 4_096;

/** Which chats changed on the server, in the order their copy changed. Kept
 *  in memory: a restarted server is a new instance, and a phone that saw the
 *  old one reads everything again. */
export class HubChangeFeed {
  readonly instance = randomUUID();
  private seq = 0;
  private floor = 0;
  private readonly changed = new Map<string, number>();
  private readonly waiters = new Set<() => void>();

  note(conversationId: string): void {
    this.seq += 1;
    this.changed.delete(conversationId);
    this.changed.set(conversationId, this.seq);
    while (this.changed.size > FEED_MEMORY) {
      const [oldestId, oldestSeq] = this.changed.entries().next().value as [string, number];
      this.changed.delete(oldestId);
      this.floor = Math.max(this.floor, oldestSeq);
    }
    for (const wake of [...this.waiters]) wake();
  }

  current(): number {
    return this.seq;
  }

  /** The position of a chat's last change this instance can vouch for: a
   *  chat it no longer remembers may have changed as late as the floor. */
  lastChange(conversationId: string): number {
    return this.changed.get(conversationId) ?? this.floor;
  }

  /** What changed after `after`; a position the feed no longer remembers
   *  (or one from another instance) is a reset. */
  since(after: number): { reset: true } | { reset: false; conversationIds: string[] } {
    if (after < this.floor || after > this.seq) return { reset: true };
    return { reset: false, conversationIds: [...this.changed].filter(([, seq]) => seq > after).map(([id]) => id) };
  }

  /** Resolves when something changes after `after`, the time runs out, or
   *  the caller goes away. */
  wait(after: number, timeoutMs: number, gone: Promise<void>): Promise<void> {
    if (this.seq > after) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();
      this.waiters.add(done);
      void gone.then(done);
    });
  }

  waiting(): number {
    return this.waiters.size;
  }
}

export interface HubPhoneOptions {
  /** The server's copy of every chat, and its own tables. */
  store: StorageService;
  feed: HubChangeFeed;
  /** Cloud machines' names by the desktop's id for them (from the roster). */
  machineNames: () => Promise<Map<string, string>>;
  /** A chat's documents with questions that wait for the User. */
  openDecisions: (conversationId: string) => Promise<OpenDecisions[]>;
  /** The papers she is asked to sign, of one chat or of all. */
  signRequests: (conversationId?: string) => Promise<(OpenSignRequest & { conversationId: string })[]>;
  /** Where its papers stand. */
  papers: (conversationId: string) => Promise<PaperOnPage[]>;
  /** Where its Accords stand. */
  accords: (conversationId: string) => Promise<AccordRecord[]>;
  /** The files of its papers. */
  paperFiles: (conversationId: string) => Promise<ArtifactFile[]>;
  progress: HubProgress;
  waker?: HubWaker;
  log?: (event: string, payload: Record<string, unknown>) => void;
}

type Answer = { status: number; body: unknown };

/** The requests a chat's page carries at most (newestRequests). */
const PHONE_CARDS_MAX = 30;
/** Cards a page carries at most, used ones included (a page's messages and
 *  the approvals asked in them). */
const PHONE_USED_CARDS_MAX = 40;

/** The server's cards as the phone shows them; a choice names its member as
 *  the chat does. */
function phoneCards(cards: HubCard[], conversation: Conversation | undefined, machineNames?: Map<string, string>): MobileControlCard[] {
  const members = mobileChatMembers(conversation);
  const label = (participantId: string) => {
    const member = members.find((item) => item.id === participantId);
    return member ? `@${member.handle.replace(/^@/, "")}` : undefined;
  };
  const participants = Array.isArray(conversation?.metadata?.participants) ? conversation!.metadata.participants as Array<{ id?: unknown; homeMachineId?: unknown }> : [];
  const machineName = (participantId: string) => {
    const home = participants.find((item) => item?.id === participantId)?.homeMachineId;
    return typeof home === "string" && home ? machineNames?.get(home) : undefined;
  };
  return cards.flatMap((card) => {
    const shown = controlCardFromHubCard(card, label, machineName);
    return shown ? [shown] : [];
  });
}
const COMPOSER_TARGET_WINDOW = 200;
/** A phone counts as looking at its app while its wait for news is open, and
 *  this long after it ended (the app asks again at once while it is open). */
const PHONE_ACTIVE_GRACE_MS = 8_000;
/** What every changes answer tells a phone app of 1.11.12-beta.3, which had
 *  Settings → General → Show members’ actions: show them (the switch is gone,
 *  steps always fold into one live line; the User, 2026-11-27). Can go, with
 *  HubPhoneDisplay and the `shown=0` answer, once no paired phone can still
 *  run that app (the phone app updates itself on its next launch). */
const LEGACY_PHONE_DISPLAY: HubPhoneDisplay = Object.freeze({ showMemberActions: true });

export class HubPhoneApi {
  private listCache = new Map<string, { seq: number; chats: MobileChatListItem[] }>();
  private readonly waitersByDevice = new Map<string, number>();
  private readonly lastWaitEndedAt = new Map<string, number>();
  /** Each listed chat's row as last built, kept until that chat changes: a
   *  change rebuilds one row, not a read per chat (and the rows are small,
   *  where the chats behind them are not). */
  private readonly rowCache = new Map<string, { seq: number; updatedAt: string; row: MobileChatListItem }>();
  /** A chat's newest messages as last read, while the chat has not changed:
   *  a phone asks for live progress every second or two and for the
   *  composer on every keystroke, and the hub's copy of a big chat is
   *  megabytes to read each time. */
  private readonly openedCache = new Map<string, { stamp: number; limit: number; opened: ConversationOpenResult }>();
  /** The settled approvals the live poll read last, by chat (withSettledApprovals). */
  private readonly liveSettledCache = new Map<string, { oldest: string; at: number; cards: HubCard[] }>();
  private readonly farMessageCache = new Map<string, { stamp: number; messages: Map<string, ChatMessage | undefined> }>();
  private catalogCache?: { at: number; catalog: HubComposerCatalog | undefined };
  /** Counts catalog publications: a read older than the last one is not cached. */
  private catalogGeneration = 0;

  constructor(private readonly options: HubPhoneOptions) {}

  /** Whether the phone's app is open now (it is not rung then). */
  isActive(deviceId: string, now = Date.now()): boolean {
    if ((this.waitersByDevice.get(deviceId) ?? 0) > 0) return true;
    const ended = this.lastWaitEndedAt.get(deviceId);
    return ended !== undefined && now - ended < PHONE_ACTIVE_GRACE_MS;
  }

  /** The catalog was published again. */
  catalogChanged(): void {
    this.catalogGeneration += 1;
    this.catalogCache = undefined;
    this.listCache.clear();
    this.rowCache.clear();
  }

  /** Answers one phone request; the status is returned for the server's log. */
  async handle(request: IncomingMessage, response: ServerResponse, url: URL, device: HubDevice, body: Buffer): Promise<number> {
    const answer = await this.answer(request, response, url, device, body).catch((error: unknown) => {
      this.options.log?.("hub.phone.error", { path: url.pathname, message: error instanceof Error ? error.message : String(error) });
      return { status: 500, body: { ok: false, error: "The server could not answer." } } satisfies Answer;
    });
    send(request, response, answer);
    return answer.status;
  }

  private async answer(request: IncomingMessage, response: ServerResponse, url: URL, device: HubDevice, body: Buffer): Promise<Answer> {
    const scope = device.scope;
    // A phone the owner listed without saying what it may read reads nothing.
    if (!scope) return { status: 403, body: { ok: false, error: PHONE_ERROR_NO_SCOPE } };
    const post = request.method === "POST";
    if (post !== (url.pathname === "/v1/phone/seen" || url.pathname === "/v1/phone/wake")) {
      return { status: 405, body: { ok: false, error: "method not allowed" } };
    }
    switch (url.pathname) {
      case "/v1/phone/chats":
        return { status: 200, body: { ok: true, type: "mobile.chat-list", chats: await this.chats(scope), generatedAt: new Date().toISOString() } };
      case "/v1/phone/timeline": return this.timeline(scope, url.searchParams);
      case "/v1/phone/changes": return this.changes(scope, device.deviceId, url.searchParams, response);
      case "/v1/phone/progress": return this.liveProgress(scope, url.searchParams);
      case "/v1/phone/composer": return this.composer(scope, url.searchParams);
      case "/v1/phone/new-chat": return this.newChat(scope, url.searchParams);
      case "/v1/phone/attachment": return this.attachment(scope, url.searchParams);
      case "/v1/phone/avatar": return this.avatar(scope, url.searchParams);
      case "/v1/phone/notices": return this.notices(scope, device.deviceId, url.searchParams);
      case "/v1/phone/seen": {
        const parsed = parseBody(body) as { through?: unknown } | undefined;
        const through = Number(parsed?.through);
        if (!Number.isSafeInteger(through) || through < 0) return { status: 400, body: { ok: false, error: "through required" } };
        await this.options.store.hub().setPhoneSeenNotice(device.deviceId, through, new Date().toISOString());
        return { status: 200, body: { ok: true } };
      }
      case "/v1/phone/machines":
        return { status: 200, body: { ok: true, machines: this.options.waker ? await this.options.waker.status() : [] } };
      case "/v1/phone/wake": {
        const parsed = parseBody(body) as { machineId?: unknown } | undefined;
        const machineId = typeof parsed?.machineId === "string" && parsed.machineId.length <= 128 ? parsed.machineId : "";
        if (!machineId || !this.options.waker) return { status: 400, body: { ok: false, error: "machineId required" } };
        const woken = await this.options.waker.wakeNow(machineId);
        return { status: 200, body: { ok: true, started: woken.ok, message: woken.message } };
      }
      default:
        return { status: 404, body: { ok: false, error: "Not found." } };
    }
  }

  private async catalog(): Promise<HubComposerCatalog | undefined> {
    if (this.catalogCache && Date.now() - this.catalogCache.at < 30_000) return this.catalogCache.catalog;
    const generation = this.catalogGeneration;
    const stored = await this.options.store.hub().document("composer-catalog").catch(() => undefined);
    const value = stored?.value as HubComposerCatalog | undefined;
    const catalog = value && value.version === 1 ? value : undefined;
    // A read begun before a new catalog was published does not stand for
    // it: kept, every phone was offered the old catalog for 30 s.
    if (generation === this.catalogGeneration) this.catalogCache = { at: Date.now(), catalog };
    return catalog;
  }

  private async chats(scope: HubPhoneScope): Promise<MobileChatListItem[]> {
    const key = scope.scope === "device" ? "device" : `conversation:${scope.conversationId}`;
    const feed = this.options.feed;
    const seq = feed.current();
    const cached = this.listCache.get(key);
    if (cached && cached.seq === seq) return cached.chats;
    const include = (summary: ConversationSummary) => scopeCovers(scope, summary.id);
    if (this.rowCache.size > 4_000) this.rowCache.clear();
    const summaries = await this.options.store.listConversations();
    const listed = mobileListedChats(summaries, include);
    const stale = new Set(listed.filter((summary) => {
      const row = this.rowCache.get(summary.id);
      return !row || row.updatedAt !== summary.updatedAt || feed.lastChange(summary.id) > row.seq;
    }).map((summary) => summary.id));
    // Rows served this once and not kept (see below).
    const builtUncached = new Map<string, MobileChatListItem>();
    if (stale.size > 0) {
      const machineNames = await this.options.machineNames().catch(() => new Map<string, string>());
      const catalog = await this.catalog();
      // Every card waiting for the User is the server's own (Д9): the list
      // names each chat's whole set, and the phone drops a card it leaves
      // out. A set the read could not hold whole is not stated at all.
      // Mention approvals are not the phone's to show: they never count.
      const open = await this.options.store.hubOps().openCards(undefined, OPEN_CARDS_MAX, { exceptKinds: ["mention"] });
      const whole = open.length < OPEN_CARDS_MAX;
      const byChat = new Map<string, HubCard[]>();
      for (const card of open) {
        if (card.state !== "pending" || !stale.has(card.conversationId)) continue;
        byChat.set(card.conversationId, [...(byChat.get(card.conversationId) ?? []), card]);
      }
      // Chats where a turn is asked for or under way: their turns in
      // progress are read wherever they are in the chat, not only among its
      // newest messages.
      // A row built on a failed read of the turns in progress is served once
      // and not kept: kept, it said a running turn was over until the chat
      // changed again.
      let turnsReadFailed = false;
      const unsettled = new Set<string>();
      const openTurns = await this.options.store.hubOps().runningTurnsByConversation()
        .catch(() => {
          turnsReadFailed = true;
          return new Map<string, Array<{ messageId: string; participantId: string }>>();
        });
      const built = await buildMobileChatList(this.options.store, {
        roleLabels: new Map(Object.entries(catalog?.roles ?? {})),
        machineNames,
        providers: catalog?.newChat?.mainSessionProviders,
        machineStart: catalog?.newChat?.cliStart?.machines,
        pendingCardsFor: (conversationId, conversation) => whole
          ? phoneCards(byChat.get(conversationId) ?? [], conversation, machineNames) : undefined,
        runningFromMessages: true,
        pendingMessagesFor: async (conversationId) => {
          if (!openTurns.has(conversationId)) return undefined;
          try {
            return await this.options.store.listPendingTurnMessages(conversationId, openTurns.get(conversationId) ?? []);
          } catch {
            unsettled.add(conversationId);
            return undefined;
          }
        },
        inCallRequestsFor: async (conversationId, turnMessageIds) => {
          try {
            return await this.options.store.listRequestsAskedInCall(conversationId, turnMessageIds);
          } catch {
            unsettled.add(conversationId);
            return undefined;
          }
        },
        summaries,
        include: (summary: ConversationSummary) => stale.has(summary.id) && include(summary)
      });
      const updatedAt = new Map(listed.map((summary) => [summary.id, summary.updatedAt]));
      // A paper that asks for her signature has no card where no task has it.
      const asks = new Map<string, OpenSignRequest[]>();
      for (const { conversationId, ...request } of await this.options.signRequests()) asks.set(conversationId, [...asks.get(conversationId) ?? [], request]);
      for (const row of built) {
        const signs = asks.get(row.id);
        const served = { ...row, ...(catalog ? {} : { members: row.members?.map((member) => ({ ...member, roleLabel: roleLabelFor(member.roleLabel) })) }), ...(signs ? { signRequests: signs, waitsForUser: true } : {}) };
        if (turnsReadFailed || unsettled.has(row.id)) {
          this.rowCache.delete(row.id);
          builtUncached.set(row.id, served);
          continue;
        }
        this.rowCache.set(row.id, {
          seq,
          updatedAt: updatedAt.get(row.id) ?? row.updatedAt,
          row: served
        });
      }
    }
    const chats = listed.flatMap((summary) => {
      const row = builtUncached.get(summary.id) ?? this.rowCache.get(summary.id)?.row;
      return row ? [row] : [];
    });
    // A list holding a row built on a failed read is not kept either.
    if (builtUncached.size > 0) return chats;
    if (this.listCache.size > 16) this.listCache = new Map();
    this.listCache.set(key, { seq, chats });
    return chats;
  }

  /** One message of a chat as the phone stores it, wherever it is: how the
   *  phone learns that a turn it showed running has ended (its answer is
   *  written where the turn started, which can be far above the newest
   *  page). Not a page: it moves no cursor and states no cards. */
  private async timelineMessage(conversationId: string, messageId: string): Promise<Answer> {
    if (messageId.length > 200 || /[\u0000-\u001f\u007f]/.test(messageId)) {
      return { status: 400, body: { ok: false, error: "messageId invalid" } };
    }
    const opened = await this.openedRecent(conversationId, 1);
    const conversation = opened?.conversation;
    // An archived chat too: a turn the phone showed running there ended
    // with the archive (its page says so, timeline).
    if (!conversation || conversation.kind !== "chat") {
      return { status: 404, body: { ok: false, error: PHONE_ERROR_CHAT_NOT_FOUND } };
    }
    const message = await this.options.store.conversationMessageById(conversationId, messageId);
    return {
      status: 200,
      body: {
        ok: true,
        type: "mobile.timeline.events",
        conversationId,
        message: messageId,
        events: message ? timelineEventsFromSnapshot(await this.phoneChat({ ...conversation, messages: [message] }), 1) : []
      }
    };
  }

  private conversationParam(scope: HubPhoneScope, query: URLSearchParams, name = "conversationId"): string | Answer {
    const conversationId = idParam(query, name);
    if (conversationId === undefined) return { status: 400, body: { ok: false, error: `${name} required` } };
    if (!scopeCovers(scope, conversationId)) return { status: 404, body: { ok: false, error: PHONE_ERROR_CHAT_NOT_FOUND } };
    return conversationId;
  }

  private async timeline(scope: HubPhoneScope, query: URLSearchParams): Promise<Answer> {
    const conversationId = this.conversationParam(scope, query);
    if (typeof conversationId !== "string") return conversationId;
    const messageRaw = query.get("messageId")?.trim() ?? "";
    if (messageRaw) return this.timelineMessage(conversationId, messageRaw);
    const beforeRaw = query.get("beforeMessageId")?.trim() ?? "";
    const before = beforeRaw && beforeRaw.length <= 200 && !/[\u0000-\u001f\u007f]/.test(beforeRaw) ? beforeRaw : undefined;
    const presence = await this.options.store.conversationPresence(conversationId);
    if (!presence || presence.kind !== "chat") return { status: 404, body: { ok: false, error: PHONE_ERROR_CHAT_NOT_FOUND } };
    const page = await buildMobileTimelinePage(this.options.store, conversationId, {
      ...(before ? { beforeMessageId: before } : {}), prepare: (opened) => this.phoneChat(opened)
    });
    const conversation = page.conversation;
    if (!conversation) {
      return { status: 404, body: { ok: false, error: PHONE_ERROR_CHAT_NOT_FOUND } };
    }
    // An archived chat leaves the phone's list, as the desktop's Recents, but
    // its page is still served: a phone that has it open shows the archive
    // and what it stopped, as the desktop does (the User's QA, 2026-11-29).
    const archived = conversation.metadata.archived === true;
    return {
      status: 200,
      body: {
        ok: true,
        type: "mobile.timeline.events",
        conversationId,
        ...(archived ? { archived: true } : {}),
        // The User's messages say where each turn they asked for stands.
        events: await this.withTurns(conversationId, page.events, conversation.messages),
        // The newest page states the chat's cards, as the desktop's did.
        ...(before ? {} : { cards: await this.cards(conversationId, conversation) }),
        // And the turn-finished notes the User took away on any device, so
        // the copy the phone keeps of them goes too.
        ...(before ? {} : { removedNoteIds: await this.options.store.hubOps().recentRemovedIds(
          conversationId, TURN_FINISHED_NOTE_ID_PREFIX, TURN_FINISHED_NOTE_REMOVALS_PER_PAGE) }),
        // How many questions of the chat's documents wait for the User: a
        // document's note says so.
        ...(before ? {} : { openDecisions: await this.options.openDecisions(conversationId), signRequests: await this.options.signRequests(conversationId), papers: await this.options.papers(conversationId) }),
        // Where each Accord stands, also one whose lines are above this page.
        ...(before ? {} : { accords: await this.options.accords(conversationId) }),
        page: {
          hasMoreBefore: page.hasMoreBefore,
          ...(page.beforeMessageId ? { beforeMessageId: page.beforeMessageId } : {}),
          ...(before ? { earlier: true } : {})
        }
      }
    };
  }

  /** These messages of a chat with what the server alone can add for the
   *  phone: the approvals it keeps, and what each reply answers. */
  private async phoneChat(conversation: Conversation, options: { live?: boolean; withoutApprovals?: boolean } = {}): Promise<Conversation> {
    const chat = options.withoutApprovals ? conversation : await this.withSettledApprovals(conversation, options);
    return withAnsweredMessages(chat, (ids) => this.farMessages(conversation.id, ids));
  }

  /** The chat with the approvals settled on the server since its oldest
   *  message (withSettledApprovals): its used cards, and the answered cards
   *  each turn shows where it asked them. */
  private async withSettledApprovals(conversation: Conversation, options: { live?: boolean } = {}): Promise<Conversation> {
    const oldest = conversation.messages[0]?.createdAt;
    if (!oldest) return conversation;
    const now = Date.now();
    const kept = options.live ? this.liveSettledCache.get(conversation.id) : undefined;
    if (kept && kept.oldest === oldest && now - kept.at < LIVE_SETTLED_CARDS_TTL_MS) return withSettledApprovals(conversation, kept.cards);
    const cards = await this.options.store.hubOps().settledApprovalCards(conversation.id, oldest, PHONE_USED_CARDS_MAX);
    if (options.live) {
      this.liveSettledCache.delete(conversation.id);
      this.liveSettledCache.set(conversation.id, { oldest, at: now, cards });
      while (this.liveSettledCache.size > OPENED_CACHE_MAX) this.liveSettledCache.delete(this.liveSettledCache.keys().next().value!);
    }
    return withSettledApprovals(conversation, cards);
  }

  /** A chat's cards: the cards on the server not settled yet (waiting for
   *  the User, or answered and waiting for the member's device), and the used
   *  cards of the page's messages: the choices they asked that were answered
   *  (the record under each message) and the approvals that leave a line
   *  (usedApprovalCard), each opened as on the desktop. Only the server's
   *  card says a card still waits. */
  private async cards(conversationId: string, conversation: Conversation): Promise<MobileControlCard[]> {
    const used = new Map<string, MobileControlCard>();
    for (const message of conversation.messages) {
      const card = controlCardFromChoiceMessage(conversationId, message);
      if (card && card.status !== "pending") used.set(card.id, card);
    }
    // An approval's final state is the outcome its device settled it with
    // (hubCardOutcomeFrom), put in the page's chat (withSettledApprovals).
    const approvals = conversation.metadata.pendingAppToolApprovals;
    for (const approval of Array.isArray(approvals) ? approvals as ChatAppToolApproval[] : []) {
      const card = usedApprovalCard({ ...approval, conversationId }, conversation.messages);
      if (card) used.set(card.id, card);
    }
    // A machine member's roster change the computer has made (it says so in
    // the chat) waits for nothing more, even while that machine, which
    // settles its card, is stopped.
    const made = new Set(conversation.messages.flatMap((message) =>
      message.role === "system" && typeof message.metadata?.rosterChange?.approvalId === "string" ? [message.metadata.rosterChange.approvalId] : []));
    // The newest the phone shows (it shows no mention approvals): many old
    // cards waiting in a chat never hide a new one.
    const open = (await this.options.store.hubOps().openCards(conversationId, OPEN_CARDS_MAX, { newestFirst: true, exceptKinds: ["mention"] }))
      .filter((card) => !(card.state === "answered" && card.cardKind === "roster" && made.has(card.cardId)));
    const machineNames = await this.options.machineNames().catch(() => new Map<string, string>());
    const { cards: asking, requests } = newestRequests(phoneCards(open, conversation, machineNames), PHONE_CARDS_MAX);
    for (const card of asking) used.delete(card.id);
    // Used cards never push out one that still waits: they fill what is left.
    const newestUsed = [...used.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .slice(-Math.max(0, PHONE_USED_CARDS_MAX - requests));
    return [...newestUsed, ...asking].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  /** Each of the User's messages with the turns it asked for, as the server
   *  holds them: a member's waiting row goes once its own device took one.
   *  A message that asked none says so (an empty list): nobody is waited for. */
  private async withTurns(conversationId: string, events: MobileTimelineEvent[], messages: ChatMessage[]): Promise<MobileTimelineEvent[]> {
    const asked = new Set(messages.filter((message) => message.role === "user").map((message) => message.id));
    if (asked.size === 0) return events;
    const byMessage = new Map<string, MobileTimelineTurn[]>();
    for (const turn of await this.options.store.hubOps().turnsFor(conversationId, [...asked])) {
      byMessage.set(turn.messageId, [...(byMessage.get(turn.messageId) ?? []), { participantId: turn.participantId, runId: turn.runId, state: turn.state }]);
    }
    return events.map((event) => event.role === "you" && event.messageId && asked.has(event.messageId)
      ? { ...event, turns: byMessage.get(event.messageId) ?? [] } : event);
  }

  /** Messages of a chat by id for the live poll, read again only once the
   *  chat changed: the poll runs every second or two for as long as a turn
   *  goes, and these messages change only when the chat does. */
  private async farMessages(conversationId: string, messageIds: string[]): Promise<ChatMessage[]> {
    if (messageIds.length === 0) return [];
    const stamp = this.options.feed.lastChange(conversationId);
    let cached = this.farMessageCache.get(conversationId);
    if (!cached || cached.stamp !== stamp) {
      cached = { stamp, messages: new Map() };
      this.farMessageCache.delete(conversationId);
      this.farMessageCache.set(conversationId, cached);
      while (this.farMessageCache.size > OPENED_CACHE_MAX) this.farMessageCache.delete(this.farMessageCache.keys().next().value!);
    }
    const found: ChatMessage[] = [];
    for (const messageId of messageIds) {
      if (!cached.messages.has(messageId)) {
        cached.messages.set(messageId, await this.options.store.conversationMessageById(conversationId, messageId).catch(() => undefined));
      }
      const message = cached.messages.get(messageId);
      if (message) found.push(message);
    }
    return found;
  }

  /** A chat's newest `limit` messages, read again only once it changed. */
  private async openedRecent(conversationId: string, limit: number): Promise<ConversationOpenResult | undefined> {
    const stamp = this.options.feed.lastChange(conversationId);
    const cached = this.openedCache.get(conversationId);
    if (cached && cached.stamp === stamp && cached.limit >= limit) {
      this.openedCache.delete(conversationId);
      this.openedCache.set(conversationId, cached);
      return cached.opened;
    }
    const opened = await this.options.store.openConversation(conversationId, Math.max(limit, cached?.limit ?? 0));
    if (!opened) return undefined;
    this.openedCache.delete(conversationId);
    this.openedCache.set(conversationId, { stamp, limit: Math.max(limit, cached?.limit ?? 0), opened });
    while (this.openedCache.size > OPENED_CACHE_MAX) this.openedCache.delete(this.openedCache.keys().next().value!);
    return opened;
  }

  private async liveProgress(scope: HubPhoneScope, query: URLSearchParams): Promise<Answer> {
    const conversationId = this.conversationParam(scope, query);
    if (typeof conversationId !== "string") return conversationId;
    const opened = await this.openedRecent(conversationId, LIVE_PROGRESS_WINDOW);
    if (!opened || opened.conversation.kind !== "chat") return { status: 404, body: { ok: false, error: PHONE_ERROR_CHAT_NOT_FOUND } };
    const runs = this.options.progress.forConversation(conversationId);
    // A long turn's message can be far above the newest messages: its live
    // text still has to reach the phone, so the message of each run with
    // live progress is read by id when the newest messages do not hold it.
    const held = new Set(opened.conversation.messages.map((message) => message.id));
    // Newest runs first (the progress map keeps the last updated last).
    const missing = [...new Set([...runs].reverse().map((run) => run.agentProgress?.messageId)
      .filter((id): id is string => typeof id === "string" && Boolean(id) && !held.has(id)))].slice(0, LIVE_PROGRESS_FAR_RUNS_MAX);
    const far = await this.farMessages(conversationId, missing);
    const conversation = far.length > 0 ? { ...opened.conversation, messages: [...far, ...opened.conversation.messages] } : opened.conversation;
    const events = liveTimelineEvents(await this.phoneChat(conversation, { live: true, withoutApprovals: runs.length === 0 }), runs);
    return { status: 200, body: { ok: true, type: "mobile.timeline.events", conversationId, events, live: true } };
  }

  /** What the phone's New chat offers, as the computer published it. A
   *  phone paired for one chat starts no other. With `forkOf` and
   *  `participantId` (Fork to new chat), the member and its chat too. */
  private async newChat(scope: HubPhoneScope, query: URLSearchParams): Promise<Answer> {
    if (scope.scope !== "device") {
      return { status: 200, body: { ok: true, type: "mobile.new-chat", unavailable: "This phone was paired for one chat, so it does not start new ones." } };
    }
    let fork: HubPhoneForkSource | undefined;
    if (query.has("forkOf")) {
      const source = await this.forkSource(scope, query);
      if (!("conversationId" in source)) return source;
      fork = source;
    }
    const catalog = await this.catalog();
    const options = catalog?.newChat;
    if (!options) {
      return { status: 200, body: { ok: true, type: "mobile.new-chat", unavailable: "Your computer has not told your server about its projects and members yet. Open AccordAgents on your computer, or update it.",
        ...(fork ? { fork } : {}) } };
    }
    // The names the panel shows: each role's, and each machine's a member runs on.
    const machines = await this.options.machineNames().catch(() => new Map<string, string>());
    return { status: 200, body: { ok: true, type: "mobile.new-chat", options, roles: catalog.roles, machines: Object.fromEntries(machines), ...(fork ? { fork } : {}) } };
  }

  /** The member a phone forks to a new chat, and its chat, as the server
   *  holds them: the member and the chat's main session (not the rest of
   *  the chat), and whether the member ever answered there. */
  private async forkSource(scope: HubPhoneScope, query: URLSearchParams): Promise<HubPhoneForkSource | Answer> {
    // Only a phone paired for every chat gets here (newChat); the chat is
    // still checked against its pairing, as every read of a chat is.
    const forkOf = this.conversationParam(scope, query, "forkOf");
    if (typeof forkOf !== "string") return forkOf;
    const participantId = idParam(query, "participantId");
    if (participantId === undefined) return { status: 400, body: { ok: false, error: "participantId required" } };
    const opened = await this.openedRecent(forkOf, 1);
    const conversation = opened?.conversation;
    if (!conversation || conversation.kind !== "chat" || conversation.metadata.archived === true) {
      return { status: 404, body: { ok: false, error: PHONE_ERROR_CHAT_NOT_FOUND } };
    }
    const members = mobileChatMembers(conversation);
    const mainId = mainSessionParticipantId(conversation.metadata);
    // A session a move hands over is the device's business, and can be large.
    const shown = (participant: ChatParticipant | undefined): ChatParticipant | undefined => {
      if (!participant) return undefined;
      const { sessionHandoff: _handoff, ...rest } = participant;
      return rest;
    };
    const member = shown(members.find((participant) => participant.id === participantId));
    const mainSession = mainId && mainId !== participantId ? shown(members.find((participant) => participant.id === mainId)) : undefined;
    const seen = member ? await this.options.store.conversationLastTurnEnd(forkOf, participantId) : undefined;
    return {
      conversationId: forkOf,
      title: conversation.title,
      ...(conversation.repoPath ? { repoPath: conversation.repoPath } : {}),
      ...(member ? { member } : {}),
      ...(mainSession ? { mainSession } : {}),
      ...(member && compactsByHerAnswer(conversation.metadata.pendingAppToolApprovals, member) ? { herCompactionAnswer: true as const } : {}),
      // A read that fails is the server's error, not a member that never ran.
      answered: member ? await this.options.store.conversationParticipantAnswered(forkOf, participantId) : false,
      // What the User sees of it now: the copy ends with that turn.
      ...(seen ? { seen } : {})
    };
  }

  /** What the composer offers after `/`, as the desktop's composer would for
   *  the same draft, from the catalog the owner desktop published. */
  private async composer(scope: HubPhoneScope, query: URLSearchParams): Promise<Answer> {
    const conversationId = this.conversationParam(scope, query);
    if (typeof conversationId !== "string") return conversationId;
    const text = (query.get("query") ?? "").slice(0, 200);
    const content = (query.get("content") ?? "").slice(0, 4_000);
    const catalog = await this.catalog();
    const opened = await this.openedRecent(conversationId, COMPOSER_TARGET_WINDOW);
    const conversation = opened?.conversation;
    const empty = { ok: true, type: "mobile.composer", conversationId, query: text, commands: [], prompts: [], skills: [] };
    if (!conversation || conversation.kind !== "chat") return { status: 200, body: empty };
    const participants = mobileChatMembers(conversation) as ChatParticipant[];
    const target = resolveChatDeliveryTargets({ conversation, participants, content, options: CHAT_DELIVERY_POLICY_OPTIONS });
    const clear = target.targets.length > 0 && target.unknownHandles.length === 0;
    const needle = text.trim().toLowerCase();
    const commands = clear && target.targets.length === 1 ? [
      ...("compact".startsWith(needle) ? [{ id: "compact", label: "/compact", description: COMPACT_COMMAND_DESCRIPTION }] : []),
      ...("goal".startsWith(needle) ? [{ id: "goal", label: "/goal", description: GOAL_COMMAND_DESCRIPTION }] : [])
    ] : [];
    if (!catalog) {
      return { status: 200, body: { ...empty, commands, catalogMissing: true } };
    }
    const prompts = matchingChatSavedPrompts(catalog.prompts.map((prompt) => ({ ...prompt, version: 1, updatedAt: catalog.publishedAt })) as ChatSavedPromptConfig[], text, { includeBody: false })
      .slice(0, 8)
      .map((prompt) => ({ id: prompt.id, label: prompt.label, trigger: prompt.trigger, body: prompt.body }));
    const kinds = new Set(target.targets.map((participant) => participant.kind));
    const skills = catalog.skills
      .filter((skill) => skill.capabilityState === "invocable")
      .filter((skill) => kinds.size === 0 || skill.providerKinds.some((kind) => kinds.has(kind)))
      .filter((skill) => !needle || skill.frontmatterName.toLowerCase().includes(needle) || (skill.description ?? "").toLowerCase().includes(needle))
      .sort((left, right) => skillRank(left.frontmatterName, needle) - skillRank(right.frontmatterName, needle) || left.frontmatterName.localeCompare(right.frontmatterName))
      .slice(0, 8)
      .map(({ providerKinds: _providerKinds, ...mention }) => mention);
    return { status: 200, body: { ...empty, commands, prompts, skills } };
  }

  private async blobBase64(reference: DeviceEventBlobReference): Promise<string | undefined> {
    if (reference.byteLength > PHONE_ATTACHMENT_MAX_BYTES) return undefined;
    const blobs = this.options.store.deviceEventBlobs();
    const parts: Buffer[] = [];
    for (let index = 0; index < reference.fragments; index += 1) {
      const fragment = await blobs.fragment(reference, index).catch(() => undefined);
      if (!fragment) return undefined;
      parts.push(Buffer.from(fragment.bytesBase64, "base64"));
    }
    return Buffer.concat(parts).toString("base64");
  }

  /** A file of a message, or without `messageId` of a paper or a card of the chat, from
   *  the body the device that added it put on the server. */
  private async attachment(scope: HubPhoneScope, query: URLSearchParams): Promise<Answer> {
    const conversationId = this.conversationParam(scope, query);
    if (typeof conversationId !== "string") return conversationId;
    const attachmentId = query.get("attachmentId") ?? "";
    const messageId = query.get("messageId") ?? "";
    const base = { ok: true, type: "mobile.attachment", conversationId, attachmentId };
    if (!attachmentId || attachmentId.length > 200 || messageId.length > 256) return { status: 400, body: { ok: false, error: "attachmentId required" } };
    const files = messageId ? await this.messageFiles(conversationId, messageId) : await this.options.paperFiles(conversationId);
    const record: Partial<ChatAttachment> | null | undefined = files.find((item) => item?.id === attachmentId) ??
      (messageId ? undefined : await this.cardFile(conversationId, attachmentId));
    if (!record) return { status: 200, body: { ...base, reason: "unavailable" } };
    if (typeof record.sizeBytes === "number" && record.sizeBytes > PHONE_ATTACHMENT_MAX_BYTES) return { status: 200, body: { ...base, reason: "too-large" } };
    if (!isDeviceEventBlobReference(record.hubBlob)) {
      if (record.sizeBytes === 0) {
        return { status: 200, body: { ...base, filename: record.filename, mimeType: record.mimeType, dataBase64: "" } };
      }
      return { status: 200, body: { ...base, reason: "unavailable" } };
    }
    const dataBase64 = await this.blobBase64(record.hubBlob);
    return { status: 200, body: dataBase64 !== undefined ? { ...base, filename: record.filename, mimeType: record.mimeType, dataBase64 } : { ...base, reason: "unavailable" } };
  }

  private async cardFile(conversationId: string, attachmentId: string): Promise<ChatAttachment | undefined> {
    const cards = await this.options.store.hubOps().cardsWithFile(conversationId, attachmentId);
    return cards.flatMap(({ card, answer }) => [...optionPictures(chatUserQuestionSet((card as Partial<HubApprovalCardPayload>).approval?.request)?.questions), ...answerFiles(answer)]).find(({ id }) => id === attachmentId);
  }

  private async messageFiles(conversationId: string, messageId: string): Promise<Array<ChatAttachment | null>> {
    const page = await this.options.store.listConversationMessages({ conversationId, aroundMessageId: messageId, limit: 1 }).catch(() => undefined);
    const { imageAttachments, fileAttachments } = page?.messages.find((item) => item.id === messageId)?.metadata ?? {};
    return [imageAttachments, fileAttachments].flatMap((list) => (Array.isArray(list) ? list : []));
  }

  private async avatar(scope: HubPhoneScope, query: URLSearchParams): Promise<Answer> {
    const conversationId = this.conversationParam(scope, query);
    if (typeof conversationId !== "string") return conversationId;
    const avatarId = query.get("avatarId") ?? "";
    const base = { ok: true, type: "mobile.avatar", conversationId, avatarId };
    const entry = (await this.catalog())?.avatars?.[avatarId];
    if (!entry || !isDeviceEventBlobReference(entry.blob)) return { status: 200, body: { ...base, reason: "unavailable" } };
    const dataBase64 = await this.blobBase64(entry.blob);
    return { status: 200, body: dataBase64 ? { ...base, mimeType: entry.mimeType, dataBase64 } : { ...base, reason: "unavailable" } };
  }

  /** What a phone is rung for, after the notices it has seen. */
  private async notices(scope: HubPhoneScope, deviceId: string, query: URLSearchParams): Promise<Answer> {
    const hub = this.options.store.hub();
    // From where the phone has seen, unless it names a place of its own.
    const afterRaw = query.has("after") ? Number(query.get("after")) : NaN;
    const after = Number.isSafeInteger(afterRaw) && afterRaw >= 0 ? afterRaw : await hub.phoneSeenNotice(deviceId);
    const notices = (await hub.notices(after, 50)).filter((notice) => scopeCovers(scope, notice.conversationId));
    return { status: 200, body: { ok: true, notices, head: await hub.noticeHead(), seen: await hub.phoneSeenNotice(deviceId) } };
  }

  private async changes(scope: HubPhoneScope, deviceId: string, query: URLSearchParams, response: ServerResponse): Promise<Answer> {
    const feed = this.options.feed;
    const instance = query.get("instance") ?? "";
    const after = Number(query.get("after") ?? "");
    const waitMs = Math.max(0, Math.min(CHANGES_WAIT_MAX_MS, Number(query.get("waitMs") ?? CHANGES_WAIT_MAX_MS) || 0));
    // A phone app of 1.11.12-beta.3 hides members' steps while the last
    // answer it had said so (HubPhoneDisplay): every answer says to show
    // them, and one that still hides them ("shown=0") is answered at once.
    const display = LEGACY_PHONE_DISPLAY;
    const reset = () => ({ status: 200, body: { ok: true, instance: feed.instance, seq: feed.current(), reset: true, display } });
    const behind = query.get("shown") === "0";
    if (instance !== feed.instance || !Number.isSafeInteger(after) || after < 0) return reset();
    const mine = (ids: string[]) => ids.filter((id) => scopeCovers(scope, id));
    let news = feed.since(after);
    if (news.reset) return reset();
    let conversationIds = mine(news.conversationIds);
    if (conversationIds.length === 0 && waitMs > 0 && !behind) {
      const waiting = this.waitersByDevice.get(deviceId) ?? 0;
      // Too many waiting: answered at once, and told when to ask again.
      if (feed.waiting() >= WAITERS_MAX || waiting >= WAITERS_PER_DEVICE_MAX) {
        return { status: 200, body: { ok: true, instance: feed.instance, seq: after, conversationIds: [], retryAfterMs: 5_000, display } };
      }
      this.waitersByDevice.set(deviceId, waiting + 1);
      try {
        // The phone hanging up (an unfinished answer's close) ends the wait.
        let goneNow = false;
        const gone = new Promise<void>((resolve) => response.once("close", () => { goneNow = true; resolve(); }));
        const deadline = Date.now() + waitMs;
        let seen = after;
        // Another chat's change is no news to a pairing for one chat (and
        // must not tell it when the User is busy elsewhere): it waits on.
        while (!goneNow && conversationIds.length === 0 && Date.now() < deadline) {
          await feed.wait(seen, deadline - Date.now(), gone);
          news = feed.since(after);
          if (news.reset) return reset();
          conversationIds = mine(news.conversationIds);
          seen = feed.current();
        }
      } finally {
        const left = (this.waitersByDevice.get(deviceId) ?? 1) - 1;
        if (left > 0) this.waitersByDevice.set(deviceId, left);
        else this.waitersByDevice.delete(deviceId);
        this.lastWaitEndedAt.set(deviceId, Date.now());
        if (this.lastWaitEndedAt.size > 1_000) this.lastWaitEndedAt.clear();
      }
    }
    return { status: 200, body: { ok: true, instance: feed.instance, seq: feed.current(), conversationIds, display } };
  }
}

function skillRank(name: string, needle: string): number {
  const lower = name.toLowerCase();
  if (!needle) return 0;
  if (lower === needle) return 0;
  if (lower.startsWith(needle)) return 1;
  return lower.includes(needle) ? 2 : 3;
}

function parseBody(body: Buffer): unknown {
  try {
    return body.length ? JSON.parse(body.toString("utf8")) : undefined;
  } catch {
    return undefined;
  }
}

/** The server does not hold the desktop's role settings: a built-in role
 *  reads as the desktop names it, any other as a plain member. */
function roleLabelFor(roleConfigId: string): string {
  return BUILT_IN_ROLE_LABELS[roleConfigId] ?? "Member";
}

/** The desktop's built-in roles as Settings names them (settings.ts keeps
 *  the roles themselves); a role the User made shows as a plain member. */
const BUILT_IN_ROLE_LABELS: Record<string, string> = {
  "administrator": "Chat Assistant",
  "generic-participant": "Generic Member",
  "synthesizer": "Synthesizer",
  "arbiter": "Arbiter",
  "software-engineer": "Software Engineer",
  "product-strategist": "Product Strategist",
  "brand-strategist": "Brand Strategist",
  "naming-consultant": "Naming Consultant",
  "product-marketer": "Product Marketer",
  "ux-content-strategist": "UX Content Strategist",
  "trademark-attorney": "Trademark Attorney",
  "domain-seo-specialist": "Domain & SEO Specialist",
  "engineering-manager": "Engineering Manager",
  "product-designer": "Product Designer",
  "devex-reviewer": "Developer Experience Reviewer",
  "debugger": "Debugger",
  "qa-lead": "QA Lead",
  "security-reviewer": "Security Reviewer",
  "release-engineer": "Release Engineer",
  "code-reviewer": "Code Reviewer",
  "workflow-manager": "Workflow Manager"
};

function send(request: IncomingMessage, response: ServerResponse, answer: Answer): void {
  if (response.headersSent) return;
  const text = JSON.stringify(answer.body);
  const accepts = String(request.headers["accept-encoding"] ?? "");
  const headers: Record<string, string | number> = { "content-type": "application/json", "cache-control": "no-store", vary: "accept-encoding" };
  if (text.length >= GZIP_MIN_BYTES && /\bgzip\b/.test(accepts)) {
    const compressed = gzipSync(text);
    response.writeHead(answer.status, { ...headers, "content-encoding": "gzip", "content-length": compressed.length });
    response.end(compressed);
    return;
  }
  response.writeHead(answer.status, { ...headers, "content-length": Buffer.byteLength(text) });
  response.end(text);
}
