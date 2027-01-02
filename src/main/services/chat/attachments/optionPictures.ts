import { answerFiles } from "../../../../shared/hubCards";
import type { ChatAttachment, Conversation } from "../../../../shared/types";
import { PHONE_ATTACHMENT_MAX_BYTES } from "../../../../shared/chatAttachments";
import { asRecord } from "../../../../shared/stableJson";
import { chatUserQuestionSet, optionPictures } from "../../../../shared/userQuestions";
import { chatAppToolApprovals } from "../approvals/approvalRecords";
import type { ChatModules } from "../modules";
import type { ChatAppMcpActor } from "../types";
import { formatBytes } from "./imageRecords";

/** The files of a chat's cards: the pictures of their options, and what the User attached to her answers. */
export const cardFiles = (conversation: Pick<Conversation, "metadata">): ChatAttachment[] =>
  chatAppToolApprovals(conversation).flatMap((approval) => [...optionPictures(chatUserQuestionSet(approval.request)?.questions), ...answerFiles(approval)]);

/** The options of a call's questions or cards, as the member gave them. */
const optionsOf = (questions: unknown): Record<string, unknown>[] =>
  (Array.isArray(questions) ? questions : []).flatMap((question) => {
    const options = asRecord(question)?.options;
    return (Array.isArray(options) ? options : []).flatMap((item) => {
      const option = asRecord(item);
      return option ? [option] : [];
    });
  });

/** Whether any option of a call has a picture, which no CLI's own question tool takes. */
export const asksWithPictures = (questions: unknown): boolean => optionsOf(questions).some(({ picture }) => picture !== undefined && picture !== null);

/**
 * The pictures a member gives the options of its question, each by the path of
 * a file it may read, as app_chat_send_message takes its own. They are kept
 * with the chat's other files and go to the User's server ahead of the card
 * (ServerFiles), which carries what each one is.
 */
export class OptionPictures {
  constructor(private readonly chat: Pick<ChatModules, "attachments" | "store">) {}

  /** Runs `ask` with the questions' pictures taken in. They go again when it asked nothing (its answer is not ok). */
  async taken<T>(actor: ChatAppMcpActor, questions: unknown, ask: (questions: unknown) => Promise<T>): Promise<T> {
    if (!asksWithPictures(questions)) return ask(questions);
    const inputs = optionsOf(questions).flatMap(({ label, picture }) => {
      if (picture === undefined || picture === null) return [];
      if (typeof picture !== "string" || !picture.trim()) throw new Error(`The picture of "${String(label).slice(0, 60)}" is the path of a PNG, JPEG or WebP file.`);
      return [{ kind: "image" as const, sourcePath: picture.trim() }];
    });
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const prepared = await this.chat.attachments.prepareToolImageAttachments(conversation, actor, inputs);
    const drop = (cause: unknown): Promise<void> => this.chat.attachments.rollbackPreparedImageAttachments(actor.conversationId, prepared, "card-not-raised", cause);
    const large = prepared.attachments.find(({ sizeBytes }) => sizeBytes > PHONE_ATTACHMENT_MAX_BYTES);
    if (large) {
      await drop("too large for the phone");
      throw new Error(`The picture ${large.filename} is ${formatBytes(large.sizeBytes)}. User chooses on her phone too, which gets pictures up to ${formatBytes(PHONE_ATTACHMENT_MAX_BYTES)}: make it smaller and ask again.`);
    }
    const pictures = [...prepared.attachments];
    const withPicture = (item: unknown): unknown => {
      const option = asRecord(item);
      if (!option || option.picture === undefined || option.picture === null) return item;
      return { ...option, picture: pictures.shift() };
    };
    const given = (questions as unknown[]).map((item) => {
      const question = asRecord(item);
      return question && Array.isArray(question.options) ? { ...question, options: question.options.map(withPicture) } : item;
    });
    try {
      const answer = await ask(given);
      const { ok, error } = (asRecord(answer) ?? {}) as { ok?: unknown; error?: { code?: unknown } };
      // A server that did not answer may have the card all the same.
      if (ok === false && error?.code !== "server_unavailable") await drop("refused");
      return answer;
    } catch (error) {
      await drop(error);
      throw error;
    }
  }
}
