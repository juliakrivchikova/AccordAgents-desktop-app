import type { PendingFile } from "../queue/entry";
import type { ChatSkillMention } from "../../shared/types";
import type { Database } from "../storage/database";
import { createWrites } from "../storage/writes";
import { createStore, type ReadableStore } from "./store";

/** Where something is being typed. */
export type DraftPlace = "new-chat" | `chat:${string}` | `thread:${string}` | `session:${string}` | `card:${string}` | `document:${string}` | `edit:${string}`;

/** Her answer to one question of a card, as she makes it up. */
export interface Pick {
  options: readonly string[];
  /** Her own words, kept while an option is picked instead. */
  own?: string;
  isOwn?: boolean;
  note?: string;
  hasNoteOpen?: boolean;
  /** A document's: it is in the batch, whose answer reads so ("" for none) with this pick. Absent, it is picked on this phone alone, and no answer yet. */
  saved?: string;
  /** She has changed its words since: the batch gets them once she stops. */
  isTyping?: true;
  /** Of one on this phone alone: what she had sent as she picked it. Another answer since then counts more. */
  over?: string;
}

/** What she typed or picked and has not sent. */
export interface Draft {
  text?: string;
  skills?: ChatSkillMention[];
  /** A card's: her answers by question, and what the card offered when she began: with other options she starts over. A document's: by its questions as they are asked (questionKey). */
  picks?: Readonly<Record<string, Pick>>;
  offered?: string;
  /** The chat of a card: the draft goes once that chat has the card no more. */
  chatId?: string;
  /** Her words for secret questions: kept until the app is closed, never written. */
  secrets?: Readonly<Record<string, { own?: string; note?: string }>>;
  /** A card's box "for the rest of the chat". */
  chatScope?: boolean;
  /** Where a sign-in landed: it holds the code of that sign-in, so it is never written either. */
  signInUrl?: string;
  /** Kept until the app is closed: pictures and files are too big to write at every key. */
  files?: PendingFile[];
  /** More of them are being read, and come here wherever she is by then. */
  isReading?: boolean;
  /** Of a card with several questions, the one she attached something to last. */
  attachingTo?: string;
  /** Why something she did here did not go, until she takes it away or tries again. */
  problem?: string;
}

export type StoredDraft = Omit<Draft, "attachingTo" | "files" | "isReading" | "problem" | "secrets" | "signInUrl"> & { key: DraftPlace };

export interface Drafts {
  all: ReadableStore<Partial<Record<DraftPlace, Draft>>>;
  change(place: DraftPlace, change: Partial<Draft>): void;
  /** What was typed there is sent, and kept in the queue. With `sent` what she has added while it was being kept stays, for the next message. */
  clear(place: DraftPlace, sent?: Draft): void;
}

export const createDrafts = (database: Database): Drafts & { load(): Promise<void> } => {
  const all = createStore<Partial<Record<DraftPlace, Draft>>>({});
  const write = createWrites<DraftPlace>((places) => database.write(["drafts"], (transaction) => {
    for (const place of places) {
      const { attachingTo: _attachingTo, files: _files, isReading: _isReading, problem: _problem, secrets: _secrets, signInUrl: _signInUrl, ...draft } = all.get()[place] ?? {};
      if (Object.keys(draft).length > 0) transaction.put("drafts", { ...draft, key: place });
      else transaction.remove("drafts", place);
    }
  }), "A draft was not kept on this phone.");
  const set = (place: DraftPlace, draft: Draft | undefined): void => {
    all.set({ ...all.get(), [place]: draft });
    write(place);
  };

  return {
    all,
    change: (place, change) => set(place, { ...all.get()[place], ...change }),
    clear: (place, sent) => {
      const now = all.get()[place];
      if (!sent || !now || now === sent) return set(place, undefined);
      const { text = "", files = [], problem: _problem, ...kept } = now;
      const { text: sentText = "", files: sentFiles = [] } = sent;
      set(place, { ...kept, text: text.startsWith(sentText) ? text.slice(sentText.length) : text, files: files.filter((file) => !sentFiles.includes(file)) });
    },
    load: async () => {
      const stored = await database.read(["drafts"], (transaction) => transaction.all("drafts"));
      all.set(Object.fromEntries(stored.map(({ key, ...draft }) => [key, draft])));
    }
  };
};
