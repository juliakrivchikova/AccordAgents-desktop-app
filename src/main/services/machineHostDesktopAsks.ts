import { randomUUID } from "node:crypto";
import { isEnvironmentNameState, isEnvironmentSaveResult, type EnvironmentNameState, type EnvironmentSaveResult } from "../../shared/environmentSave";
import type {
  ChatScriptsElsewhereOperation, MachineAttachmentResultBody, MachineChatScriptsAnswerBody, MachineEnvironmentAnswerBody, MachineLinkMessage
} from "../../shared/machineLink";

/** How long one part of a picture may take to arrive from the desktop before
 *  the member's read fails. Restarted by every part, so it bounds silence,
 *  not the whole transfer. */
const ATTACHMENT_PART_TIMEOUT_MS = 120_000;
/** How long a member's save into Settings → Environment waits for the
 *  desktop: one settings write there. */
const ENVIRONMENT_SAVE_TIMEOUT_MS = 30_000;
/** How long a member waits to read about scheduled tasks elsewhere: the
 *  desktop gives each of its other machines a few seconds. */
const SCRIPTS_READ_TIMEOUT_MS = 10_000;
/** How long a change of one waits: the desktop passes it on and waits for
 *  that machine's answer (SCRIPTS_REQUEST_TIMEOUT_MS). */
const SCRIPTS_CHANGE_TIMEOUT_MS = 25_000;

interface MachineAttachmentBytes { dataBase64: string; mediaType?: string; fileName?: string }

interface AttachmentWaiter {
  resolve: (value: MachineAttachmentBytes) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  timeoutMs: number;
  chunks: Map<number, Buffer>;
  mediaType?: string;
  fileName?: string;
}

interface AnswerWaiter {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  awayMessage: string;
}

interface DesktopAsksDeps {
  desktopHere: () => boolean;
  send(body: MachineLinkMessage): Promise<void>;
}

type WithoutId<Body> = Body extends { requestId: string } ? Omit<Body, "requestId"> : never;

/** What this machine asks of the User's computer for its members, over the
 *  room both are in (MachineHostService): a picture, a save into Settings →
 *  Environment, the chat's scheduled tasks elsewhere. Nothing is kept here
 *  to ask later: a computer that is away fails the ask. */
export class DesktopAsks {
  private readonly attachments = new Map<string, AttachmentWaiter>();
  private readonly answers = new Map<string, AnswerWaiter>();

  constructor(private readonly deps: DesktopAsksDeps) {}

  /** The desktop left, or this runtime is closing. */
  failAll(attachmentMessage: string): void {
    for (const requestId of [...this.attachments.keys()]) this.failAttachment(requestId, attachmentMessage);
    for (const [requestId, waiter] of [...this.answers]) this.fail(requestId, waiter.awayMessage);
  }

  // --- pictures -------------------------------------------------------------

  /**
   * The bytes of a picture this chat carries, from the desktop that holds it.
   * The picture arrives in parts; the wait is bounded per part, so a desktop
   * that stops answering fails the read rather than leaving the member waiting
   * for the rest of its turn.
   */
  async attachment(conversationId: string, attachmentId: string, timeoutMs = ATTACHMENT_PART_TIMEOUT_MS): Promise<MachineAttachmentBytes> {
    const requestId = randomUUID();
    const pending = new Promise<MachineAttachmentBytes>((resolve, reject) => {
      const timer = setTimeout(() => this.failAttachment(requestId, "The desktop did not answer with this attachment in time."), timeoutMs);
      timer.unref?.();
      this.attachments.set(requestId, { resolve, reject, timeoutMs, chunks: new Map(), timer });
    });
    try {
      await this.deps.send({ type: "machine.attachment.request", requestId, conversationId, attachmentId });
    } catch (error) {
      this.failAttachment(requestId, errorMessage(error));
    }
    return pending;
  }

  private failAttachment(requestId: string, message: string): void {
    const waiter = this.attachments.get(requestId);
    if (!waiter) return;
    this.attachments.delete(requestId);
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }

  receiveAttachmentPart(body: MachineAttachmentResultBody): void {
    const waiter = this.attachments.get(body.requestId);
    if (!waiter) return;
    if (!body.ok || typeof body.dataBase64 !== "string") {
      this.failAttachment(body.requestId, body.error ?? "The desktop could not read this attachment.");
      return;
    }
    const parts = Number.isInteger(body.parts) && (body.parts as number) > 0 ? (body.parts as number) : 1;
    const part = Number.isInteger(body.part) && (body.part as number) >= 0 ? (body.part as number) : 0;
    if (part >= parts) return;
    waiter.chunks.set(part, Buffer.from(body.dataBase64, "base64"));
    if (body.mediaType) waiter.mediaType = body.mediaType;
    if (body.fileName) waiter.fileName = body.fileName;
    if (waiter.chunks.size < parts) {
      // Progress: the bound restarts with every part that arrives.
      clearTimeout(waiter.timer);
      waiter.timer = setTimeout(() => this.failAttachment(body.requestId, "The desktop stopped sending this attachment."), waiter.timeoutMs);
      waiter.timer.unref?.();
      return;
    }
    this.attachments.delete(body.requestId);
    clearTimeout(waiter.timer);
    const ordered = Array.from({ length: parts }, (_, index) => waiter.chunks.get(index) as Buffer);
    waiter.resolve({
      dataBase64: Buffer.concat(ordered).toString("base64"),
      ...(waiter.mediaType ? { mediaType: waiter.mediaType } : {}),
      ...(waiter.fileName ? { fileName: waiter.fileName } : {})
    });
  }

  // --- Settings → Environment ----------------------------------------------

  /**
   * A member here saves a value into the User's Settings → Environment, which
   * the desktop keeps: sent to it sealed, through the User's server. Fails at
   * once when the desktop is not connected, and after a bounded wait when it
   * does not answer.
   */
  async environmentSave(name: string, value: string, replace: boolean, timeoutMs = ENVIRONMENT_SAVE_TIMEOUT_MS): Promise<EnvironmentSaveResult> {
    const result = await this.ask({ type: "machine.environment.save", name, value, replace }, timeoutMs, {
      notHere: ENVIRONMENT_NOT_HERE,
      timeout: "The User's computer did not answer in time, so it is not known whether the value was saved.",
      away: "The User's computer went away before it answered; the value may not have been saved."
    });
    if (!isEnvironmentSaveResult(result)) throw new Error(COULD_NOT);
    return result;
  }

  /** Where a name stands in the User's Settings → Environment, asked of the
   *  desktop that keeps it (as a member there sees it). */
  async environmentState(name: string, timeoutMs = ENVIRONMENT_SAVE_TIMEOUT_MS): Promise<EnvironmentNameState> {
    const result = await this.ask({ type: "machine.environment.state", name }, timeoutMs, {
      notHere: ENVIRONMENT_NOT_HERE,
      timeout: "The User's computer did not answer in time.",
      away: "The User's computer went away before it answered."
    });
    if (!isEnvironmentNameState(result)) throw new Error(COULD_NOT);
    return result;
  }

  // --- scheduled tasks elsewhere -------------------------------------------

  /** A chat's scheduled tasks on the User's computer and her other machines:
   *  read, or changed as the member's turn or her card said. */
  async chatScripts(conversationId: string, operation: ChatScriptsElsewhereOperation): Promise<unknown> {
    const reads = operation.op === "list" || operation.op === "runs";
    return this.ask({ type: "machine.chat-scripts.request", conversationId, operation }, reads ? SCRIPTS_READ_TIMEOUT_MS : SCRIPTS_CHANGE_TIMEOUT_MS, {
      notHere: "The User's computer is not connected, and scheduled tasks that run elsewhere are reached through it. Try again once it is on.",
      timeout: reads ? "The User's computer did not answer in time." : "The User's computer did not answer in time, so it is not known whether the task was changed; list the tasks to see.",
      away: reads ? "The User's computer went away before it answered." : "The User's computer went away before it answered; list the tasks later to see whether it was changed."
    });
  }

  // --- one question, one answer --------------------------------------------

  private async ask(body: WithoutId<MachineLinkMessage>, timeoutMs: number, words: { notHere: string; timeout: string; away: string }): Promise<unknown> {
    if (!this.deps.desktopHere()) throw new Error(words.notHere);
    const requestId = randomUUID();
    const pending = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(requestId, words.timeout), timeoutMs);
      timer.unref?.();
      this.answers.set(requestId, { resolve, reject, timer, awayMessage: words.away });
    });
    try {
      await this.deps.send({ ...body, requestId } as MachineLinkMessage);
    } catch (error) {
      this.fail(requestId, `It could not be sent to the User's computer: ${errorMessage(error)}`);
    }
    return pending;
  }

  private fail(requestId: string, message: string): void {
    const waiter = this.answers.get(requestId);
    if (!waiter) return;
    this.answers.delete(requestId);
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }

  receiveAnswer(body: MachineEnvironmentAnswerBody | MachineChatScriptsAnswerBody): void {
    const waiter = this.answers.get(body.requestId);
    if (!waiter) return;
    this.answers.delete(body.requestId);
    clearTimeout(waiter.timer);
    if (body.ok) waiter.resolve(body.result);
    else waiter.reject(new Error(body.error || COULD_NOT));
  }
}

const COULD_NOT = "The User's computer could not do it.";
const ENVIRONMENT_NOT_HERE = "The User's computer is not connected, and Settings → Environment is kept there; nothing was saved. Try again once it is on.";

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
