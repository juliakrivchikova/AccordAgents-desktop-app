import type { Chat } from "../protocol/chats";
import type { PieceViews } from "../../shared/foldedPieces";
import type { HubPhoneScope } from "../../shared/hubProtocol";
import type { LiveAnswers } from "../data/live";

/** The server this phone is paired with, under the name and in the shape every version of the app has used. */
export interface Pairing {
  hubUrl: string;
  hubId: string;
  deviceId: string;
  scope: HubPhoneScope;
  pairedAt: string;
  protocol: number;
}

/** The passkey the phone's system asks her for (data/presence.ts); `misses`: how often in a row nothing came of asking. */
export interface KeptPasskey {
  id: string;
  misses: number;
}

/** What the version of the app before this one reads beside the queue. This one only writes it (data/way-back.ts). */
export interface WayBackMarks {
  /** The answer she gave to each card. */
  answeredCards: Record<string, { at: string; eventId: string; operationId: string; outcome?: string }>;
  /** The chats started here that no list of the server has named yet, as the list shows them. */
  startedChats: ReadonlyArray<Chat & { startedHere: true; deviceId: string }>;
  ownChats: readonly string[];
}

/** What the page keeps in localStorage. The names are the ones on phones today: a way back finds its marks. */
interface LocalValues extends WayBackMarks {
  pairing: Pairing;
  chatList: readonly Chat[];
  /** When the server was asked for that list, by this phone's clock. */
  chatListAt: string;
  unread: readonly string[];
  /** The words of the answers that were being written when she left the app. */
  live: LiveAnswers;
  sendLogSeenAt: string;
  foldedGroups: readonly string[];
  accordDock: Record<string, unknown>;
  /** How she left the approved text of her papers, by its lock. */
  lockedPieces: PieceViews;
  passkey: KeptPasskey;
  /** A pairing through her computer's relay, which phones had before they were paired with a server. */
  relayPairing: unknown;
  relayCursor: unknown;
  /** That pairing was taken off this phone, and it has not been paired since. */
  pairedTheOldWay: "1";
}

const NAMES: Record<keyof LocalValues, string> = {
  pairing: "accordagents.mobile.hub.v1",
  chatList: "accordagents.mobile.chatList.v1",
  chatListAt: "accordagents.mobile.chatListAt.v1",
  unread: "accordagents.mobile.unreadConversationIds.v1",
  live: "accordagents.mobile.live.v1",
  sendLogSeenAt: "accordagents.mobile.sendLogSeenAt.v1",
  foldedGroups: "accordagents.mobile.collapsedChatGroups.v1",
  accordDock: "accordagents.accordDock.v1",
  lockedPieces: "accordagents.mobile.lockedPieces.v1",
  passkey: "accordagents.mobile.passkey.v1",
  answeredCards: "accordagents.mobile.controlCardSent.v1",
  startedChats: "accordagents.mobile.startedChats.v1",
  ownChats: "accordagents.mobile.ownChats.v1",
  relayPairing: "accordagents.mobile.pairing.v1",
  relayCursor: "accordagents.mobile.mailboxCursor.v1",
  pairedTheOldWay: "accordagents.mobile.oldPairingCleared.v1"
};

const PREFIX = "accordagents.";

export interface LocalStore {
  /** What is kept, not checked: another version of the app may have written it. */
  read(name: keyof LocalValues): unknown;
  /** False when the phone would not keep it (its few megabytes are full): the screen goes on from memory. */
  write<K extends keyof LocalValues>(name: K, value: LocalValues[K]): boolean;
  remove(name: keyof LocalValues): void;
  /** Everything but the pairing, whichever version of the app kept it. */
  clear(): void;
}

export const openLocalStore = (storage: { getItem(name: string): string | null; setItem(name: string, value: string): void; removeItem(name: string): void }): LocalStore => ({
  read: (name) => {
    const kept = storage.getItem(NAMES[name]);
    try {
      return kept === null ? undefined : JSON.parse(kept) as unknown;
    } catch {
      // A moment is kept as bare text, not as JSON.
      return kept;
    }
  },
  write: (name, value) => {
    try {
      storage.setItem(NAMES[name], typeof value === "string" ? value : JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  remove: (name) => storage.removeItem(NAMES[name]),
  clear: () => Object.keys(storage).filter((name) => name.startsWith(PREFIX) && name !== NAMES.pairing).forEach((name) => storage.removeItem(name))
});
