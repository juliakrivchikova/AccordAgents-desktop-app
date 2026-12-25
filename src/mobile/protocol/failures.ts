import { HubAnswerError, HubUnreachableError } from "../../shared/hubDeviceClient";

/**
 * Why something did not get through. `network` and `timeout`: no answer came;
 * `http`: the server answered with a failure, or with nothing of use;
 * `no-chat`: it has no such chat; `revoked`: it no longer knows this phone;
 * `unpaired`: this phone has lost the key it signs with; `phone`: the phone
 * itself could not do it.
 */
export interface Failure {
  cause: "network" | "timeout" | "http" | "no-chat" | "revoked" | "unpaired" | "phone";
  /** For her to read. */
  reason: string;
  /** The same with the browser's own word for it: for the send log. */
  detail?: string;
  status?: number;
}

/** Why a phone has to be paired again, when it is that. */
export const REMOVED = "This phone was removed from your server. Pair it again from your computer.";
export const LOST_KEY = "This phone has lost its pairing key. Pair it again from your computer.";

/** The server answered, but not with what was asked. The message is for her; `code` is the server's own name for a refusal. */
export class AnswerError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

/** This phone has no key to sign with any more: only a new pairing makes one. */
export class LostKeyError extends Error {}

export const failureOf = (error: unknown): Failure => {
  if (error instanceof HubUnreachableError) {
    return error.timedOut
      ? { cause: "timeout", reason: "Your server did not answer in time." }
      : { cause: "network", reason: "Could not reach your server.", detail: `Could not reach your server (${error.message.replace(/^The server could not be reached: /, "")}).` };
  }
  if (error instanceof HubAnswerError) return refusalOf(error);
  if (error instanceof AnswerError) return { cause: "http", reason: error.message };
  if (error instanceof LostKeyError) return { cause: "unpaired", reason: LOST_KEY };
  // The answer began and its rest did not come.
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { cause: "timeout", reason: "Your server did not answer in time." };
  }
  return { cause: "phone", reason: `This phone could not do it: ${error instanceof Error ? error.message : String(error)}` };
};

const refusalOf = ({ status, body }: HubAnswerError): Failure => {
  const said = saidIn(body);
  // Only the roster's own words: a wrong clock or a proxy also answers 401.
  if (status === 401 && said.includes("not on the hub's roster")) {
    return { cause: "revoked", reason: REMOVED, status };
  }
  // Two answers are codes, not sentences (src/hub/hubPhone.ts).
  if (said === "chat_not_found") return { cause: "no-chat", reason: "This chat is not on your server.", status };
  if (said === "phone_scope_missing") return { cause: "http", reason: "Your server was not told what this phone may see. Pair it again from your computer.", status };
  return { cause: "http", reason: said ? `Your server answered ${status}: ${sentence(said)}` : `Your server answered ${status}.`, status };
};

/** Words that are not ours, before ours: closed as a sentence. */
export const sentence = (words: string): string => /[.?!…]$/.test(words) ? words : `${words}.`;

/** No answer came at all. */
export const isUnreached = ({ cause }: Failure): boolean => cause === "network" || cause === "timeout";

/** Nothing gets through until she pairs this phone again. */
export const needsPairing = ({ cause }: Failure): boolean => cause === "revoked" || cause === "unpaired";

/** No answer came, or the server was in trouble itself: the same request may do later. */
export const worthAnotherTry = (failure: Failure): boolean =>
  isUnreached(failure) || (failure.cause === "http" && (failure.status ?? 0) >= 500);

/** How long to wait before the next try, after `last` before this one: every wait twice as long as the one before it. */
export const nextPause = (last: number, { first, longest } = { first: 2_000, longest: 30_000 }): number => last === 0 ? first : Math.min(longest, last * 2);

/** The server's own words about a refusal. */
export const saidIn = (body: string): string => {
  try {
    const parsed = JSON.parse(body) as { error?: unknown } | null;
    return typeof parsed?.error === "string" ? parsed.error : "";
  } catch {
    // A proxy's page, not the server's answer.
    return "";
  }
};
