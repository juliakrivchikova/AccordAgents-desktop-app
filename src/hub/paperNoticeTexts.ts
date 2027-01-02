import { APP_ARTIFACT_DIFF_TOOL, APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "../shared/appMcpToolContracts/toolNames";
import { onceSigned, yourSignature } from "../shared/paperAnswerNote";
import type { LockedChangeAsked, PaperNews } from "../shared/types";

/**
 * Every text the server writes to a member about a paper (paperNotices.ts).
 * Each holds however late it is read: where the paper stands then, its member
 * reads in the paper. None asks for a signature but from a member that has
 * read the paper and agrees with it (the User, 2027-01-01).
 */

export interface NewsPaper {
  id: string;
  name: string;
  /** Before the version the news is of, when one was. */
  before?: number;
  /** This member signs it, and has not signed that version. */
  signs: boolean;
}

/** How much of a wording the member asked for is repeated to it. */
const WORDING_SHOWN = 600;
const quoted = (text: string): string => `"""\n${text}\n"""`;
const wording = (text: string): string => quoted(text.length > WORDING_SHOWN ? `${text.slice(0, WORDING_SHOWN)}...` : text);

const READ = `Read it with ${APP_ARTIFACT_READ_TOOL}.`;

export function paperNewsText({ id, name, before, signs }: NewsPaper, news: PaperNews): string {
  const paper = `the paper "${name}" (artifactId ${id})`;
  switch (news.kind) {
    case "signed":
      return [`User signed v${news.version} of ${paper}.`, ...(signs ? [`${READ} ${yourSignature(news.version)}`] : []), onceSigned(news.later)].join("\n\n");
    case "not-now":
      return `User answered your request to sign v${news.version} of ${paper}: Not now. If the work cannot go on without her signature, ask her with a card on the task (app_tasks_block) what to do with it: pause it, or change something in the paper. If it can, go on with it. Do not ask her to sign this version again, and do not remind her of it.`;
    case "published":
      return [
        `User published v${news.version} of ${paper}. She may have changed its text herself. ${READ}${before ? ` ${APP_ARTIFACT_DIFF_TOOL} shows what changed since v${before}.` : ""}`,
        ...(signs ? [yourSignature(news.version)] : [])
      ].join("\n\n");
    case "accepted":
      return [
        `User accepted your change of ${paper}: ${news.version === undefined ? "it is in the Draft now." : `it is in, and v${news.version} is published.`}${news.kept ? ` The Draft was not published: ${news.kept}.` : ""}`,
        ...(signs && news.version !== undefined ? [yourSignature(news.version)] : [])
      ].join("\n\n");
    case "declined":
      return [
        `User declined your change of ${paper}. The Draft is as it was before it, with the questions and the answers it had.`,
        news.words ? `What she says is wrong:\n${quoted(news.words)}` : "She did not say what is wrong with it.",
        `Do not make the same change again. If she wants the text to stay as it is, leave it. Otherwise read the paper with ${APP_ARTIFACT_READ_TOOL} and make another change right away${news.words ? " that takes her words into account" : ""}: ` +
          `she accepts or declines it in the same window, so there is nothing to ask in the chat.${news.words ? "" : " If you do not know what else to propose, ask her in the paper with a decision block."}`
      ].join("\n\n");
    case "overtaken":
      return `The Draft of ${paper} has a new text of User's now, made before she decided about your change, so your change is not in it. Read the paper again with ${APP_ARTIFACT_READ_TOOL} and make the change on what it says now, if it is still needed.`;
    case "free":
      return `User is done with the Draft of ${paper} that you could not change while she was at it. Read it again with ${APP_ARTIFACT_READ_TOOL} and make your change now, if it is still needed.`;
    case "signable":
      return news.signable
        ? [`User wants ${paper} signed: by herself and by you (she turned Signable on).`, ...(signs && before ? [`${READ} ${yourSignature(before)}`] : [])].join("\n\n")
        : `User turned Signable off for ${paper}: nobody signs it any more, so do not ask her for a signature of it.`;
  }
}

/** She unlocked text the member had asked to change, or changed it herself (`isChanged`). */
export function requestGoneText(paper: { id: string; name: string }, asked: readonly LockedChangeAsked[], isChanged: boolean): string {
  const what = asked.some(({ from }) => from !== undefined) ? "change" : "wording";
  const went = `went with ${isChanged ? "the words she changed" : "the lock"}`;
  const gone = asked.length > 1 ? `Your requests ${went} and need no answer any more. They asked for these ${what}s:`
    : `Your request ${went} and needs no answer any more. It asked for this ${what}:`;
  return [
    `User ${isChanged ? "herself changed locked" : "unlocked"} text in the paper "${paper.name}" (artifactId ${paper.id}) that you had asked her to change with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}. ${gone}`,
    ...asked.map(({ from, to }) => (from === undefined ? wording(to) : `${wording(from)}\n${to ? `to become\n${wording(to)}` : "to be taken out"}`)),
    isChanged ? `Read the paper with ${APP_ARTIFACT_READ_TOOL} now: the text reads as she wrote it, and what she locked stays locked. Do not bring back the old words or yours. If her words still have to change, ask for that with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}.`
      : `Read the paper with ${APP_ARTIFACT_READ_TOOL} now: lockedText names what is still locked, and everything else is open. Make the changes you wanted in the open text yourself with ${APP_ARTIFACT_REVISE_TOOL}. ` +
        `If text that is still locked has to change too, ask for that text again with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}.`
  ].join("\n\n");
}
