import type { Attached, AttachedInputs, Conversation, Given, RespondToChatAppToolApprovalRequest } from "../../../../shared/types";
import { takeAttached, type TakenAttachments } from "../attachments/attached";
import { chatParticipants } from "../members/identity";
import type { ChatModules } from "../modules";

type Chat = Pick<ChatModules, "attachments" | "machineSupport" | "serverLink">;

/** Runs `send` with what the User attached to an answer on this device's card among the chat's files: the server and the
 *  member's device get them by it. They go again when the answer does not go. */
export async function withAnswerFiles<T>(
  chat: Chat, conversation: Conversation, memberId: string | undefined, send: (take: (inputs: AttachedInputs | undefined) => Promise<Attached | undefined>) => Promise<T>
): Promise<T> {
  const taken: TakenAttachments[] = [];
  try {
    return await send(async (inputs) => {
      if (!inputs?.imageAttachments?.length && !inputs?.fileAttachments?.length) return undefined;
      await assertAnswerFilesReach(chat, conversation, memberId);
      const one = await takeAttached(chat, conversation.id, inputs);
      taken.push(one);
      return one.attached;
    });
  } catch (error) {
    for (const one of taken) await one.drop("AnswerNotSent", error);
    throw error;
  }
}

/** A program from before answers took files would lose them without a word. */
async function assertAnswerFilesReach({ serverLink, machineSupport }: Chat, conversation: Conversation, memberId: string | undefined): Promise<void> {
  if (await serverLink.current?.writtenFilesSupported?.() === false) {
    throw new Error("Your server runs an older program that cannot take files with an answer yet. Update your server in Settings and answer again.");
  }
  const member = chatParticipants(conversation).find(({ id }) => id === memberId);
  const refusal = member && machineSupport.machineAnswerFilesRefusal(member);
  if (refusal) throw new Error(refusal);
}

/** The answers of a card as they are sent: with what she attached among the chat's files. */
export async function answersWithFiles(
  { questionAnswers, planDecision }: Pick<RespondToChatAppToolApprovalRequest, "questionAnswers" | "planDecision">, take: (inputs: AttachedInputs | undefined) => Promise<Attached | undefined>
): Promise<Pick<RespondToChatAppToolApprovalRequest, "questionAnswers" | "planDecision">> {
  const kept = async <A extends { attached?: Attached }>({ inputs, ...answer }: Given<A>): Promise<A> => {
    const attached = await take(inputs) ?? answer.attached;
    return { ...answer, ...(attached ? { attached } : {}) } as unknown as A;
  };
  const answers: NonNullable<RespondToChatAppToolApprovalRequest["questionAnswers"]> = {};
  for (const [id, answer] of Object.entries(questionAnswers ?? {})) answers[id] = await kept(answer);
  return { ...(questionAnswers ? { questionAnswers: answers } : {}), ...(planDecision ? { planDecision: await kept(planDecision) } : {}) };
}
