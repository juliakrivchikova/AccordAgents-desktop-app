import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChatMessage, ChatParticipantSession, ChatSkillMention } from "../../shared/types";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { memoryIndexKey, runtimeConfigVersionFor, warmAgentContextKey } from "./chat/members/roleRuntime";
import { REQUEST_WITHDRAWN } from "./chat/requests/requestAnswers";
import { mergeStoredChatMetadata } from "./chat/store/mergeStoredMetadata";
import { chatConversation, chatMessage, chatParticipant, chatSession, testService, waitFor, writeSkill } from "./chat/test/userSkillsFixtures";
import { UserSkillsService } from "./userSkills";
test("a compaction during a selected skill's workflow: the skill is named again in words after each compaction until the workflow ends", async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), "accordagents-skill-compact-"));
  const homeDir = path.join(tempRoot, "home");
  await writeSkill(path.join(homeDir, ".agents/skills/qa"), "qa", "QA", "Run checks.");
  await writeSkill(path.join(homeDir, ".agents/skills/other"), "other", "Other", "Other checks.");
  try {
    const userSkills = new UserSkillsService({ homeDir });
    const codex = chatParticipant({ id: "codex-1", handle: "codex", kind: "codex-cli" });
    const conversation = chatConversation([codex]);
    conversation.metadata.participantSessions = [{ ...chatSession(codex), sessionId: "codex-s1", roleRuntime: "codex-developer-instructions", runtimeConfigVersion: runtimeConfigVersionFor(codex), instructionsAccessHash: "told-hash" }];
    const searchOpts = { target: { hasClearTargets: true, participantIds: [codex.id], providerKinds: ["codex-cli" as const] }, participantProviderKindById: { [codex.id]: "codex-cli" as const }, runRootByParticipant: { [codex.id]: undefined } };
    const qaSkill = (await userSkills.search({ conversationId: conversation.id, query: "qa", content: "", limit: 5 }, searchOpts)).skills[0]!;
    const otherSkill = (await userSkills.search({ conversationId: conversation.id, query: "other", content: "", limit: 5 }, searchOpts)).skills[0]!;
    const prompts: string[] = []; let nextReply = "Which env?\nSkill paused at required user gate: pick env"; let pendingCompactions = 0; let compactsInTurn = false;
    let duringTurn: (() => Promise<void>) | undefined; // its CLI's report, saved as the turn runs (memberCompactionReported)
    let waitsInCli = false, quiet = false; // its CLI took the message into its queue and has not started on it (quiet: said nothing of it)
    let acp: "takes" | "refuses" | "fails" | undefined; let midTurn: ((options: any) => Promise<void>) | undefined; // over ACP: written, then taken (or not)
    const { service, storage } = testService({ conversation, userSkills, run: async (p, prompt, ...args) => {
      prompts.push(prompt);
      const options = args[4] as { onPromptSent?: (later?: boolean) => void; onPromptTaken?: () => void; warm?: { onMessageWritten?: () => void } } | undefined;
      if (acp) {
        options?.onPromptSent?.(true);
        if (acp === "refuses") return { participant: p, ok: false, content: "", error: "429 Too Many Requests", durationMs: 1 };
        options?.onPromptTaken?.(); await midTurn?.(options);
        if (acp === "fails") return { participant: p, ok: false, content: "", error: "model overloaded", durationMs: 1 };
      } else if (waitsInCli) options?.warm?.onMessageWritten?.(); else if (!quiet) options?.onPromptSent?.();
      // Its CLI compacts during this turn.
      if (compactsInTurn) { compactsInTurn = false; pendingCompactions += 1; await duringTurn?.(); }
      return { participant: p, ok: true, content: nextReply, durationMs: 1 };
    } });
    chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
    chatParts(service).memberSessions.memoryAccess = () => ({ memory: async () => ({ ok: true, value: { notes: [], picks: false, total: 0, omitted: 0 } }) as never });
    const runner = chatDependencies(service).cliRunner as any;
    runner.takeMemberCompactions = () => { const n = pendingCompactions; pendingCompactions = 0; return n; };
    runner.hasMemberCompactions = () => pendingCompactions > 0;
    const send = async (runId: string, content: string, skillMentions?: ChatSkillMention[]) => {
      const before = prompts.length;
      await service.sendMessage({ conversationId: conversation.id, runId, content, targetParticipantIds: [codex.id], ...(skillMentions ? { skillMentions } : {}) });
      await waitFor(() => prompts.length > before && storage.current.metadata.running !== true);
      return prompts.at(-1)!;
    };
    const stored = () => (storage.current.metadata.participantSessions as ChatParticipantSession[])[0]!;
    const sessions = chatParts(service).memberSessions;
    const key = memoryIndexKey(conversation.id, codex.id);
    const access = { agentMode: "default", permissions: codex.permissions };
    const said = { restateKey: key, compactionsAtStart: 0, carriesCurrentAccess: false, carriedMemoryList: false };
    const reminder = /Your context was compacted while you were running the selected skill \/qa \(skill name: qa[^)]*\)\. If you are still in that workflow, read the skill file again and continue from where you stopped \(do not start it over\)/;

    await send("r1", "@codex /qa", [qaSkill]);
    assert.deepEqual(stored().activeSkillMentions?.map((skill) => skill.frontmatterName), ["qa"]);
    // Compacted between its turns (reported, not yet taken): its next prompt says its access again and names the skill
    // in words, never as a line that would start the workflow over.
    pendingCompactions = 1; nextReply = "Asked reviewers, waiting.";
    const afterCompaction = await send("r2", "@codex staging");
    assert.match(afterCompaction, /Your access:/);
    assert.match(afterCompaction, reminder);
    assert.doesNotMatch(afterCompaction, /Selected skill:/);
    // Its list of notes is in its launch instructions, which outlive the compaction.
    assert.deepEqual([sessions.memoryIndexDue.has(key), stored().memoryListDue], [false, undefined]);
    // Said once per compaction; a reply quoting the status line ends nothing.
    nextReply = "I will end with `Skill complete:` once the reviewers answer.\nStill waiting.";
    assert.doesNotMatch(await send("r3", "@codex any news?"), /Your context was compacted/);
    // Nor does a last line that quotes it.
    nextReply = "The reviewers wrote:\n> Skill complete: qa verified";
    await send("r3b", "@codex what did they say?");
    assert.deepEqual(stored().activeSkillMentions?.map((skill) => skill.frontmatterName), ["qa"]);
    pendingCompactions = 1; nextReply = "Waiting."; quiet = true; // a turn its CLI ended with no word of taking it: said at its end
    assert.match(await send("r4", "@codex now?"), reminder);
    // Its report saved late, after a turn took that compaction: nothing is due twice.
    quiet = false; await chatParts(service).turnPrompt.memberCompactionReported(conversation.id, codex.id);
    assert.doesNotMatch(await send("r4b", "@codex and?"), /Your context was compacted/);
    // A restart: what this device held is gone, the session keeps it; a compaction reported then is saved at once.
    sessions.accessRestateDue.clear(); sessions.skillRestateDue.clear(); sessions.activeSkills.clear(); sessions.memoryIndexDue.clear();
    // With it, how far its CLI's record was read (agy's transcript): after a restart none is counted twice.
    pendingCompactions = 1;
    const readBefore = { ...stored(), transcriptMark: { sessionId: stored().sessionId!, size: 50, at: "2026-01-01T00:00:00.000Z" } };
    runner.memberRecordsMark = () => ({ sessionId: stored().sessionId!, size: 30, at: new Date().toISOString() });
    await chatParts(service).turnPrompt.memberCompactionReported(conversation.id, codex.id);
    await waitFor(() => stored().skillRestateAfterCompaction === true);
    assert.deepEqual([stored().instructionsAccessHash, typeof stored().compactedAt, stored().updatedAt, stored().transcriptMark?.size], ["restate", "string", readBefore.updatedAt, 30]);
    // A copy read before it and saved later (a running turn's end, newer) keeps both its own changes and the marks,
    // and the mark read later (agy rewrote its transcript shorter meanwhile).
    const later = { ...readBefore, updatedAt: new Date(Date.now() + 1000).toISOString(), lastSyncedMessageId: "turn-end" };
    const kept = (mergeStoredChatMetadata(storage.current.metadata, { ...storage.current.metadata, participantSessions: [later] }).participantSessions as ChatParticipantSession[])[0]!;
    assert.deepEqual([kept.lastSyncedMessageId, kept.instructionsAccessHash, kept.skillRestateAfterCompaction, kept.compactedAt, kept.transcriptMark?.size], ["turn-end", "restate", true, stored().compactedAt, 30]);
    delete runner.memberRecordsMark;
    // One read before it and saved with the same time (another member's turn ending; a session never compacted
    // before has no compactedAt) keeps the marks, and the skills as of the compaction.
    const beforeAny: Record<string, unknown> = { ...readBefore, activeSkillMentions: [otherSkill] };
    delete beforeAny.compactedAt;
    const same = (mergeStoredChatMetadata(storage.current.metadata, { ...storage.current.metadata, participantSessions: [beforeAny] }).participantSessions as ChatParticipantSession[])[0]!;
    assert.deepEqual([same.instructionsAccessHash, same.activeSkillMentions?.map((skill) => skill.frontmatterName), same.skillRestateAfterCompaction], ["restate", ["qa"], true]);
    sessions.accessRestateDue.clear(); sessions.skillRestateDue.clear(); sessions.activeSkills.clear();
    const afterRestart = await send("r5", "@codex back");
    assert.match(afterRestart, /Your access:/);
    assert.match(afterRestart, reminder);
    // Its last line ends the workflow: no reminder after the next compaction.
    nextReply = "Done.\n**Skill complete:** qa verified";
    await send("r6", "@codex finish");
    assert.equal(stored().activeSkillMentions, undefined);
    pendingCompactions = 1; nextReply = "Hi.";
    assert.doesNotMatch(await send("r7", "@codex follow-up"), /Your context was compacted/);
    // Another skill: the User's Stop of the member's turn ends it. Its CLI compacts during the skill's first turn: the next turn names it.
    // Its report, saved before that turn ends (a restart then), names the new skill.
    nextReply = "Step 1.\nSkill paused at required user gate: confirm";
    await send("r7b", "@codex /qa", [qaSkill]);
    let savedMidTurn: ChatParticipantSession | undefined;
    duringTurn = async () => { await chatParts(service).turnPrompt.memberCompactionReported(conversation.id, codex.id); savedMidTurn = { ...stored() }; };
    compactsInTurn = true;
    await send("r8", "@codex /other", [otherSkill]);
    assert.deepEqual([savedMidTurn?.activeSkillMentions?.map((skill) => skill.frontmatterName), savedMidTurn?.skillRestateAfterCompaction], [["other"], true]);
    assert.deepEqual(stored().activeSkillMentions?.map((skill) => skill.frontmatterName), ["other"]);
    assert.match(await send("r8b", "@codex yes"), /Your context was compacted while you were running the selected skill \/other/);
    // After a restart: one its CLI recorded since the mark saved on its session (agy's transcript, written as the app
    // closed) is read before the next message is made, that message names the skill again, and the mark read to is saved.
    storage.current.metadata.participantSessions = [{ ...stored(), transcriptMark: { sessionId: stored().sessionId!, size: 10, at: new Date().toISOString() } }];
    runner.memberRecordsMark = (_chat: string, _member: string, saved?: { size: number }) => saved?.size === 10 ? (pendingCompactions += 1, { ...saved, size: 20 }) : saved;
    assert.match(await send("r8c", "@codex next"), /Your context was compacted while you were running the selected skill \/other/);
    assert.equal(stored().transcriptMark?.size, 20);
    const stopped = (reason: unknown, delivered: boolean, promptWritten = delivered) => {
      const live = { ...stored() };
      const stop = new AbortController(); stop.abort(reason);
      chatParts(service).turnPrompt.finishTurnCompactionState(storage.current, codex, live, chatMessage({ content: "@codex go on", createdAt: new Date().toISOString() }), access, {
        ...said, told: delivered, promptDelivered: delivered, promptWritten, completedCleanly: false, signal: stop.signal, runId: "r9" });
      return live.activeSkillMentions?.map((skill) => skill.frontmatterName);
    };
    // Its requester's withdrawal, or a Stop of a message that never reached its CLI, ends nothing; a Stop of one written
    // to its CLI ends the workflow, one over ACP before its CLI began on it too.
    assert.deepEqual([stopped(REQUEST_WITHDRAWN, true), stopped(undefined, false)], [["other"], ["other"]]);
    assert.deepEqual([stopped(undefined, false, true), stopped(undefined, true)], [undefined, undefined]);
    // A /qa turn its CLI started on before /other, ending after it, leaves /other.
    const olderQa = chatMessage({ content: "@codex /qa", metadata: { skillMentions: [qaSkill] } });
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, { ...stored() }, olderQa, access, said, "r10b");
    await send("r10", "@codex /other", [otherSkill]);
    const older = { ...stored() };
    chatParts(service).turnPrompt.finishTurnCompactionState(storage.current, codex, older, olderQa, access, {
      ...said, told: true, promptDelivered: true, replyContent: "Skill complete: qa", completedCleanly: true, runId: "r10b" });
    assert.deepEqual(older.activeSkillMentions?.map((skill) => skill.frontmatterName), ["other"]);
    // A reply its CLI starts on its own (another task) neither ends nor replaces one.
    const resumed = { ...stored() };
    chatParts(service).turnPrompt.finishSelfResumedCompactionState(conversation.id, codex, resumed);
    assert.deepEqual(resumed.activeSkillMentions?.map((skill) => skill.frontmatterName), ["other"]);
    // A turn that threw after a compaction marks its copy newer, so the save keeps the marks.
    const thrown = { ...stored(), updatedAt: "2000-01-01T00:00:00.000Z" };
    pendingCompactions = 1;
    assert.equal(chatParts(service).turnPrompt.noteThrownTurnCompaction(conversation.id, codex, thrown, chatMessage({ content: "@codex x", createdAt: new Date().toISOString() }), true, undefined, "r11"), true);
    assert.deepEqual([thrown.instructionsAccessHash, thrown.skillRestateAfterCompaction, thrown.updatedAt > "2000"], ["restate", true, true]);
    const ahead = { ...stored(), updatedAt: new Date(Date.now() + 60_000).toISOString() }; const was = ahead.updatedAt; pendingCompactions = 1;
    chatParts(service).turnPrompt.noteThrownTurnCompaction(conversation.id, codex, ahead, chatMessage({ content: "@codex y", createdAt: new Date().toISOString() }), true, undefined, "r11b"); assert.ok(ahead.updatedAt > was);
    // A message its CLI queued and has not started on (one withdrawn there): a compaction reported meanwhile saves the skill before it.
    waitsInCli = true; compactsInTurn = true;
    await send("r12", "@codex /qa", [qaSkill]);
    assert.deepEqual(savedMidTurn?.activeSkillMentions?.map((skill) => skill.frontmatterName), ["other"]);
    // A newer message whose skill never reached the CLI changes nothing: the running skill's own end still ends it.
    const finish = (content: string, skill: ChatSkillMention, at: number, reached: boolean, replyContent?: string) => {
      const live = { ...stored() };
      chatParts(service).turnPrompt.finishTurnCompactionState(storage.current, codex, live, chatMessage({ content, metadata: { skillMentions: [skill] }, createdAt: new Date(at).toISOString() }), access, {
        ...said, told: reached, promptDelivered: reached, replyContent, completedCleanly: reached, runId: `f${at}` });
      return live.activeSkillMentions?.map((item) => item.frontmatterName);
    };
    assert.deepEqual([finish("@codex /other", otherSkill, Date.now() + 2000, false), finish("@codex /qa", qaSkill, Date.now() + 1000, true, "Skill complete: qa")], [["qa"], undefined]);
    // Over ACP its CLI says when it took the message: one it answered with an error before it began on it (a 429)
    // leaves the skill; one it began on is the session's, saved then, and a new session's id with its instructions.
    waitsInCli = false; acp = "takes"; nextReply = "Step 1.\nSkill paused at required user gate: confirm";
    const names = () => stored().activeSkillMentions?.map((skill) => skill.frontmatterName);
    await send("r13", "@codex /qa", [qaSkill]);
    acp = "refuses"; await send("r14", "@codex /other", [otherSkill]);
    assert.deepEqual(names(), ["qa"]);
    let midTurnSaved: unknown[] = [];
    midTurn = async (options) => {
      await waitFor(() => names()?.[0] === "other").catch(() => undefined);
      options.onSessionId("codex-s2", "prompt-fallback");
      await waitFor(() => stored().sessionId === "codex-s2").catch(() => undefined);
      midTurnSaved = [names(), stored().roleRuntime];
    };
    acp = "takes"; await send("r15", "@codex /other", [otherSkill]);
    assert.deepEqual(midTurnSaved, [["other"], "prompt-fallback"]);
    // One its CLI began on and that then failed said what it carried (its instructions, a compaction's reminders), saved
    // as the CLI began on it with how far its record was read: neither the next turn nor a restart says it again.
    pendingCompactions = 1; await chatParts(service).turnPrompt.memberCompactionReported(conversation.id, codex.id);
    runner.memberRecordsMark = () => ({ sessionId: stored().sessionId!, size: 30, at: new Date().toISOString() });
    midTurn = async () => {
      await waitFor(() => stored().instructionsAccessHash !== "restate").catch(() => undefined);
      midTurnSaved = [stored().instructionsAccessHash === "restate", stored().skillRestateAfterCompaction, stored().transcriptMark?.size];
    };
    storage.current.metadata.participantSessions = [{ ...stored(), runtimeConfigVersion: 0 }];
    acp = "fails"; const failedPrompt = await send("r16", "@codex continue");
    assert.deepEqual([/Answer directly/, /selected skill \/other/].map((said) => said.test(failedPrompt)), [true, true]);
    acp = "takes"; midTurn = undefined;
    assert.deepEqual([midTurnSaved, /Answer directly|Your access:|Your context was compacted/.test(await send("r17", "@codex and now?"))], [[false, undefined, 30], false]);
    // A message waiting behind a turn its CLI compacted in, begun on after: its copy, read before, keeps the marks.
    const waiting = { ...stored() }; const since = chatParts(service).turnPrompt.compactionCounts.get(key) ?? 0;
    pendingCompactions = 1; await chatParts(service).turnPrompt.memberCompactionReported(conversation.id, codex.id);
    chatParts(service).turnPrompt.noteMemberCompactions(conversation.id, codex, { ...stored() });
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, waiting, chatMessage({ content: "@codex /qa", metadata: { skillMentions: [qaSkill] } }), access, { ...said, compactionsAtStart: since }, "r18");
    await waitFor(() => names()?.[0] === "qa").catch(() => undefined);
    assert.deepEqual([names(), stored().instructionsAccessHash, stored().skillRestateAfterCompaction], [["qa"], "restate", true]);
    // A compaction counted as its CLI began on a skill's first message (none before): saved as due then.
    sessions.activeSkills.clear(); sessions.skillRestateDue.clear(); storage.current.metadata.participantSessions = [{ ...stored(), activeSkillMentions: undefined, skillRestateAfterCompaction: undefined }];
    const before = chatParts(service).turnPrompt.compactionCounts.get(key) ?? 0; pendingCompactions = 1;
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, { ...stored() }, chatMessage({ content: "@codex /other", metadata: { skillMentions: [otherSkill] } }), access, { ...said, compactionsAtStart: before }, "r19");
    await waitFor(() => names()?.[0] === "other").catch(() => undefined); assert.deepEqual([names(), stored().skillRestateAfterCompaction], [["other"], true]);
    // Send now: its CLI began on a message carrying that reminder, with no compaction since, while the turn it was sent
    // into (compacted in) ran on; that turn's end makes nothing due again.
    const turnA = { ...stored() }; const aMessage = chatMessage({ content: "@codex go on", createdAt: new Date().toISOString() });
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, turnA, aMessage, access, { ...said, compactionsAtStart: before + 1 }, "r20");
    pendingCompactions = 1; chatParts(service).turnPrompt.noteMemberCompactions(conversation.id, codex, { ...stored() });
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, { ...stored() }, chatMessage({ content: "@codex now" }), access, { ...said, compactionsAtStart: before + 2, namedSkills: [otherSkill.skillId] }, "r21");
    chatParts(service).turnPrompt.finishTurnCompactionState(storage.current, codex, turnA, aMessage, access, {
      ...said, compactionsAtStart: before + 1, told: true, promptDelivered: true, promptWritten: true, replyContent: "Working.", completedCleanly: true, runId: "r20" });
    assert.deepEqual([sessions.skillRestateDue.has(key), turnA.skillRestateAfterCompaction], [false, undefined]);
    // Before a message is made, how far an Antigravity session's record was read (from its end, with no mark) is saved:
    // only that, not what the turn has not done yet (instructions it refreshed but its CLI does not have yet).
    runner.memberRecordsMark = (_c: string, _m: string, saved?: unknown, fromEndOf?: string) => saved ?? (fromEndOf ? { sessionId: fromEndOf, size: 40, at: new Date().toISOString() } : undefined);
    const live = async () => ((await chatParts(service).store.requireChat(conversation.id)).metadata.participantSessions as ChatParticipantSession[])[0]!;
    const settled = async () => { await chatParts(service).store.withChatMutation(await chatParts(service).store.requireChat(conversation.id), () => undefined); await chatParts(service).store.waitForQueuedSave(conversation.id); };
    await settled(); delete (await live()).transcriptMark; delete stored().transcriptMark;
    // As after a restart (nothing read on this device yet): the list of notes due on the session stays due through it.
    chatParts(service).turnPrompt.marksRead.clear(); sessions.memoryListDue.clear(); stored().memoryListDue = true;
    const agyCopy = { ...stored(), runtimeConfigVersion: 999 };
    await chatParts(service).turnPrompt.prepareCompactionRestate(storage.current, { ...codex, kind: "gemini-cli" }, agyCopy, chatMessage(), true, "r22");
    assert.deepEqual([stored().transcriptMark?.size, stored().runtimeConfigVersion === 999, stored().memoryListDue], [40, false, true]);
    // One stored meanwhile (read further) is kept, not replaced by this copy's.
    stored().transcriptMark = { ...stored().transcriptMark!, size: 50, at: new Date(Date.now() + 60_000).toISOString() }; delete agyCopy.transcriptMark;
    await chatParts(service).turnPrompt.prepareCompactionRestate(storage.current, { ...codex, kind: "gemini-cli" }, agyCopy, chatMessage(), true, "r23");
    await settled(); assert.equal(stored().transcriptMark?.size, 50);
    // A copy read while they were due, saved after a message said them (its own turn ended unbegun): it says them said.
    pendingCompactions = 1; chatParts(service).turnPrompt.noteMemberCompactions(conversation.id, codex, { ...stored() });
    const stale = { ...stored(), instructionsAccessHash: "restate", skillRestateAfterCompaction: true }, now = { ...said, compactionsAtStart: chatParts(service).turnPrompt.compactionCounts.get(key) };
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, { ...stored() }, chatMessage({ content: "@codex and" }), access, { ...now, carriesCurrentAccess: true, namedSkills: [otherSkill.skillId] }, "q3");
    chatParts(service).turnPrompt.finishTurnCompactionState(storage.current, codex, stale, chatMessage({ content: "@codex next" }), access, { ...now, told: false, promptDelivered: false, promptWritten: true, completedCleanly: false, runId: "q2" });
    assert.deepEqual([stale.instructionsAccessHash === "restate", stale.skillRestateAfterCompaction], [false, undefined]);
    // A copy saved as its CLI began on a message is newer than the one stored (one saved in the same millisecond too).
    await settled(); const future = new Date(Date.now() + 60_000).toISOString(); stored().updatedAt = future;
    chatParts(service).turnPrompt.promptReachedCli(storage.current, codex, { ...stored() }, chatMessage({ content: "@codex z" }), access, now, "q4");
    await settled(); assert.ok(stored().updatedAt! > future);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});

test("a session's broken skill record is dropped, not built into a reminder; a list given in a message is due after a compaction until a turn carrying it reached the CLI", async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), "accordagents-skill-compact-bad-"));
  try {
    const userSkills = new UserSkillsService({ homeDir: path.join(tempRoot, "home") });
    const codex = chatParticipant({ id: "codex-1", handle: "codex", kind: "codex-cli" });
    const conversation = chatConversation([codex]);
    conversation.metadata.participantSessions = [{
      ...chatSession(codex), sessionId: "codex-s1", runtimeConfigVersion: runtimeConfigVersionFor(codex), instructionsAccessHash: "told-hash",
      activeSkillMentions: [{} as ChatSkillMention], skillRestateAfterCompaction: true
    }];
    const prompts: string[] = []; let reached = false;
    const { service, storage } = testService({ conversation, userSkills, run: async (p, prompt, ...args) => {
      prompts.push(prompt);
      if (reached) (args[4] as { onPromptSent?: () => void } | undefined)?.onPromptSent?.();
      return reached ? { participant: p, ok: true, content: "Ok.", durationMs: 1 } : { participant: p, ok: false, content: "", error: "rate limit", durationMs: 1 };
    } });
    chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
    chatParts(service).memberSessions.memoryAccess = () => ({ memory: async () => ({ ok: true, value: { notes: [], picks: false, total: 0, omitted: 0 } }) as never });
    const send = async (runId: string, content: string) => {
      const before = prompts.length;
      await service.sendMessage({ conversationId: conversation.id, runId, content, targetParticipantIds: [codex.id] });
      await waitFor(() => prompts.length > before && storage.current.metadata.running !== true);
      return prompts.at(-1)!;
    };
    const stored = () => (storage.current.metadata.participantSessions as ChatParticipantSession[])[0]!;
    // The prompt fallback: its list came in a message, and a compaction took it.
    chatParts(service).turnPrompt.markSessionCompacted(conversation.id, codex.id, storage.current.metadata.participantSessions[0] as ChatParticipantSession);
    assert.doesNotMatch(await send("r1", "@codex hello"), /Your context was compacted while you were running/);
    assert.equal(stored().activeSkillMentions, undefined);
    // That turn never reached the CLI: the list is still due, on the session too.
    assert.match(prompts.at(-1)!, /Long-term memory/);
    assert.equal(stored().memoryListDue, true);
    reached = true;
    assert.match(await send("r2", "@codex again"), /Long-term memory/);
    assert.equal(stored().memoryListDue, undefined);
    assert.doesNotMatch(await send("r3", "@codex and again"), /Long-term memory \(notes/);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});

/** A Claude Code member whose home holds the skills /qa and /other, its CLI run by `run`. */
async function claudeWithSkills(prefix: string, sessionFields: Partial<ChatParticipantSession>, run: Parameters<typeof testService>[0]["run"]) {
  const tempRoot = await mkdtemp(path.join(tmpdir(), prefix)), homeDir = path.join(tempRoot, "home");
  await writeSkill(path.join(homeDir, ".claude/skills/qa"), "qa", "QA", "Run checks.");
  await writeSkill(path.join(homeDir, ".claude/skills/other"), "other", "Other", "Other checks.");
  const userSkills = new UserSkillsService({ homeDir }), claude = chatParticipant({ id: "claude-1", handle: "claude", kind: "claude-code" }), conversation = chatConversation([claude]);
  conversation.metadata.participantSessions = [{ ...chatSession(claude), sessionId: "claude-s1", runtimeConfigVersion: runtimeConfigVersionFor(claude), ...sessionFields }];
  const searchOpts = { target: { hasClearTargets: true, participantIds: [claude.id], providerKinds: ["claude-code" as const] }, participantProviderKindById: { [claude.id]: "claude-code" as const }, runRootByParticipant: { [claude.id]: undefined } };
  const [qa, other] = await Promise.all(["qa", "other"].map(async (query) => (await userSkills.search({ conversationId: conversation.id, query, content: "", limit: 5 }, searchOpts)).skills[0]!));
  const { service, storage } = testService({ conversation, userSkills, run });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  chatParts(service).memberSessions.memoryAccess = () => ({ memory: async () => ({ ok: true, value: { notes: [], picks: false, total: 0, omitted: 0 } }) as never });
  const stored = () => (storage.current.metadata.participantSessions as ChatParticipantSession[])[0]!;
  return { tempRoot, claude, conversation, qa, other, service, storage, stored, key: memoryIndexKey(conversation.id, claude.id) };
}

test("the session's skill follows the order its CLI started on the messages, not the order they were written; a reply that never reached it sets none", async () => {
  let startsWithoutProcess = false, writtenThenFails = false;
  const { tempRoot, claude, conversation, qa: qaSkill, other: otherSkill, service, storage, stored } = await claudeWithSkills("accordagents-skill-order-", { roleRuntime: "claude-agent" }, async (p, _prompt, ...args) => {
    const options = args[4] as { onPromptTaken?: () => void; warm?: { onReplyStarted?: () => void; onMessageWritten?: () => void } } | undefined;
    // A new Claude process says its reply starts before it exists (its app tool grant); this one then fails to start.
    options?.warm?.onReplyStarted?.();
    if (startsWithoutProcess) return { participant: p, ok: false, content: "", error: "claude warm process exited with code 1", durationMs: 1 };
    options?.warm?.onMessageWritten?.();
    if (writtenThenFails) return { participant: p, ok: false, content: "", error: "write EPIPE", durationMs: 1 }; // ended before its step began
    options?.onPromptTaken?.();
    return { participant: p, ok: true, content: "Step 1.\nSkill paused at required user gate: confirm", durationMs: 1 };
  });
  try {
    const skills = (session: ChatParticipantSession) => session.activeSkillMentions?.map((skill) => skill.frontmatterName);
    await service.sendMessage({ conversationId: conversation.id, runId: "r1", content: "@claude /qa", targetParticipantIds: [claude.id], skillMentions: [qaSkill] });
    await waitFor(() => storage.current.metadata.running !== true && skills(stored())?.[0] === "qa");
    // A process that never started never had /other: /qa stays.
    startsWithoutProcess = true;
    await service.sendMessage({ conversationId: conversation.id, runId: "r2", content: "@claude /other", targetParticipantIds: [claude.id], skillMentions: [otherSkill] });
    await waitFor(() => storage.current.metadata.running !== true && storage.current.messages.some((message: { status?: string }) => message.status === "error"));
    assert.deepEqual(skills(stored()), ["qa"]);
    // Nor did one whose message was written and that ended before its step began.
    startsWithoutProcess = false; writtenThenFails = true;
    await service.sendMessage({ conversationId: conversation.id, runId: "r2b", content: "@claude /other", targetParticipantIds: [claude.id], skillMentions: [otherSkill] });
    await waitFor(() => storage.current.metadata.running !== true && storage.current.messages.filter((message: { status?: string }) => message.status === "error").length === 2);
    assert.deepEqual(skills(stored()), ["qa"]);

    // Send now: its CLI starts on a newer message, then on a /qa written before it: /qa is the skill, even after /other.
    const turnPrompt = chatParts(service).turnPrompt;
    const key = memoryIndexKey(conversation.id, claude.id);
    const at = (seconds: number) => new Date(Date.parse("2026-02-01T00:00:00.000Z") + seconds * 1000).toISOString();
    const qaFirst = chatMessage({ id: "qa-written-first", content: "@claude /qa", metadata: { skillMentions: [qaSkill] }, createdAt: at(1) });
    const turn = (session: ChatParticipantSession, message: ReturnType<typeof chatMessage>, runId: string) => {
      const said = { restateKey: key, compactionsAtStart: 0, carriesCurrentAccess: false, carriedMemoryList: false };
      turnPrompt.promptReachedCli(storage.current, claude, session, message, { agentMode: "default", permissions: claude.permissions }, said, runId);
      turnPrompt.finishTurnCompactionState(storage.current, claude, session, message, { agentMode: "default", permissions: claude.permissions }, {
        ...said, told: true, promptDelivered: true, replyContent: "Working.", completedCleanly: true, runId });
      return skills(session);
    };
    chatParts(service).memberSessions.activeSkills.clear();
    const plain = { ...stored() };
    delete plain.activeSkillMentions;
    assert.deepEqual([turn(plain, chatMessage({ id: "sent-now", content: "@claude add tests", createdAt: at(2) }), "s1"), turn(plain, qaFirst, "s2")], [undefined, ["qa"]]);
    chatParts(service).memberSessions.activeSkills.clear();
    const selected = { ...plain };
    delete selected.activeSkillMentions;
    assert.deepEqual([turn(selected, chatMessage({ id: "sent-now-other", content: "@claude /other", metadata: { skillMentions: [otherSkill] }, createdAt: at(2) }), "s3"), turn(selected, qaFirst, "s4")], [["other"], ["qa"]]);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});

test("after a compaction every message made before its CLI begins on one says it again, in any order; one made while a message selecting a skill waits names that skill too", async () => {
  const prompts = new Map<string, string>(), gates = new Map<string, () => void>(), runIds = new Map<string, string>(); let pending = 0, held: (() => void) | undefined;
  // Its instructions came in its first message (prompt fallback): its list of notes is due after a compaction too.
  const { tempRoot, claude, conversation, qa, other, service, storage, stored, key } = await claudeWithSkills("accordagents-skill-ahead-", { roleRuntime: "prompt-fallback", instructionsAccessHash: "told-hash" }, async (p, prompt, ...args) => {
    const [signal, options] = [args[3] as AbortSignal | undefined, args[4] as { onPromptTaken?: () => void; warm?: { onReplyStarted?: () => void; onMessageWritten?: () => void } }];
    const word = [...prompt.matchAll(/@claude (\w+)/g)].at(-1)?.[1] ?? ""; // its own message, after any it has not seen
    prompts.set(word, prompt); runIds.set(word, [...chatParts(service).activeRuns.activeRunIds].find((id) => ![...runIds.values()].includes(id))!);
    if (word === "lima") return { participant: p, ok: false, content: "", error: "claude warm process exited with code 1", durationMs: 1 }; // never written
    options.warm?.onReplyStarted?.(); options.warm?.onMessageWritten?.(); // written to its CLI, waiting there until begun on
    await new Promise<void>((resolve) => { gates.set(word, resolve); signal?.addEventListener("abort", () => resolve(), { once: true }); });
    if (signal?.aborted) return { participant: p, ok: false, content: "", error: "Stopped", durationMs: 1 };
    options.onPromptTaken?.();
    if (word === "echo") await new Promise<void>((resolve) => { held = resolve; }); // its turn runs on after its CLI began on it
    return { participant: p, ok: true, content: "Step done.\nSkill paused at required user gate: next", durationMs: 1 };
  });
  try {
    const runner = chatDependencies(service).cliRunner as any, sessions = chatParts(service).memberSessions, turnPrompt = chatParts(service).turnPrompt;
    runner.takeMemberCompactions = () => { const n = pending; pending = 0; return n; }; runner.hasMemberCompactions = () => pending > 0;
    const write = async (word: string, skills?: ChatSkillMention[]) => {
      await service.sendMessage({ conversationId: conversation.id, runId: word, content: `@claude ${word}`, targetParticipantIds: [claude.id], ...(skills ? { skillMentions: skills } : {}) });
      await waitFor(() => prompts.has(word)); return prompts.get(word)!;
    };
    const ended = (word: string) => waitFor(() => !chatParts(service).activeRuns.activeRunIds.has(runIds.get(word)!));
    const begin = async (word: string) => { gates.get(word)!(); await ended(word); };
    const says = (prompt: string) => [/Your access:/.test(prompt), /Your context was compacted[^\n]*\/qa \(/.test(prompt), /Your context was compacted[^\n]*\/other \(/.test(prompt), /Long-term memory/.test(prompt)];
    await write("start", [qa]); await begin("start");
    // Compacted: two messages written before its CLI begins on either both say it all; it begins on the second first.
    pending = 1;
    assert.deepEqual([says(await write("alpha")), says(await write("bravo"))], [[true, true, false, true], [true, true, false, true]]);
    await begin("bravo"); await begin("alpha");
    assert.deepEqual(says(await write("charlie")), [false, false, false, false]); await begin("charlie");
    // A copy saved before a message said its access (read while it was due) says it said: no access note from it.
    stored().instructionsAccessHash = "restate";
    assert.deepEqual(says(await write("delta")), [false, false, false, false]); await begin("delta");
    // A message selecting another skill waits; the CLI compacts; a message made meanwhile names both (that one as may have started).
    await write("echo", [other]); pending = 1;
    assert.deepEqual(says(await write("foxtrot")), [true, true, true, true]);
    gates.get("echo")!(); await waitFor(() => held !== undefined); await begin("foxtrot");
    // Its CLI began on it after the compaction, then on foxtrot, which named it: said, while its turn runs on too.
    assert.deepEqual(says(await write("golf")), [false, false, false, false]); await begin("golf"); held!(); await ended("echo");
    // A reminder its CLI took clears only the reminder of the skills it named.
    const said = { restateKey: key, compactionsAtStart: turnPrompt.compactionCounts.get(key), carriesCurrentAccess: false, carriedMemoryList: false };
    const reach = (namedSkills: string[]) => { sessions.skillRestateDue.add(key); turnPrompt.promptReachedCli(storage.current, claude, { ...stored() }, chatMessage({ content: "@claude old" }), { agentMode: "default", permissions: claude.permissions }, { ...said, namedSkills }, namedSkills[0]!); return sessions.skillRestateDue.has(key); };
    assert.deepEqual([reach([qa.skillId]), reach([other.skillId])], [true, false]);
    // Compacted again: one selecting /qa is stopped while it waits; the next, made meanwhile and begun on, said it all.
    pending = 1;
    assert.deepEqual([says(await write("hotel", [qa, other])), says(await write("india"))], [[true, false, false, true], [true, true, true, true]]);
    assert.doesNotMatch(prompts.get("india")!, /selecting[^\n]*\/other \(/); assert.equal(service.cancelRun(runIds.get("hotel")!), true); await begin("india"); // it runs /other: not one that may have started
    assert.deepEqual(says(await write("juliet")), [false, false, false, false]); await begin("juliet");
    // A session replaced (a move brings its own marks): what the new one keeps due is read from it, none of the old one's.
    await chatParts(service).store.waitForQueuedSave(conversation.id); turnPrompt.markSessionCompacted(conversation.id, claude.id, { ...stored() }); sessions.clearReplacedSessionState(conversation.id, claude.id);
    storage.current.metadata.participantSessions = [{ ...stored(), sessionId: "claude-s2", activeSkillMentions: [qa], skillRestateAfterCompaction: true, updatedAt: new Date(Date.now() + 60_000).toISOString() }];
    assert.deepEqual(says(await write("kilo")), [false, true, false, false]); await begin("kilo");
    // One selecting another skill ended before its CLI had it: the next names the session's skill.
    pending = 1; await write("lima", [other]); await ended("lima");
    assert.deepEqual(says(await write("mike")), [true, true, false, true]); await begin("mike");
    // Compacted while its CLI has a /qa message it has not begun on and runs no skill: the next names /qa. A new agy session not named yet may
    // have taken its list in its first message: due too.
    sessions.activeSkills.clear(); sessions.skillRestateDue.clear(); const none = { ...stored(), activeSkillMentions: undefined, skillRestateAfterCompaction: undefined };
    await turnPrompt.prepareCompactionRestate(storage.current, claude, none, chatMessage({ content: "@claude /qa", metadata: { skillMentions: [qa] } }), true, "november");
    chatParts(service).activeRuns.promptSentRunIds.add("november"); turnPrompt.markSessionCompacted(conversation.id, claude.id, none);
    turnPrompt.markSessionCompacted(conversation.id, "agy", { ...none, participantId: "agy", participantKind: "gemini-cli", sessionId: "", roleRuntime: "acp-session-instructions", memoryListDue: undefined });
    assert.match((await turnPrompt.prepareCompactionRestate(storage.current, claude, none, chatMessage({ content: "@claude go" }), true, "oscar")).skillRestateNote, /selecting the skill \/qa \(/);
    assert.equal(sessions.memoryListDue.has(memoryIndexKey(conversation.id, "agy")), true);
    // One its CLI began on after it began on a later one that replaced the skill (Send now) waits no more: never named as one that may start.
    const papa = chatMessage({ content: "@claude /other", metadata: { skillMentions: [other] } }), fresh = { restateKey: key, compactionsAtStart: turnPrompt.compactionCounts.get(key), carriesCurrentAccess: false, carriedMemoryList: false };
    sessions.activeSkills.set(key, { executionSessionId: none.executionSessionId, skills: [qa], since: Number.MAX_SAFE_INTEGER }); await turnPrompt.prepareCompactionRestate(storage.current, claude, none, papa, true, "papa");
    turnPrompt.promptReachedCli(storage.current, claude, none, papa, { agentMode: "default", permissions: claude.permissions }, fresh, "papa"); sessions.skillRestateDue.add(key);
    assert.doesNotMatch((await turnPrompt.prepareCompactionRestate(storage.current, claude, none, chatMessage({ content: "@claude go" }), true, "quebec")).skillRestateNote, /\/other \(/);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});

test("a message for a member whose new session a turn here is starting (Send now, its CLI's queue) goes to that session, as one its CLI holds; after that turn, to one of its own", async () => {
  const prompts = new Map<string, string>(), gates = new Map<string, () => void>(), { tempRoot, claude, conversation, service, storage } = await claudeWithSkills("accordagents-skill-starting-", {}, async (p, prompt, ...args) => {
    const word = [...prompt.matchAll(/@claude (\w+)/g)].at(-1)?.[1] ?? "", warm = (args[4] as { warm?: { onReplyStarted?: () => void; onMessageWritten?: () => void } }).warm; prompts.set(word, prompt);
    warm?.onReplyStarted?.(); warm?.onMessageWritten?.(); await new Promise<void>((resolve) => gates.set(word, resolve)); return { participant: p, ok: true, content: "Ok.", durationMs: 1 }; // its id not named
  });
  try {
    const sessions = chatParts(service).memberSessions, write = async (word: string) => { await service.sendMessage({ conversationId: conversation.id, runId: word, content: `@claude ${word}`, targetParticipantIds: [claude.id] }); await waitFor(() => prompts.has(word)); return /Your access:/.test(prompts.get(word)!); };
    storage.current.metadata.participantSessions = []; assert.deepEqual([await write("one"), await write("two")], [false, true]); // two goes to one's session: no launch of its own says its access
    gates.get("one")!(); gates.get("two")!(); await waitFor(() => storage.current.metadata.running !== true); const started = (await sessions.sessionForParticipant(storage.current, claude, "r3")).session, none = { ...storage.current, metadata: { ...storage.current.metadata, participantSessions: [] } };
    sessions.turnEnded(conversation.id, claude.id, "r3"); assert.notEqual((await sessions.sessionForParticipant(none, claude, "r4")).session.executionSessionId, started.executionSessionId); // never saved: its own
    // One saved before its CLI named it (a first turn that failed, a delegated member's) is starting too, taken by lookups made at once; joined as
    // one its CLI holds once a message of it is in its CLI, after that turn too, never with other settings (its CLI starts again for them).
    const sent = chatParts(service).activeRuns.promptSentRunIds, look = (runId: string, member = claude) => sessions.sessionForParticipant(storage.current, member, runId);
    sessions.turnEnded(conversation.id, claude.id, "r4"); storage.current.metadata.participantSessions = [started]; const [x1, x2] = await Promise.all([look("x1"), look("x2")]);
    sent.add("x1"); sessions.turnEnded(conversation.id, claude.id, "x1"); sent.delete("x1"); const x3 = await look("x3"), x4 = await look("x4", { ...claude, agentMode: "plan" });
    assert.deepEqual([[x2, x3, x4].every((item) => item.session === x1.session), [x1, x2, x3, x4].map((item) => item.joinsStarting), x1.session.participantAgentMode], [true, [undefined, undefined, true, undefined], "plan"]);
    for (const runId of ["x2", "x3", "x4"]) sessions.turnEnded(conversation.id, claude.id, runId); assert.notEqual((await look("x5")).session, x1.session);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});

test("a compaction in a reply the CLI started itself is kept on the member's session when that reply fails", async () => {
  const claude = chatParticipant({ id: "claude-1", handle: "claude", kind: "claude-code" });
  const conversation = chatConversation([claude]);
  conversation.metadata.participantSessions = [{ ...chatSession(claude), sessionId: "claude-s1", instructionsAccessHash: "told-hash" }];
  const { service, storage } = testService({ conversation, userSkills: new UserSkillsService({ homeDir: tmpdir() }), run: async (participant) => ({ participant, ok: true, content: "", durationMs: 1 }) });
  let compactions = 1;
  const runner = chatDependencies(service).cliRunner as unknown as Record<string, unknown>;
  runner.takeMemberCompactions = () => { const taken = compactions; compactions = 0; return taken; };
  runner.hasMemberCompactions = () => compactions > 0;
  chatParts(service).selfResumedTurns.handleSelfResumedTurn(conversation.id, claude.id, {
    attach: async () => ({ participant: claude, ok: false, content: "", error: "API Error: 529", durationMs: 1 })
  } as never);
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.participantId === claude.id && message.status === "error"));
  const [kept] = storage.current.metadata.participantSessions as ChatParticipantSession[];
  assert.deepEqual([kept!.instructionsAccessHash, typeof kept!.compactedAt], ["restate", "string"]);
});

test("an Antigravity or Grok session that took the member's instructions in its first message keeps that over a copy of it read before", () => {
  const base = { participantId: "agy-1", sessionId: "agy-s1", roleRuntime: "acp-session-instructions", updatedAt: "2026-01-01T00:00:00.000Z" };
  const stored = { participantSessions: [{ ...base, roleRuntime: "prompt-fallback", updatedAt: "2026-01-01T00:00:01.000Z" }] };
  const merged = (copy: Record<string, unknown>) => (mergeStoredChatMetadata(stored, { participantSessions: [copy] }).participantSessions as ChatParticipantSession[])[0]!.roleRuntime;
  // Saved later (a reply sent now that failed or was stopped), or at the same time: kept. Another session: its own.
  assert.deepEqual([
    merged({ ...base, updatedAt: "2026-01-01T00:00:02.000Z" }), merged({ ...base, updatedAt: "2026-01-01T00:00:01.000Z" }),
    merged({ ...base, sessionId: "agy-s2", updatedAt: "2026-01-01T00:00:02.000Z" })
  ], ["prompt-fallback", "prompt-fallback", "acp-session-instructions"]);
});

test("agy's and Grok's process is the same whether or not a session's first message carried the instructions (saved mid-turn); Codex's is not", () => {
  const key = (kind: "gemini-cli" | "grok-cli" | "codex-cli", roleRuntime?: "prompt-fallback") => {
    const member = chatParticipant({ kind });
    return warmAgentContextKey(chatConversation([member]), member, { ...chatSession(member), roleRuntime }, "/w", "/w", defaultChatAgentPermissions(), "");
  };
  assert.deepEqual((["gemini-cli", "grok-cli", "codex-cli"] as const).map((kind) => key(kind) === key(kind, "prompt-fallback")), [true, true, false]);
});
