import { usePhone } from "../app/nav";
import { useAct } from "../chat/use-act";
import { useStore } from "../data/store";
import type { NewEntry } from "../queue/entry";
import { stopRequest, stopTurn } from "../queue/operations";
import { stopOf, type MemberStop } from "../view/members";

export interface Stop {
  /** She has pressed it, and what it stops has not ended yet. */
  isPressed: boolean;
  press: () => void;
}

/** What her Stop of a member sends: for each of its turns, and for each request of its own that it waits for. */
export const stopsOf = (chatId: string, memberId: string, { turns, requests }: MemberStop): NewEntry[] => [
  ...turns.flatMap((turn) => stopTurn(chatId, { ...turn, memberStop: true })),
  ...requests.flatMap((requestId) => stopRequest(chatId, requestId, memberId))
];

/** Her Stop of a member. Undefined while it has nothing to stop, and for one that has left. */
export const useStop = (memberId: string | undefined): Stop | undefined => {
  const { chat: open, rows, cards, queue } = usePhone();
  const { busy, act } = useAct();
  const chat = useStore(open);
  const entries = useStore(queue.state, (state) => state.entries);
  const held = useStore(cards);
  const member = memberId && chat?.members?.find(({ id }) => id === memberId);
  const stop = useStore(rows, (all) => chat && member ? stopOf({ chat, rows: all, cards: held, entries }, member.id, Date.now()) : undefined);
  if (!chat || !member || !stop) return undefined;
  return {
    isPressed: busy || stop.sent,
    press: () => act(stopsOf(chat.id, member.id, stop))
  };
};
