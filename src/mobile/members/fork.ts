import { useEffect, useRef, useState } from "react";
import {
  FORK_TO_NEW_CHAT_DETAIL, forkedChatTitle, forkedMainSessionFor, forkToNewChatReasonFromOffer, memberAsItRunsNow, type ForkToNewChatOffer
} from "../../shared/forkToNewChat";
import type { HubNewChatOptions, HubPhoneForkSource } from "../../shared/hubProtocol";
import type { ChatParticipant } from "../../shared/types";
import { useNav, usePhone } from "../app/nav";
import { failureIn } from "../data/load";
import { useStore } from "../data/store";
import { useRead } from "../data/use-read";
import type { NewChatAnswer } from "../protocol/answers";
import type { Failure } from "../protocol/failures";
import type { NewEntry } from "../queue/entry";
import { startChat } from "../queue/operations";

/** What the menu says where the phone, and not the computer's rule, finds that there can be no fork. */
export const NO_FORK = {
  gone: "That member is no longer in its chat.",
  server: "Your server does not fork chats from the phone yet. It will once AccordAgents on your computer has updated.",
  computer: "Your computer does not fork chats from the phone yet. Update AccordAgents on your computer."
};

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
  if (!source) return { refusal: NO_FORK.server };
  if (!source.member) return { refusal: NO_FORK.gone };
  const mainSession = options.mainSession ?? options.assistant;
  if (!options.fork || !mainSession) return { refusal: NO_FORK.computer };
  const running = memberAsItRunsNow(source.member, source.mainSession, source.herCompactionAnswer);
  const refusal = forkToNewChatReasonFromOffer({ running, answered: source.answered, offer: options.fork });
  return refusal ? { refusal } : { plan: { source, running, mainSession, offer: options.fork, view: options.defaultChatView } };
};

const failedWords = ({ cause, status, reason }: Failure): string => status === 404 && cause !== "no-chat" ? NO_FORK.server : reason;

interface Fork {
  /** What it makes, how far it is, or why it cannot be done. */
  note: string;
  starting: boolean;
  /** Absent while it cannot be done. */
  start?: () => void;
}

/** "Fork to new chat" of one member, read from the server anew each time it is shown, and again once the server is back. One that failed is over until it is shown again. */
export const useFork = (chatId: string, memberId: string): Fork => {
  const nav = useNav();
  const { server, queue, sendLog, forking, connected } = usePhone();
  const starting = useStore(forking);
  const isConnected = useStore(connected);
  const { found, load } = useRead(async () => forkPlanOf(await server.newChat({ conversationId: chatId, participantId: memberId })), String(isConnected));
  const [failure, setFailure] = useState<string>();
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  /** The copy ends with the member's last finished answer at the tap, not when the item opened. */
  const lastSeen = async (source: HubPhoneForkSource): Promise<HubPhoneForkSource["seen"]> => {
    const answer = await server.newChat({ conversationId: chatId, participantId: memberId }, SEEN_WAIT_MS).catch(() => undefined);
    const fresh = answer?.unavailable === undefined ? answer?.fork : undefined;
    return (fresh?.member ? fresh : source).seen;
  };

  const start = async ({ source, running, mainSession, offer, view }: ForkPlan): Promise<void> => {
    if (forking.get()) return;
    forking.set(true);
    let entries: NewEntry[] = [];
    try {
      const copy = forkedMainSessionFor({
        mainSession, basePermissions: offer.basePermissions, member: running, source: { id: chatId, title: source.title }, seen: await lastSeen(source), id: crypto.randomUUID()
      });
      entries = startChat({ title: forkedChatTitle(source.title), participants: [copy], repoPath: source.repoPath, chatView: view });
      await queue.add(entries);
      const here = nav.where.get().places.at(-1);
      const isThere = (here?.kind === "chat" || here?.kind === "thread" || here?.kind === "session") && here.chatId === chatId;
      // Gone elsewhere meanwhile, she stays there: the new chat is in the list.
      if (isThere) nav.open([{ kind: "chat", chatId: entries[0]!.conversationId, compose: true }]);
    } catch (error) {
      const reason = `Could not start the chat: ${error instanceof Error ? error.message : String(error)}`;
      const [first] = entries;
      if (first && !isShown.current) sendLog.note(first, { cause: "phone", reason, notStarted: true });
      else setFailure(reason);
    } finally {
      forking.set(false);
    }
  };

  // What was read before does not stand for what the server refuses, or cannot be asked, now.
  const now = load.state === "idle" ? found : undefined;
  const plan = now && "plan" in now ? now.plan : undefined;
  const unread = failureIn(load);
  const stands = now ? "refusal" in now ? now.refusal : FORK_TO_NEW_CHAT_DETAIL : unread ? failedWords(unread) : "Checking…";
  return {
    starting,
    note: starting ? "Starting the new chat…" : failure ?? stands,
    start: plan && !starting && !failure ? () => void start(plan) : undefined
  };
};
