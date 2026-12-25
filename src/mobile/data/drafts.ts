import type { PendingFile } from "../queue/entry";
import type { ChatSkillMention } from "../../shared/types";
import type { Database } from "../storage/database";
import { createStore, type ReadableStore } from "./store";

/** Where something is being typed. */
export type DraftPlace = "new-chat" | `chat:${string}` | `thread:${string}` | `session:${string}` | `card:${string}`;

/** Her answer to one question of a card, as she makes it up. */
export interface Pick {
  options: readonly string[];
  /** Her own words, kept while an option is picked instead. */
  own?: string;
  isOwn?: boolean;
  note?: string;
  hasNoteOpen?: boolean;
}

/** What she typed or picked and has not sent. */
export interface Draft {
  text?: string;
  skills?: ChatSkillMention[];
  /** A card's: her answers by question, and what the card offered when she began: with other options she starts over. */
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
}

export type StoredDraft = Omit<Draft, "files" | "secrets" | "signInUrl"> & { key: DraftPlace };

export interface Drafts {
  all: ReadableStore<Partial<Record<DraftPlace, Draft>>>;
  change(place: DraftPlace, change: Partial<Draft>): void;
  /** What was typed there is sent, and kept in the queue. With `sent` what she has added while it was being kept stays, for the next message. */
  clear(place: DraftPlace, sent?: Draft): void;
}

export const createDrafts = (database: Database): Drafts & { load(): Promise<void> } => {
  const all = createStore<Partial<Record<DraftPlace, Draft>>>({});
  const unwritten = new Set<DraftPlace>();
  let writing = false;

  // One write at a time, always of what stands there now: a slow one never puts old words over new ones.
  const write = async (): Promise<void> => {
    if (writing) return;
    writing = true;
    try {
      while (unwritten.size > 0) {
        const places = [...unwritten];
        unwritten.clear();
        await database.write(["drafts"], (transaction) => {
          for (const place of places) {
            const { files: _files, secrets: _secrets, signInUrl: _signInUrl, ...draft } = all.get()[place] ?? {};
            if (Object.keys(draft).length > 0) transaction.put("drafts", { ...draft, key: place });
            else transaction.remove("drafts", place);
          }
        });
      }
    } catch (error) {
      console.warn("A draft was not kept on this phone.", error);
    } finally {
      writing = false;
    }
  };
  const set = (place: DraftPlace, draft: Draft | undefined): void => {
    all.set({ ...all.get(), [place]: draft });
    unwritten.add(place);
    void write();
  };

  return {
    all,
    change: (place, change) => set(place, { ...all.get()[place], ...change }),
    clear: (place, sent) => {
      const now = all.get()[place];
      if (!sent || !now || now === sent) return set(place, undefined);
      const { text = "", files = [] } = now;
      const { text: sentText = "", files: sentFiles = [] } = sent;
      set(place, { ...now, text: text.startsWith(sentText) ? text.slice(sentText.length) : text, files: files.filter((file) => !sentFiles.includes(file)) });
    },
    load: async () => {
      const stored = await database.read(["drafts"], (transaction) => transaction.all("drafts"));
      all.set(Object.fromEntries(stored.map(({ key, ...draft }) => [key, draft])));
    }
  };
};
