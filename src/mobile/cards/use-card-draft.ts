import { usePhone } from "../app/nav";
import type { Draft } from "../data/drafts";
import { useStore } from "../data/store";

export type ChangeDraft = (change: Partial<Draft>) => void;

/** What she picked and typed for a card and has not sent. */
export const useCardDraft = (cardId: string, chatId: string): { draft: Draft | undefined; change: ChangeDraft } => {
  const { drafts } = usePhone();
  const draft = useStore(drafts.all, (all) => all[`card:${cardId}`]);
  return { draft, change: (change) => drafts.change(`card:${cardId}`, { ...change, chatId }) };
};
