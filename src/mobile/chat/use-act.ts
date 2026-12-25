import { useState } from "react";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { useToast } from "../kit/toast";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import { isKind, type NewEntry } from "../queue/entry";
import { stopTurn, turnOf } from "../queue/operations";
import type { Row } from "../view/rows";

const NAMELESS = "This phone does not know which message this answer belongs to, so it could not name it to your server.";

/** Something she does here, from the tap until the phone has kept it. What cannot be kept or named gives its button back and is in the send log. */
export const useAct = (): { busy: boolean; act: (entries: NewEntry[]) => void } => {
  const { queue, sendLog } = usePhone();
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const refuse = (entries: NewEntry[], reason: string): void => {
    entries.forEach((entry) => sendLog.note(entry, { cause: "phone", reason }));
    say(reason);
  };
  const act = (entries: NewEntry[]): void => {
    const nameless = entries.filter((entry) => entry.kind === "turn.stop" && !entry.payload.messageId);
    const named = entries.filter((entry) => !nameless.includes(entry));
    if (nameless.length > 0) refuse(nameless, NAMELESS);
    if (named.length === 0) return;
    setBusy(true);
    queue.add(named).catch((error: unknown) => refuse(named, failureOf(error).reason)).finally(() => setBusy(false));
  };
  return { busy, act };
};

/** Her Stop of one answer. `isAsked`: it is on its way, from wherever she gave it; one her server refused can be given again. */
export const useStopAnswer = (row: Row, chat: Chat): { isAsked: boolean; stop: () => void } => {
  const { busy, act } = useAct();
  const turn = turnOf(row, chat.members ?? []) ?? { runId: row.runId ?? "", messageId: "", participantId: row.participantId ?? "" };
  const isSent = useStore(usePhone().queue.state, ({ entries }) =>
    entries.some((entry) => isKind(entry, "turn.stop") && !entry.payload.sendNow && entry.status !== "refused" && entry.payload.runId === turn.runId));
  return { isAsked: busy || isSent, stop: () => act(stopTurn(chat.id, turn)) };
};
