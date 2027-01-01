import { normalizeArtifactMember } from "../../shared/artifacts";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";

export function validateArtifactCreateToolRequest(args: Record<string, unknown>): string | undefined {
  const initialState = args.initialState;
  if (initialState !== undefined && initialState !== "published" && initialState !== "collecting_drafts") {
    return 'initialState must be "published" or "collecting_drafts".';
  }
  const forbidden = initialState === "collecting_drafts"
    ? ["content", "note", "publish"]
    : ["allowedDraftAuthors", "requiredDraftAuthors", "audiencePolicyByAuthor", "operationId"];
  const mixedField = forbidden.find((field) => Object.prototype.hasOwnProperty.call(args, field));
  return mixedField
    ? `Field "${mixedField}" is not valid for initialState "${initialState ?? "published"}".`
    : undefined;
}

/** A version's words for the User come with the call that publishes it: what
 *  the changes of its Draft said is out of date by then, and the cheaper
 *  models leave out what the tool only asks for. */
export function validateArtifactPublishToolRequest(args: Record<string, unknown>): string | undefined {
  return typeof args.note === "string" && args.note.trim()
    ? undefined
    : "Say in note, in one or two sentences for User in her language, what this version decides and what changed since the one before: she reads it on the card that asks her to sign. Nothing was changed or published.";
}

/** Who signs a new paper of a member's. One the User signs its author signs
 *  too: the cheaper models named her alone, and she had signed a plan its
 *  author never did. */
export function signersOfNewPaper(named: string[] | undefined, author: string): string[] | undefined {
  const signers = named?.map(normalizeArtifactMember);
  return named && signers!.includes(ARTIFACT_USER_MEMBER) && !signers!.includes(normalizeArtifactMember(author)) ? [...named, author] : named;
}
