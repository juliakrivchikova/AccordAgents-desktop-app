import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseSkillFrontmatter, stripOuterMarkdownFence } from "./appSkills";

test("Accord collects blind proposals in parallel with the facilitator's own before canonical v1 and signing", async () => {
  const raw = await readFile(path.join(process.cwd(), "src/main/appSkills/accord/SKILL.md"), "utf8");
  const parsed = parseSkillFrontmatter(stripOuterMarkdownFence(raw));
  const body = parsed.body;

  const create = body.indexOf("**Create the collection.**");
  const participants = body.indexOf("**Request blind Proposals.**");
  const facilitator = body.indexOf("**Submit your own Proposal in the same turn.**");
  const publish = body.indexOf("**Synthesize and publish v1.**");
  const sign = body.indexOf("**Sign.**");
  assert.ok(create > 0 && create < participants);
  assert.ok(participants < facilitator, "participants are requested before the facilitator writes, so both run at once");
  assert.ok(facilitator < publish);
  assert.ok(publish < sign);
  assert.match(body, /Do not wait for their replies:\s+go\s+straight to Step 5 in this same turn/);
  assert.match(body, /Keep the default `resumeRequester: true`: the call returns at once/, "the request must not block the facilitator turn");
  assert.doesNotMatch(body, /timeoutMs: 1000/);
  assert.match(body, /the app refuses to\s+show you one until your own is submitted/);
  assert.match(body, /After the request for Proposals, finish Step 5 before ending the turn/);
  assert.doesNotMatch(body, /submit first, before requesting participants/);
  assert.doesNotMatch(body, /Resume from the first incomplete author/);

  assert.match(body, /initialState: "collecting_drafts"/);
  assert.match(body, /User can\s+always read every Proposal/);
  assert.match(body, /peers cannot read one\s+another's Proposals/);
  assert.match(body, /must\s+never contain its content, snippets, readers, or summaries/);
  assert.match(body, /the app records every submitted Proposal as\s+a source it was written from/);
  assert.match(body, /Authorship of a Proposal is provenance, never approval\s+and never a signature/);
  assert.match(body, /accord:<chatThreadRootId>:create/);
  assert.match(body, /assert the normalized audience policy before any\s+participant request/);
  assert.match(body, /selected participant can read another\s+participant's Proposal/);
  assert.match(body, /assert its\s+actual `effectiveReaders` set/);
  assert.match(body, /Policy intent alone is not\s+sufficient evidence/);
  assert.match(body, /Do not include its content, snippets, readers, summary/);
  assert.doesNotMatch(body, /skip this independent\s+review round/);
});

test("Accord treats a signature with document-directed findings as a correction, not completion", async () => {
  const raw = await readFile(path.join(process.cwd(), "src/main/appSkills/accord/SKILL.md"), "utf8");
  const parsed = parseSkillFrontmatter(stripOuterMarkdownFence(raw));
  const body = parsed.body;

  // Core rule: a signature means correct and complete with no changes
  // requested; signing while requesting changes is the signer's violation.
  assert.match(body, /A signature is the signer's binding statement that the resolution is correct and\s+complete and that they request no changes/);
  assert.match(body, /Signing while\s+requesting any change is a protocol violation by the signer/);
  // Verify step: requested changes block completion regardless of signatures.
  assert.match(body, /if any reply requests\s+changes to\s+the resolution's text/);
  assert.match(body, /the\s+round is not complete regardless of signatures/);
  assert.match(body, /no\s+reply from its sign round requested changes/);
  // Approval prompt: three explicit outcomes with the litmus test, and the
  // reviewer must enumerate before deciding, what can go included.
  assert.match(body, /Answer four questions explicitly in your reply before deciding/);
  assert.match(body, /2\. What can be removed from the document's text\?/);
  assert.match(body, /- Approve — all four answers are clean: sign the current version\./);
  assert.match(body, /- Amend — something belongs in the document or can go from it: do not sign/);
  assert.match(body, /- Dispute — a commitment, or how a concern was handled, is wrong: do not sign/);
  // Members sign the thing agreed itself, whole (a plan: the whole plan, never
  // "version N of another document is right"); the rest is the unsigned
  // rationale (the User, 2026-12-22).
  assert.match(body, /The resolution's content is the thing agreed itself,\s+whole\./);
  assert.match(body, /When the Accord agrees a document such as a plan, it is the whole\s+document\./);
  assert.match(body, /Never a statement that another document or another Accord's version\s+is right, and never a list of changes to it\./);
  assert.match(body, /Either revise that same\s+document and collect new signatures on its new version, or start a new Accord\s+whose new document holds the whole updated text\./);
  // A Proposal is the whole answer in the final document's form, and one that
  // misses the subject goes back to its author once before synthesis.
  assert.match(body, /your complete answer to the subject, in the\s+form the final document will take\./);
  assert.match(body, /it is the whole document, ready to be signed, not\s+questions, requirements or notes about it\./);
  assert.match(body, /Before you synthesize,\s+check every submitted Proposal against the subject\./);
  assert.match(body, /ask its author\s+once to replace it with one that does\./);
  // A replacement that still misses it does not stall the Accord (the User,
  // 2026-12-22): v1 goes out without it and its author still signs.
  assert.match(body, /If the replacement still does not answer it, go on without it/);
  // The update rule is decided before a launch, beside the start-Accord rule,
  // not inside the launched flow that always collects drafts first.
  assert.ok(body.indexOf("**Updating an agreed document.**") < body.indexOf("## Core Rules"));
  assert.match(body, /`app_paper_set_rationale`/);
  assert.match(body, /A revision\s+replaces the text a finding is about instead of adding to it/);
  assert.match(body, /`Subject` is the Accord's subject word for word/);
  assert.doesNotMatch(body, /complete proposal|Reasoning \/ Dispositions|substantive concern/);
  assert.match(body, /Sign only if you request no changes: a signature states the resolution is correct\s+and complete/);
  // Findings are paper content, not chat content.
  assert.match(body, /Review findings follow the same rule as Proposals: they live in the paper, never\s+only in chat/);
  assert.match(body, /A finding that\s+exists only in a chat reply is an unfinished round/);
});
