import assert from "node:assert/strict";
import { test } from "node:test";

import { passageOf } from "./documentText";
import { documentWords } from "./documentWords";
import { ALLOW_LOCKED_CHANGE } from "./lockedChangeWords";
import { paperProgress, type PaperAtHand } from "./paperProgress";
import type { PaperAsRead } from "./paperStatus";
import type { ArtifactLock } from "./types";

const QUESTION = "```decision\nid: day\nquestion: Which day?\noption: Friday\noption: Saturday\n```";
const TEXT = `We leave at nine.\n\n${QUESTION}\n\nTea and bread.`;

const AT = "2027-01-02T12:00:00.000Z";
const lockOn = (content: string, words: string, more: Partial<ArtifactLock> = {}): ArtifactLock => {
  const { text } = documentWords(content);
  const from = text.indexOf(words);
  return { id: words, setAt: AT, passage: passageOf(text, from, from + words.length)!, ...more };
};
const whole = (content: string): ArtifactLock[] => [lockOn(content, "We leave at nine."), lockOn(content, "Tea and bread.")];
const answered = (unsent?: true): PaperAsRead["decisions"] => [{ id: "day", question: "Which day?", answer: { option: "Friday", at: AT, messageId: "m", ...(unsent ? { unsent } : {}) } }];

test("a paper is at 100% only once all of its text is locked and nothing in it waits; until then it says what is left", () => {
  const at = (paper: Partial<PaperAtHand> = {}) => paperProgress({ content: TEXT, decisions: answered(), locks: whole(TEXT), isNewest: true, ...paper });
  const said = (paper?: Partial<PaperAtHand>) => {
    const progress = at(paper);
    return progress && `${progress.percent}: ${progress.left.join(", ")}`;
  };
  assert.equal(said(), "100: ");
  assert.equal(said({ locks: [] }), undefined);
  assert.equal(said({ locks: whole(TEXT).slice(0, 1) }), "54: 1 place not locked");
  assert.equal(said({ decisions: [] }), "99: 1 question");
  assert.equal(said({ decisions: answered(true) }), "99: 1 answer not sent");
  assert.equal(said({ change: { id: "c" } }), "99: 1 change to accept or decline");
  const shown = `${TEXT}\n\n![Map](map.png)`;
  assert.equal(said({ content: shown, locks: whole(shown) }), "99: 1 picture missing");
  const asked = [lockOn(TEXT, "We leave at nine.", { asked: { id: "r", to: "We leave at ten.", by: "main", at: AT } }), whole(TEXT)[1]!];
  assert.equal(said({ locks: asked }), "99: 1 change to locked text");
  const letThrough = [...answered()!, { id: "lock r", question: "Change it?", answer: { option: ALLOW_LOCKED_CHANGE, at: AT, messageId: "m" } }];
  assert.equal(said({ locks: asked, decisions: letThrough }), "99: 1 change to locked text", "its member has not made it yet");
  assert.equal(said({ decisions: answered(), begunAnswers: 1 }), "99: 1 answer not sent", "she is changing it");
  const hers = { change: { id: "c" }, unsentComments: 1, begunComments: 1, openComments: 1, isEdited: true };
  assert.equal(said(hers), "99: 1 change to accept or decline, 2 comments not sent, 1 comment not handled yet, your edit is not saved");
  assert.equal(said({ ...hers, isNewest: false }), "100: ", "what waits in the paper now is not about an older version");
  assert.equal(said({ decisions: [], locks: whole(TEXT).slice(1), openComments: 1 }), "46: 1 place not locked, 1 question, 1 comment not handled yet");
  const done = [{}, { begunComments: 1, begunAnswers: 1, isEdited: true }, { unsentComments: 1, decisions: answered(true) }, { openComments: 1 }, { decisions: [] }, { locks: whole(TEXT).slice(1) }, { locks: asked, decisions: letThrough }].map((paper) => at(paper)!.isDone);
  assert.deepEqual(done, [true, true, true, false, false, false, false], "what has not gone anywhere she may give up");
});
