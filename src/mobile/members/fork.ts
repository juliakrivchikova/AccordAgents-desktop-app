import { useEffect, useRef, useState } from "react";
import {
  FORK_TO_NEW_CHAT_DETAIL, forkedChatTitle, forkedMainSessionFor, forkToNewChatReasonFromOffer, memberAsItRunsNow, type ForkToNewChatOffer
} from "../../shared/forkToNewChat";
import type { HubNewChatOptions, HubPhoneForkSource } from "../../shared/hubProtocol";
import type { ChatParticipant } from "../../shared/types";
import { useNav, usePhone } from "../app/nav";
import type { NewChatAnswer } from "../protocol/answers";
import { failureOf } from "../protocol/failures";
import { startChat } from "../queue/operations";

const SERVER_OUTDATED = "Your server does not fork chats from the phone yet. It will once AccordAgents on your computer has updated.";
const COMPUTER_OUTDATED = "Your computer does not fork chats from the phone yet. Update AccordAgents on your computer.";

/** How long a tap waits for the server to say where the copy ends, before it goes by what was read as the item opened. */
const SEEN_WAIT_MS = 4_000;

/** What the new chat is made of. */
interface ForkPlan {
  source: HubPhoneForkSource;
  /** The member as it runs now. */
  running: ChatParticipant;
  /** The main session her computer prepared for a new chat. */
  mainSession: ChatParticipant;
  offer: ForkToNewChatOffer;
  view: HubNewChatOptions["defaultChatView"];
}

/** Whether a member can be forked now, by the computer's rule and in its words. */
export const forkPlanOf = (answer: NewChatAnswer): { plan: ForkPlan } | { refusal: string } => {
  if (answer.unavailable !== undefined) return { refusal: answer.unavailable };
  const { fork: source, options } = answer;
  if (!source) return { refusal: SERVER_OUTDATED };
  if (!source.member) return { refusal: "That member is no longer in its chat." };
  const mainSession = options.mainSession ?? options.assistant;
  if (!options.fork || !mainSession) return { refusal: COMPUTER_OUTDATED };
  const running = memberAsItRunsNow(source.member, source.mainSession, source.herCompactionAnswer);
  const refusal = forkToNewChatReasonFromOffer({ running, answered: source.answered, offer: options.fork });
  return refusal ? { refusal } : { plan: { source, running, mainSession, offer: options.fork, view: options.defaultChatView } };
};

const refusalOf = (error: unknown): { refusal: string } => {
  const { cause, status, reason } = failureOf(error);
  return { refusal: status === 404 && cause !== "no-chat" ? SERVER_OUTDATED : reason };
};

/** Where a fork stands, kept above the menu or the sheet it is started from: closing that does not end it, and there is one at a time. */
export interface ForkRun {
  starting: boolean;
  setStarting: (starting: boolean) => void;
}

interface Fork {
  /** What it makes, how far it is, or why it cannot be done. */
  note: string;
  starting: boolean;
  /** Absent while it cannot be done. */
  start?: () => void;
}

/** "Fork to new chat" of one member, read from the server anew each time it is shown. */
export const useFork = (chatId: string, memberId: string, { starting, setStarting }: ForkRun): Fork => {
  const nav = useNav();
  const { server, queue, sendLog } = usePhone();
  const [read, setRead] = useState<ReturnType<typeof forkPlanOf>>();
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    server.newChat({ conversationId: chatId, participantId: memberId }).then(forkPlanOf).catch(refusalOf).then((next) => {
      if (isShown.current) setRead(next);
    });
    return () => {
      isShown.current = false;
    };
  }, [server, chatId, memberId]);

  /** The copy ends with the member's last finished answer at the tap, not when the item opened. */
  const lastSeen = async (source: HubPhoneForkSource): Promise<HubPhoneForkSource["seen"]> => {
    const answer = await server.newChat({ conversationId: chatId, participantId: memberId }, SEEN_WAIT_MS).catch(() => undefined);
    const fresh = answer?.unavailable === undefined ? answer?.fork : undefined;
    return (fresh?.member ? fresh : source).seen;
  };

  const start = async ({ source, running, mainSession, offer, view }: ForkPlan): Promise<void> => {
    setStarting(true);
    const copy = forkedMainSessionFor({
      mainSession, basePermissions: offer.basePermissions, member: running, source: { id: chatId, title: source.title }, seen: await lastSeen(source), id: crypto.randomUUID()
    });
    const entries = startChat({ title: forkedChatTitle(source.title), participants: [copy], repoPath: source.repoPath, chatView: view });
    try {
      await queue.add(entries);
      const here = nav.where.get().places.at(-1);
      const isThere = (here?.kind === "chat" || here?.kind === "thread" || here?.kind === "session") && here.chatId === chatId;
      // Gone elsewhere meanwhile, she stays there: the new chat is in the list.
      if (isThere) nav.open([{ kind: "chat", chatId: entries[0]!.conversationId, compose: true }]);
    } catch (error) {
      const refusal = `Could not start the chat: ${error instanceof Error ? error.message : String(error)}`;
      if (isShown.current) setRead({ refusal });
      else sendLog.note(entries[0]!, { cause: "phone", reason: refusal, notStarted: true });
    } finally {
      setStarting(false);
    }
  };

  const plan = read && "plan" in read ? read.plan : undefined;
  return {
    starting,
    note: starting ? "Starting the new chat…" : !read ? "Checking…" : "refusal" in read ? read.refusal : FORK_TO_NEW_CHAT_DETAIL,
    start: plan && !starting ? () => void start(plan) : undefined
  };
};
