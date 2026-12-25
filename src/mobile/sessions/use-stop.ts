import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { useToast } from "../kit/toast";
import { stopRequest, stopTurn, turnOf } from "../queue/operations";
import { isStopping, stoppableOf } from "../view/sessions";

/** Her Stop of a member. Undefined while it has nothing to stop. */
export const useStop = (memberId: string): { stopping: boolean; stop: () => void } | undefined => {
  const phone = usePhone();
  const say = useToast();
  const chat = useStore(phone.sessions, (sessions) => sessions?.chat);
  const work = useStore(phone.sessions, (sessions) => sessions && stoppableOf(sessions, memberId));
  const stopping = useStore(phone.queue.state, ({ entries }) => work !== undefined && isStopping(entries, work));
  if (!chat || !work || work.turns.length + work.requestIds.length === 0) return undefined;
  return {
    stopping,
    stop: () => {
      const entries = work.turns.flatMap((row) => {
        const turn = turnOf(row, chat.members ?? []);
        if (turn) return stopTurn(chat.id, { ...turn, memberStop: true });
        stopTurn(chat.id, { runId: row.runId ?? "", messageId: "", participantId: memberId }).forEach((entry) => phone.sendLog.note(entry, {
          cause: "phone",
          reason: "This phone does not know which message this run answers, so it could not name it to your server."
        }));
        return [];
      });
      phone.queue.add([...entries, ...work.requestIds.flatMap((requestId) => stopRequest(chat.id, requestId, memberId))])
        .catch(() => say("This phone could not keep your Stop. Try again."));
    }
  };
};
