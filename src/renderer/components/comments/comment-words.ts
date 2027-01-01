import { placeWords } from "../../../shared/chatComments";
import { fileBasename } from "../../../shared/filePreview";
import { answerText, answerWords } from "../../../shared/decisionCards";
import { isLockedChange } from "../../../shared/lockedChange";
import type { ChatComment, CommentPlace } from "../../../shared/types";
import { appSentence, t } from "../../lib/i18n";

/** A comment's place in a list, in the User's language; the members read it in English (commentPlaceLabel). */
export function placeLabel(place: CommentPlace): string {
  if (place.kind === "file") return t("{name}, {place}", { name: fileBasename(place.displayPath), place: t(appSentence(place.where)) });
  // To let locked text change the app itself asks.
  if (place.kind === "decision") return isLockedChange(place) ? t(appSentence(place.question)) : place.question;
  return place.picture?.filename ?? t("“{words}”", { words: placeWords(place) });
}

/** A place by itself: a paper's words with its name before them. */
export const placeName = (place: CommentPlace): string =>
  place.kind === "artifact" ? t("{name}, {place}", { name: place.name, place: placeLabel(place) }) : placeLabel(place);

/** What it says: the User's own words, or the option she picked, which the app words where it asks. */
export function commentWords({ place, text }: ChatComment): string {
  if (place.kind !== "decision" || !place.option || !isLockedChange(place)) return text;
  return answerText({ ...answerWords({ place, text }), option: t(appSentence(place.option.label)) });
}
