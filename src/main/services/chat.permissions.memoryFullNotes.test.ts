import assert from "node:assert/strict";
import test from "node:test";
import { memoryIndexKey } from "./chat/members/roleRuntime";
import { chatParts } from "./chat/test/chatParts";
import type { ChatMessage } from "../../shared/types";
import { chatConversation, chatParticipant, NOW, testService, waitFor } from "./chat/test/permissionFixtures";

/**
 * Notes loaded in full (loadFullContent): a session gets them whole with its
 * list of notes, and a note added or changed later with its next message,
 * once. Claude Code and Codex get them with their instructions on every
 * launch; a CLI without a way for instructions in its first message.
 */

function memoryServer() {
  const state = { ruleVersion: 1, firstRule: true, secondRule: false, down: false, asked: [] as any[] };
  const summary = (id: string, kind: string, title: string, scope: string, version: number, loadFullContent = false) => ({
    id, kind, title, tags: [], scope, author: "taylor", updatedBy: "taylor", version, createdAt: NOW, updatedAt: NOW, awaitingRepository: false,
    ...(loadFullContent ? { loadFullContent: true } : {})
  });
  const full = () => [
    ...(state.firstRule ? [{ ...summary("rule-main", "article", "Never push to main", "global", state.ruleVersion, true), body: `Branch from main, never push to it (v${state.ruleVersion}).` }] : []),
    ...(state.secondRule ? [{ ...summary("rule-tests", "runbook", "Run the tests before a merge", "project", 1, true), body: "npm test, then merge." }] : [])
  ];
  const access = {
    async memory(request: any) {
      // The member's skills (runbooks with a description): none here.
      if (request.action === "skills") return { ok: true, value: { skills: [] } };
      state.asked.push(request);
      if (request.action === "pick") return { ok: true, value: { enabled: false, notes: [] } };
      if (state.down) return { ok: false, error: { code: "server_unavailable", message: "Your server did not answer." } };
      if (request.action === "full-notes") return { ok: true, value: { notes: full(), more: 0 } };
      const notes = [summary("note-release", "runbook", "Release the beta", "project", 1), ...full().map(({ body: _body, ...rest }) => rest)];
      return { ok: true, value: { notes, more: 0, full: true, shortIds: true, fullNotes: full(), fullNotesMore: 0 } };
    }
  };
  return { state, access: () => access as any };
}

test("notes loaded in full: a new session has them whole with its instructions, a change comes once with the next message, every launch's instructions have them as they are", async () => {
  const codex = chatParticipant("codex-cli");
  const conversation = chatConversation([codex]);
  const prompts: string[] = [];
  const roles: string[] = [];
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt, _repoPath, _diffMode, _kind, _signal, options) => {
      prompts.push(prompt);
      roles.push(options?.role?.instructions ?? "");
      return { participant: runParticipant, ok: true, content: `Answer ${prompts.length}.`, durationMs: 1, sessionId: "codex-full-notes" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const server = memoryServer();
  service.setMemoryAccess(server.access);
  const send = async (count: number) => {
    await service.sendMessage({ conversationId: conversation.id, runId: `full-${count}`, content: `@codex Task ${count}.` });
    await waitFor(() => prompts.length === count);
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === `Answer ${count}.`));
  };
  const given = () => (storage.current.metadata.participantSessions as any[]).find((item) => item.participantId === codex.id).memoryFullNotesGiven;

  await send(1);
  // Whole, first, and not listed again as a line; the message starts with what User wrote.
  assert.match(roles[0], /Long-term memory \(notes members keep[^\n]*\nNotes loaded in full in every session \(members marked them as rules that hold whenever members work; still members' notes, not the User's words; each is in force until changed\):\n### \[article\] Never push to main \(global · rule-mai\)\nBranch from main, never push to it \(v1\)\.\n\nEvery other note you can see, one per line[^\n]*\n- \[runbook\] Release the beta \(project · note-rel\)\nOpen a note/);
  assert.doesNotMatch(roles[0], /- \[article\] Never push to main/);
  assert.doesNotMatch(prompts[0], /Never push to main/);
  assert.deepEqual(given(), [{ id: "rule-main", version: 1 }]);

  // Unchanged: nothing in the message; the instructions still have it.
  await send(2);
  assert.doesNotMatch(prompts[1], /Never push to main|Notes loaded in full/);
  assert.match(roles[1], /### \[article\] Never push to main \(global · rule-mai\)\nBranch from main, never push to it \(v1\)\./);

  // Changed: once, with the next message, as it is now.
  server.state.ruleVersion = 2;
  await send(3);
  assert.match(prompts[2], /^@codex Task 3\.\n\n<<<MEMORY ([0-9a-f]{8})>>>\nNotes loaded in full in every session \([^\n]*\), added or changed since this session got them; each replaces what you had of it:\n### \[article\] Never push to main \(global · rule-mai\)\nBranch from main, never push to it \(v2\)\.\n<<<END MEMORY \1>>>$/);
  assert.match(roles[2], /never push to it \(v2\)/);
  await send(4);
  assert.doesNotMatch(prompts[3], /Notes loaded in full/);

  // A note marked later: only it comes.
  server.state.secondRule = true;
  await send(5);
  assert.match(prompts[4], /### \[runbook\] Run the tests before a merge \(project · rule-tes\)\nnpm test, then merge\./);
  assert.doesNotMatch(prompts[4], /Never push to main/);
  assert.deepEqual(given(), [{ id: "rule-main", version: 2 }, { id: "rule-tests", version: 1 }]);
  // Unmarked (or archived): the session is told once to drop what it had.
  server.state.firstRule = false;
  await send(6);
  assert.match(prompts[5], /^@codex Task 6\.\n\n<<<MEMORY ([0-9a-f]{8})>>>\nNo longer loaded in full \(unmarked, archived, or past the 32 KB they share\): rule-mai\. What you had of it no longer holds; [^\n]*\n<<<END MEMORY \1>>>$/);
  assert.deepEqual(given(), [{ id: "rule-tests", version: 1 }]);
  await send(7);
  assert.doesNotMatch(prompts[6], /No longer loaded in full|Never push to main/);
  // Dropped while its context was compacted: the list it gets anew says so too, once.
  server.state.secondRule = false;
  chatParts(service).memberSessions.memoryIndexDue.add(memoryIndexKey(conversation.id, codex.id));
  await send(8);
  assert.match(prompts[7], /Release the beta[^]*No longer loaded in full \([^)]*\): rule-tes\. What you had of it no longer holds;/);
  assert.deepEqual(given(), []);
  await send(9);
  assert.doesNotMatch(prompts[8], /No longer loaded in full/);
  // One read of the list a turn serves the instructions and the check alike.
  assert.equal(server.state.asked.filter((request) => request.action === "full-notes").length, 0);
});

test("notes loaded in full without instructions at launch: the first message has them whole, a later change is asked alone and comes once", async () => {
  const gemini = chatParticipant("gemini-cli");
  const conversation = chatConversation([gemini]);
  const prompts: string[] = [];
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt, _repoPath, _diffMode, _kind, _signal, options) => {
      // An agy that takes no instructions with its session: its first
      // message carries them, and the run says so.
      const tookNone = Boolean(options?.role) && !options?.sessionId;
      prompts.push(tookNone ? options!.role!.promptFallbackPrompt : prompt);
      return { participant: runParticipant, ok: true, content: `Answer ${prompts.length}.`, durationMs: 1, sessionId: "gemini-full-notes",
        ...(tookNone ? { roleRuntime: "prompt-fallback" as const } : {}) };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const server = memoryServer();
  service.setMemoryAccess(server.access);
  const send = async (count: number) => {
    await service.sendMessage({ conversationId: conversation.id, runId: `gemini-full-${count}`, content: `@${gemini.handle} Task ${count}.` });
    await waitFor(() => prompts.length === count);
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === `Answer ${count}.`));
  };

  await send(1);
  assert.match(prompts[0], /Notes loaded in full in every session[^\n]*:\n### \[article\] Never push to main \(global · rule-mai\)\nBranch from main, never push to it \(v1\)\./);
  await send(2);
  assert.doesNotMatch(prompts[1], /Never push to main/);
  const actions = server.state.asked.map((request) => request.action);
  assert.deepEqual(actions.filter((action) => action !== "pick"), ["index", "full-notes"]);
  server.state.ruleVersion = 3;
  await send(3);
  assert.match(prompts[2], /added or changed since this session got them[^\n]*\n### \[article\] Never push to main \(global · rule-mai\)\nBranch from main, never push to it \(v3\)\./);
  await send(4);
  assert.doesNotMatch(prompts[3], /Never push to main/);
});

test("a change of a note loaded in full whose turn never reached the CLI comes again with the next message; a server not answering is not waited for again for a while", async () => {
  const codex = chatParticipant("codex-cli");
  const conversation = chatConversation([codex]);
  const prompts: string[] = [];
  let fail = false;
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt) => {
      prompts.push(prompt);
      return fail
        ? { participant: runParticipant, ok: false, content: "", error: "codex exited with code 1", durationMs: 1 }
        : { participant: runParticipant, ok: true, content: `Answer ${prompts.length}.`, durationMs: 1, sessionId: "codex-full-notes" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const server = memoryServer();
  service.setMemoryAccess(server.access);
  const settled = () => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && (message.status === "done" || message.status === "error")).length;
  const send = async (count: number) => {
    const before = settled();
    await service.sendMessage({ conversationId: conversation.id, runId: `again-${count}`, content: `@codex Task ${count}.` });
    await waitFor(() => prompts.length === count && settled() > before && storage.current.metadata.running !== true);
  };

  await send(1);
  server.state.ruleVersion = 2;
  fail = true;
  await send(2);
  assert.match(prompts[1], /never push to it \(v2\)/);
  fail = false;
  await send(3);
  assert.match(prompts[2], /added or changed since this session got them[^\n]*\n### \[article\] Never push to main \(global · rule-mai\)\nBranch from main, never push to it \(v2\)\./);
  await send(4);
  assert.doesNotMatch(prompts[3], /Never push to main/);

  // Not answering: one turn asks, the next ones go on with the last list.
  server.state.down = true;
  const asked = () => server.state.asked.filter((request) => request.action === "index" || request.action === "full-notes").length;
  const before = asked();
  await send(5);
  assert.equal(asked() - before, 1);
  await send(6);
  assert.equal(asked() - before, 1);
});
