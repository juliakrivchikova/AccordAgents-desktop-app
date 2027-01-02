import type { HubArtifactResponse, HubArtifactRevisionResponse, HubArtifactsResponse } from "../shared/hubArtifactAnswers";
import type { HubDevice } from "../shared/hubProtocol";
import type { HubChatPage, HubCard, HubChatsResponse, HubFeedResponse, HubOpsResponse, HubTurn } from "../shared/hubOps";
import type { ChatMessage, Conversation } from "../shared/types";
import type { HubOpApplied } from "./hubOps/types";
import type { TaskCardsChange } from "./hubOps/serverCards";
import type { ServerChatStart } from "./hubOps/serverChats";
import { HubArtifacts } from "./hubArtifacts";
import type { StorageService } from "../main/services/storage";
import { PaperViews } from "./paperViews";
import { createHubOpsModules, type HubOpsModules } from "./hubOps/modules";

export { SERVER_MESSAGE_KEYS, HUB_SERVER_WRITER, HUB_MEMBER_RULES_DOCUMENT } from "./hubOps/constants";
export { type HubOpApplied, HubOpsRequestError } from "./hubOps/types";
export { homeDeviceId } from "./hubOps/chatRecords";

/**
 * The server as the owner of every chat (Д1). Applies devices' operations one
 * at a time, in the order they arrive, by rules that are the same for every
 * device (Д2), and keeps what it accepted as the feed every device reads.
 */
export class HubOps {
  private readonly modules: HubOpsModules;

  readonly artifacts: HubArtifacts;
  /** What the User has of papers on her screens now. */
  readonly paperViews: PaperViews;
  private readonly editedListeners = new Set<(artifactId: string) => void>();

  constructor(
    storage: StorageService,
    log: (event: string, payload: Record<string, unknown>) => void = () => undefined,
    now: () => Date = () => new Date()
  ) {
    this.paperViews = new PaperViews((artifactId) => { for (const listener of this.editedListeners) listener(artifactId); });
    this.artifacts = new HubArtifacts(storage, log, now, { chat: (conversationId) => this.chat(conversationId), viewOf: (artifactId) => this.paperViews.of(artifactId) });
    this.modules = createHubOpsModules({ storage, log, now, artifacts: this.artifacts });
  }

  memberRulesChanged(): void {
    this.modules.memberRules.memberRulesChanged();
  }

  onApplied(listener: (applied: HubOpApplied) => void): void {
    this.modules.feed.onApplied(listener);
  }

  /** The User stopped editing a paper, on every device. */
  onPaperEdited(listener: (artifactId: string) => void): void {
    this.editedListeners.add(listener);
  }

  /** These members were told that she is done with the Draft. */
  takeRefused(artifactId: string, told: readonly string[]): Promise<void> {
    return this.modules.operations.betweenOperations(async () => {
      const refused = (await this.artifacts.store.getById(artifactId))?.paper?.refused ?? [];
      await this.artifacts.store.setRefused(artifactId, refused.filter((member) => !told.includes(member)));
    });
  }

  head(): Promise<number> {
    return this.modules.feed.head();
  }

  /** Applies a device's operations in order and answers each one. */
  apply(device: HubDevice, raw: unknown): Promise<HubOpsResponse> {
    return this.modules.operations.apply(device, raw);
  }

  /**
   * A message the server writes itself: an urgent alert's card, created or
   * changed as the alert moves on (with no device online). Placed in the
   * same order as devices' operations and fed to every device; only an
   * alert card, and only one the server wrote, can be changed this way.
   */
  writeServerMessage(conversationId: string, message: ChatMessage): Promise<{ seq: number } | { refused: string }> {
    return this.modules.operations.writeServerMessage(conversationId, message);
  }

  /** A task's notice or a message from another chat, written into a member's
   *  chat with the turn that wakes it there (Operations.writeServerNotice). */
  writeServerNotice(conversationId: string, message: ChatMessage, participantId: string): Promise<{ seq: number } | { refused: string }> {
    return this.modules.operations.writeServerNotice(conversationId, message, participantId);
  }

  /** A chat a main session starts, made by the server (ServerChats.start). */
  startServerChat(device: HubDevice, asked: ServerChatStart): Promise<{ seq: number } | { refused: string }> {
    return this.modules.operations.startServerChat(device, asked);
  }

  /** Cards that block a task, raised or closed with the task's own change
   *  (ServerCards.change). */
  changeTaskCards(conversationId: string, change: TaskCardsChange): Promise<{ seq?: number } | { refused: string }> {
    return this.modules.operations.changeTaskCards(conversationId, change);
  }

  /** The server's copy of a chat; none when it has none. */
  chat(conversationId: string): Promise<Conversation | undefined> {
    return this.modules.chatCache.load(conversationId);
  }

  /** A card the server raised, by its id. */
  taskCard(cardId: string): Promise<HubCard | undefined> {
    return this.modules.serverCards.card(cardId);
  }

  /** The cards the server raised that still wait (in one chat, or all). */
  openTaskCards(conversationId?: string): Promise<HubCard[]> {
    return this.modules.serverCards.openCards(conversationId);
  }

  /** Cards not settled yet. */
  openCards(conversationId?: string): Promise<HubCard[]> {
    return this.modules.cards.openCards(conversationId);
  }

  /** Turns asked of this device's members that nobody took yet: what a
   *  computer or machine runs after it was off. */
  waitingTurns(device: HubDevice): Promise<HubTurn[]> {
    return this.modules.turns.waitingTurns(device);
  }

  /** Turns this device took and never finished: what it closes after it
   *  stopped or restarted in the middle of them. */
  claimedTurns(device: HubDevice): Promise<HubTurn[]> {
    return this.modules.turns.claimedTurns(device);
  }

  // --- reading -------------------------------------------------------------

  /** What was accepted after `after`, waiting up to `waitMs` for something
   *  new. `gone` when the feed no longer holds what comes right after it.
   *  `withPapers`: the device takes what the papers it names are now with it. */
  async feed(after: number, waitMs: number, closed?: Promise<void>, deviceId?: string, withPapers = false): Promise<HubFeedResponse | { gone: true; head: number }> {
    const page = await this.modules.feed.feed(after, waitMs, closed, deviceId);
    const papers = withPapers && !("gone" in page) && !page.more ? await this.modules.paperUpdates.of(page.entries) : [];
    return papers.length ? { ...page, papers } : page;
  }

  /** A chat's documents, as one consistent reading (between operations). */
  artifactStates(conversationId: string): Promise<HubArtifactsResponse> {
    return this.modules.artifactViews.artifactStates(conversationId);
  }

  /** One document whole, without revision bodies; none when the server has
   *  no such document. */
  artifactState(artifactId: string): Promise<HubArtifactResponse> {
    return this.modules.artifactViews.artifactState(artifactId);
  }

  /** One revision's body; none when the server has no such revision. */
  artifactRevision(artifactId: string, versionEventId: string): Promise<HubArtifactRevisionResponse> {
    return this.modules.artifactViews.artifactRevision(artifactId, versionEventId);
  }

  chats(): Promise<HubChatsResponse> {
    return this.modules.chatPages.chats();
  }

  chatPage(conversationId: string, before?: string): Promise<HubChatPage> {
    return this.modules.chatPages.chatPage(conversationId, before);
  }

  /** Feed readers waiting now (the server's status). */
  waiting(): number {
    return this.modules.feed.waiting();
  }
}
