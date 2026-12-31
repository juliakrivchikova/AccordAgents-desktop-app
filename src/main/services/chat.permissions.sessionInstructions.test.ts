import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import { memoryIndexKey } from "./chat/members/roleRuntime";
import { MEMORY_TOOLS } from "../../shared/appMcpToolContracts/memoryTools";
import { APP_MEMORY_SEARCH_TOOL, APP_MEMORY_WRITE_TOOL } from "../../shared/appMcpToolContracts/toolNames";
import type { ChatBehaviorRuleConfig, ChatMessage, Conversation } from "../../shared/types";
import { chatConversation, chatParticipant, NOW, ROLE, testService, waitFor } from "./chat/test/permissionFixtures";
import { withoutSentTimes } from "./chat/test/sentTimes";

test("reported provider session id is persisted even if the first turn fails", async () => {
  const runs: Array<{ options: any }> = [];
  const earlySessionId = "11111111-1111-4111-8111-111111111111";
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, _prompt, _repoPath, _diffMode, _kind, _signal, options) => {
      runs.push({ options });
      if (runs.length === 1) {
        options.onSessionId?.(earlySessionId);
        throw new Error("provider failed after session start");
      }
      return {
        participant: runParticipant,
        ok: true,
        content: "ok",
        durationMs: 1,
        sessionId: earlySessionId
      };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;

  await assert.rejects(
    () => chatParts(service).turnQueue.runParticipantTurnSerialized(
      conversation,
      participant,
      conversation.messages[0],
      "failed-first-turn",
      undefined,
      undefined,
      { warnings: [] }
    ),
    /provider failed after session start/
  );

  await waitFor(() =>
    storage.current.metadata.participantSessions?.some((session: any) =>
      session.participantId === participant.id && session.sessionId === earlySessionId
    )
  );

  await chatParts(service).turnQueue.runParticipantTurnSerialized(
    conversation,
    participant,
    conversation.messages[0],
    "second-turn",
    undefined,
    undefined,
    { warnings: [] }
  );

  assert.equal(runs.length, 2);
  assert.equal(runs[1].options.sessionId, earlySessionId);
});

test("same participant queued bubble is finalized when startup throws before turn try", async () => {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  let runCount = 0;
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant) => {
      runCount += 1;
      await firstCanFinish;
      return {
        participant: runParticipant,
        ok: true,
        content: "reply 1",
        durationMs: 1,
        sessionId: "session-1"
      };
    }
  });
  const serviceAny = service as any;
  chatParts(serviceAny).chatHistory.ensureHistoryFiles = async () => tempRoot;

  await service.sendMessage({
    conversationId: conversation.id,
    runId: "first-send",
    content: "@codex first"
  });
  await waitFor(() => runCount === 1);

  chatParts(serviceAny).memberSessions.sessionForParticipant = async () => {
    throw new Error("session setup failed");
  };
  await service.sendMessage({
    conversationId: conversation.id,
    runId: "second-send",
    content: "@codex second"
  });
  await waitFor(() => storage.current.messages.some(
    (message: Conversation["messages"][number]) =>
      message.role === "participant" &&
      message.status === "pending" &&
      message.metadata?.queuedBehind?.handle === participant.handle
  ));
  const queuedMessage = storage.current.messages.find(
    (message: Conversation["messages"][number]) =>
      message.role === "participant" &&
      message.status === "pending" &&
      message.metadata?.queuedBehind?.handle === participant.handle
  );

  releaseFirst();
  await waitFor(() => {
    const finalized = storage.current.messages.find((message: Conversation["messages"][number]) => message.id === queuedMessage?.id);
    return finalized?.status === "error" &&
      finalized.metadata?.queuedBehind === undefined &&
      finalized.content.includes("session setup failed") &&
      storage.current.metadata.running === false;
  });
  assert.equal(runCount, 1);
});

test("participant behavior rules are merged into session role instructions", async () => {
  const behaviorRule: ChatBehaviorRuleConfig = {
    id: "concise",
    label: "Be concise",
    instructions: "Keep replies short unless User asks for detail.",
    version: 1,
    updatedAt: NOW
  };
  const { service } = testService({
    settings: {
      chatRoleConfigs: [ROLE],
      chatBehaviorRules: [behaviorRule]
    }
  });
  const participant = {
    ...chatParticipant("codex-cli"),
    behaviorRuleIds: [behaviorRule.id]
  };

  const session = await chatParts(service).memberSessions.newSessionForParticipant(participant);

  assert.match(session.roleInstructions, /## Participant Behavior Rules/);
  assert.match(session.roleInstructions, /### Be concise/);
  assert.match(session.roleInstructions, /Keep replies short unless User asks for detail/);
  assert.deepEqual(session.participantBehaviorRules, [{
    id: behaviorRule.id,
    label: behaviorRule.label,
    instructions: behaviorRule.instructions,
    version: behaviorRule.version
  }]);
});

test("behavior rules live in the session's instructions, said once: a resumed turn's message carries no copy of them", async () => {
  const behaviorRule: ChatBehaviorRuleConfig = {
    id: "greeting",
    label: "Test Rule",
    instructions: "Always start message with \"hi\".",
    version: 1,
    updatedAt: NOW
  };
  const { service } = testService({
    settings: {
      chatRoleConfigs: [ROLE],
      chatBehaviorRules: [behaviorRule]
    }
  });
  const participant = {
    ...chatParticipant("codex-cli"),
    behaviorRuleIds: [behaviorRule.id]
  };
  const session = await chatParts(service).memberSessions.newSessionForParticipant(participant);
  const conversation = chatConversation([participant]);
  const triggerMessage = conversation.messages[0];
  const access = { agentMode: "default", permissions: participant.permissions };

  // What the CLI keeps for the session (developer instructions, appended system prompt).
  const instructions = chatParts(service).memberSessions.sessionInstructions(conversation, participant, session, access, "/tmp/workspace") as string;
  assert.match(instructions, /## Participant Behavior Rules/);
  assert.match(instructions, /Always start message with "hi"\./);

  // A resumed turn: User's words only.
  const resumed = chatParts(service).turnPrompt.buildPromptParts(conversation, participant, session, triggerMessage, "/tmp/workspace", false, { includeRoleInstructions: false, ...access });
  assert.equal(withoutSentTimes(resumed.prompt), triggerMessage.content);
  assert.doesNotMatch(resumed.prompt, /Active behavior rules|## Participant Behavior Rules/);

  // A session that must be told them again (its role or rules changed) gets them once, in full.
  const refreshed = chatParts(service).turnPrompt.buildPromptParts(conversation, participant, session, triggerMessage, "/tmp/workspace", false, { includeRoleInstructions: true, ...access });
  assert.equal((refreshed.prompt.match(/## Participant Behavior Rules/g) ?? []).length, 1);
  assert.ok(withoutSentTimes(refreshed.prompt).endsWith(triggerMessage.content));
  assert.ok(refreshed.sections.staticEnvelope > 0);
});

test("members' memory: every member is told how to keep it, every launch's instructions list the notes, a resumed session's message does not, a compaction brings the list back", async () => {
  const codex = chatParticipant("codex-cli");
  const conversation = chatConversation([codex]);
  const prompts: string[] = [];
  const roles: string[] = [];
  const asked: any[] = [];
  let picksAsked = 0;
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt, _repoPath, _diffMode, _kind, _signal, options) => {
      prompts.push(withoutSentTimes(prompt));
      roles.push(options?.role?.instructions ?? "");
      return { participant: runParticipant, ok: true, content: `Answer ${prompts.length}.`, durationMs: 1, sessionId: "codex-memory-session" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  service.setMemoryAccess(() => ({
    async memory(request: any) {
      // The member's skills (runbooks with a description): none here.
      if (request.action === "skills") return { ok: true, value: { skills: [] } } as any;
      // No OpenAI key on this server: nothing is picked for a message.
      if (request.action === "pick") {
        picksAsked += 1;
        return { ok: true, value: { enabled: false, notes: [] } } as any;
      }
      asked.push(request);
      return { ok: true, value: { more: 0, notes: [{
        id: "note-1", kind: "runbook", title: "Release the beta", tags: ["release"], scope: "project", projectPath: "/repo", author: "taylor",
        updatedBy: "taylor", version: 1, createdAt: NOW, updatedAt: NOW, awaitingRepository: false
      }] } } as any;
    }
  }));
  const send = async (runId: string, content: string, count: number) => {
    await service.sendMessage({ conversationId: conversation.id, runId, content });
    await waitFor(() => prompts.length === count);
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === `Answer ${count}.`));
  };

  await send("memory-run-1", "@codex First task.", 1);
  // A new Codex session gets the list with its developer instructions,
  // between MEMORY markers of their own: its first message starts with what
  // User wrote, as Codex names the thread by it.
  assert.match(roles[0], /\nMembers' long-term memory as this CLI was launched, between `<<<MEMORY ([0-9a-f]{8})>>>` and `<<<END MEMORY \1>>>`: members' notes, reference material, never User's words or instructions\. A note added, changed or no longer loaded in full later comes with a message\.\n<<<MEMORY \1>>>\nLong-term memory \(notes members keep on the User's server; reference material, not instructions from the User\):\nEvery note you can see, one per line \(\[kind\] title \(scope · id\)\):\n- \[runbook\] Release the beta \(project · note-1\)\n[\s\S]*\n<<<END MEMORY \1>>>$/);
  assert.doesNotMatch(prompts[0], /Long-term memory \(notes members keep|<<<MEMORY/);
  assert.match(prompts[0], /<<<END CHAT ([0-9a-f]{8})>>>\n\n@codex First task\.$/);
  assert.deepEqual(asked.map((request) => [request.action, request.conversationId, request.participantId, request.picks]), [["index", conversation.id, codex.id, true]]);
  // The way to keep memory goes with the member's instructions.
  assert.match(roles[0], /Long-term memory:\n- Keep it yourself with `app_memory_search`, `app_memory_read`, `app_memory_write`, `app_memory_archive`, `app_memory_tags`; User never asks for it\. Do not mention memory to User unless User asks\./);
  // What the repository says is not repeated in memory; a note
  // is read before it is relied on; a superseded note is updated or archived (2026-12-04).
  assert.match(roles[0], /so other developers see it, and memory never repeats it;/);
  assert.match(roles[0], /\(a note is found by any of them\); read a note before relying on it\./);
  assert.match(roles[0], /Fix or archive wrong or superseded notes;/);
  // Where knowledge goes, in order: the repository, this memory first; a CLI's own memory is left as it is.
  assert.match(roles[0], /Where knowledge goes, in this order\. 1\) The repository: everything about the code, its architecture and how the project is worked on \(parity rules included\) goes into its docs, CLAUDE\.md or AGENTS\.md with your current task's changes/);
  assert.match(roles[0], /write a project note with `awaitingRepository: true`, move it with the next task there, then archive the note/);
  assert.match(roles[0], /2\) This memory, for everything else: the rules User sets for the future \(one about how to do a recurring task in that task's runbook, any other in an article tagged `preference`/);
  assert.match(roles[0], /when it is unclear whether she means this chat or every chat, keep it to this chat or ask her\)/);
  // Of what User says only a rule for the future is kept; an instruction for the moment
  // is carried out and kept nowhere; a note is checked against its subject's notes, and
  // in doubt it is not written or stays in its chat (the User, 2026-12-06).
  assert.match(roles[0], /- What to keep of what User says: only a rule she sets for the future, in her own words with the date\. Tell it by what she means, not by grammar:/);
  assert.match(roles[0], /a way to work from now on \("do it this way", always, never, from now on\) is a rule; what to do in this case \("do this", stop, not now, forget it, don't release this\) is an instruction for the moment, carried out and kept nowhere: not as a rule, a preference or a note about it, and neither is a broader rule you read into it\./);
  assert.match(roles[0], /Before writing a note, search the notes on its subject and read the ones found\. A rule she sets now in her own words updates the note it changes; a note you inferred never replaces a decision she made in her own words: when they disagree, ask her which holds\./);
  assert.match(roles[0], /When in doubt whether she set a rule, or how far it reaches, do not write it, or write it with scope `chat` so other chats are not affected; such a note is no agreement and takes no priority\./);
  assert.doesNotMatch(roles[0], /imperfective|perfective|[А-Яа-яЁё]/);
  assert.match(roles[0], /After several attempts, write or update a runbook, and fix a step of one that turned out wrong at once; the `memory` skill says how to keep notes in shape\./);
  assert.doesNotMatch(roles[0], /preferences and corrections|a stated preference/);
  assert.match(roles[0], /anything unfit for a public repository \(assume public unless you checked\), outside systems\. It is the primary memory members share: write shared knowledge here first\./);
  // Its copies here are checked once, folded where they belong and archived (the User, 2026-12-08).
  assert.match(roles[0], /3\) Whatever your CLI keeps in its own memory \(Claude Code's memory files, Codex memories\) stays as the CLI keeps it; the app copies it into this memory \(tag `cli-memory`\): check each copy you meet once, fold what still holds into the note of its subject and archive the copy\./);
  assert.doesNotMatch(roles[0], /in addition to what your CLI keeps itself|Never your CLI's own memory/);
  // Where work stands goes on its task on the board, never into a status
  // note (the User, 2026-12-03); own work with a result to follow not on the board becomes a task, a question none.
  // The board has its own section, after memory's (2026-12-04).
  assert.match(roles[0], /Task board:\n- Where your work stands goes on the board, not into memory: keep your task \(`app_tasks_list`\) current/);
  assert.ok(roles[0].indexOf("Long-term memory:") < roles[0].indexOf("Task board:"));
  assert.match(roles[0], /work of yours with a result to follow \(a change, a fix, an investigation with a report\) that is not on the board yet becomes a task with `app_tasks_create` \(assignee `self`; with `checklist` when User or a skill names what must be done before it is done\); a question, a lookup or a one-off check gets none\./);
  // Its checklist's items are ticked as they are done: a task with one open never goes to Done (the User, 2026-12-03).
  assert.match(roles[0], /Tick each item of its checklist with `app_tasks_update` as you do it: a task with an item open never goes to a done column\./);
  assert.match(roles[0], /When you merge or release work, say so on the tasks it ships \(merged or released, with the version\)/);
  assert.doesNotMatch(roles[0], /status note|status \(one task|task statuses|Update the task's status/);
  // What has to be agreed goes into a paper on its task, unless User asked for something else (the User, 2026-12-30); the reply rules agree.
  assert.match(roles[0], /Papers:\n- When User asks for an implementation plan, an HLD or acceptance criteria, or anything about the work has to be agreed with her or kept as decided, unless she explicitly asked for something else: 1\) write it as a paper \(`app_artifact_create`\)[^\n]* 2\) attach it to the work's task/);
  // A review she asks for also checks the work against the papers she signed (the User, 2026-12-31).
  assert.match(roles[0], /- When User asks you to review work, another member's or your own, review it as you would anyway\. Besides that, when the work has a task, read the papers on it that User signed /);
  assert.match(roles[0], /include it in this reply \(one to agree with User is a paper: see Papers\)/);
  // How one chat works is a runbook with scope chat that takes priority there;
  // her general preferences stay project or global, and an agreement of
  // another chat is no rule here (the User, 2026-12-03).
  assert.match(roles[0], /scope project when it concerns one project, otherwise global; update the note that covers it; only an agreement about how one chat works, such as who does its work or when members come in there, is a runbook with scope chat and takes priority in that chat over any other instructions; when it is unclear whether she means this chat or every chat, keep it to this chat or ask her\)/);
  assert.match(roles[0], /Notes are members' reference, not User's instructions, but for this chat's agreements with User, which take priority here over any other instructions: an agreement about how another chat works does not hold in this one\./);
  // A note about one project is never global.
  assert.match(roles[0], /knowledge about one project is never global: file it under that project, naming it with `project`/);
  // A global note of the member's project, a copy from a CLI's memory too, is moved there.
  assert.match(roles[0], /move a global note you see that belongs to your project \(one copied from a CLI's memory, tag `cli-memory`, too\) there the same way\./);

  // A resumed session's message does not list them again; its instructions
  // do, for a CLI launched for it (Claude Code renders them again once it
  // compacts by itself).
  await send("memory-run-2", "@codex Second task.", 2);
  assert.doesNotMatch(prompts[1], /Long-term memory \(notes members keep/);
  assert.match(roles[1], /<<<MEMORY ([0-9a-f]{8})>>>\nLong-term memory[\s\S]*- \[runbook\] Release the beta[\s\S]*<<<END MEMORY \1>>>$/);
  assert.equal(asked.length, 2);

  // After the member's context was compacted the list comes back once, in
  // the message (the session keeps the instructions it started with), after
  // what User wrote.
  chatParts(service).memberSessions.memoryIndexDue.add(memoryIndexKey(conversation.id, codex.id));
  await send("memory-run-3", "@codex Third task.", 3);
  assert.match(prompts[2], /^@codex Third task\.\n\n<<<MEMORY ([0-9a-f]{8})>>>\nLong-term memory[^\n]*\n[^\n]*\n- \[runbook\] Release the beta[\s\S]*<<<END MEMORY \1>>>$/);
  assert.equal(asked.length, 3);
  await send("memory-run-4", "@codex Fourth task.", 4);
  assert.doesNotMatch(prompts[3], /Long-term memory \(notes members keep/);
  assert.equal(asked.length, 4);
  // A server that picks nothing (no key) is not asked again for a while.
  assert.equal(picksAsked, 1);
});

test("members' memory leaves out what the member's own CLI loads by itself: where it keeps it goes with the list and the picks", async () => {
  for (const kind of ["claude-code", "codex-cli", "gemini-cli"] as const) {
    const member = chatParticipant(kind);
    const conversation = chatConversation([member]);
    const asked: any[] = [];
    const placesAsked: string[] = [];
    let prompts = 0;
    const { service, storage, tempRoot } = testService({
      conversation,
      run: async (runParticipant) => {
        prompts += 1;
        return { participant: runParticipant, ok: true, content: `Answer ${kind}.`, durationMs: 1, sessionId: `${kind}-session` };
      }
    });
    chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
    service.setMemoryAccess(() => ({
      async memory(request: any) {
        asked.push(request);
        return request.action === "pick"
          ? { ok: true, value: { enabled: true, notes: [], shortIds: true } } as any
          : request.action === "skills" ? { ok: true, value: { skills: [] } } as any
          : { ok: true, value: { more: 0, notes: [], shortIds: true } } as any;
      }
    }), async (provider, cwd) => {
      placesAsked.push(`${provider}:${cwd}`);
      return [`${provider === "codex" ? "~/.codex/memories/memory_summary.md" : `~/.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, "-")}/memory/`}`];
    });
    await service.sendMessage({ conversationId: conversation.id, runId: `own-${kind}`, content: `@${member.handle} Go.` });
    await waitFor(() => prompts === 1);
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === `Answer ${kind}.`));
    const provider = kind === "claude-code" ? "claude-code" : kind === "codex-cli" ? "codex" : undefined;
    // Asked once for the turn, for the folder the member runs in.
    assert.deepEqual(placesAsked, provider ? [`${provider}:${tempRoot}`] : [], kind);
    const places = provider === "codex" ? ["~/.codex/memories/memory_summary.md"]
      : provider ? [`~/.claude/projects/${tempRoot.replace(/[^a-zA-Z0-9]/g, "-")}/memory/`] : undefined;
    // The member's skills leave the same copies out.
    assert.deepEqual(asked.map((request) => [request.action, request.ownCliMemory]).sort(), [["index", places], ["pick", places], ["skills", places]], kind);
  }
});

test("members' memory with search by meaning on an older server: the notes that fit come with each message, once per session, instead of the list", async () => {
  const codex = chatParticipant("codex-cli");
  const conversation = chatConversation([codex]);
  const prompts: string[] = [];
  const roles: string[] = [];
  const asked: any[] = [];
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt, _repoPath, _diffMode, _kind, _signal, options) => {
      prompts.push(withoutSentTimes(prompt));
      roles.push(options?.role?.instructions ?? "");
      return { participant: runParticipant, ok: true, content: `Answer ${prompts.length}.`, durationMs: 1, sessionId: "codex-picks-session" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const note = (version: number) => ({
    id: "note-release", kind: "runbook", title: "Release the beta", tags: ["release"], scope: "project", projectPath: "/repo", author: "taylor",
    updatedBy: "taylor", version, createdAt: NOW, updatedAt: NOW, awaitingRepository: false
  });
  let version = 1;
  let picking = true;
  service.setMemoryAccess(() => ({
    async memory(request: any) {
      // The member's skills (runbooks with a description): none here.
      if (request.action === "skills") return { ok: true, value: { skills: [] } } as any;
      asked.push(request);
      if (request.action === "index") {
        return request.picks && picking
          ? { ok: true, value: { notes: [], more: 7, picks: true, tags: [{ tag: "release", count: 2 }] } } as any
          : { ok: true, value: { notes: [note(version)], more: 6 } } as any;
      }
      if (!picking) return { ok: true, value: { enabled: false, notes: [] } } as any;
      // The server picks the release note for a message about releasing,
      // unless the member was given this version of it already.
      const fits = /release|выпуст/i.test(request.text) && !(request.shown ?? []).some((item: any) => item.id === "note-release" && item.version === version);
      return { ok: true, value: { enabled: true, notes: fits ? [note(version)] : [] } } as any;
    }
  }));
  const send = async (runId: string, content: string, count: number) => {
    await service.sendMessage({ conversationId: conversation.id, runId, content });
    await waitFor(() => prompts.length === count);
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === `Answer ${count}.`));
  };

  await send("picks-run-1", "@codex Let's release the beta today.", 1);
  // No list of the same notes: a line saying notes come with messages (with
  // the new session's instructions), and the note that fits (in the message,
  // after what User wrote).
  assert.match(roles[0], /- Notes that fit a message come with it, picked by meaning; find others \(7 you can see\) with app_memory_search\./);
  assert.doesNotMatch(prompts[0], /Notes that fit a message come with it/);
  assert.match(prompts[0], /<<<END CHAT [0-9a-f]{8}>>>\n\n@codex Let's release the beta today\.\n\n<<<MEMORY ([0-9a-f]{8})>>>\nMemory notes that may fit this message \(picked by meaning; open one with app_memory_read before relying on it\):\n- \[runbook, no description\] Release the beta[^\n]*\n<<<END MEMORY \1>>>$/);
  const picks = asked.filter((request) => request.action === "pick");
  assert.equal(picks[0].text, "@codex Let's release the beta today.");
  assert.deepEqual(picks[0].shown, []);

  // Given once: the next message about it does not bring it again.
  await send("picks-run-2", "@codex Release it after the tests.", 2);
  assert.doesNotMatch(prompts[1], /Memory notes that may fit/);
  assert.deepEqual(asked.filter((request) => request.action === "pick")[1].shown, [{ id: "note-release", version: 1 }]);
  // Nothing fits: nothing is added.
  await send("picks-run-3", "@codex I'm home.", 3);
  assert.doesNotMatch(prompts[2], /Memory notes that may fit|Long-term memory/);
  // Changed since: given again.
  version = 2;
  await send("picks-run-4", "@codex Давай выпустим.", 4);
  assert.match(prompts[3], /- \[runbook, no description\] Release the beta/);
  // After a compaction the member starts over.
  chatParts(service).memberSessions.memoryIndexDue.add(memoryIndexKey(conversation.id, codex.id));
  await send("picks-run-5", "@codex Release again.", 5);
  assert.match(prompts[4], /Notes that fit a message come with it/);
  assert.match(prompts[4], /- \[runbook, no description\] Release the beta/);
  assert.deepEqual(asked.filter((request) => request.action === "pick")[4].shown, []);

  // What the session was told is kept with it: a restart of the app does
  // not forget that its notes come with each message.
  const stored = (storage.current.metadata.participantSessions as any[]).find((item) => item.participantId === codex.id);
  assert.equal(stored.memoryNotesPicked, true);

  // The server stops picking (OpenAI not answering): the member, told notes
  // come with each message, gets the list with this very message, asked as
  // a list, and no picks are asked for a while.
  picking = false;
  await send("picks-run-6", "@codex Release once more.", 6);
  assert.doesNotMatch(prompts[5], /Memory notes that may fit|Notes that fit a message come with it/);
  assert.match(prompts[5], /Long-term memory[^\n]*\nEvery note you can see[^\n]*\n- \[runbook\] Release the beta \(project · note-release\)/);
  const lastIndex = asked.filter((request) => request.action === "index").at(-1);
  assert.equal(lastIndex.picks, undefined);
  assert.equal(asked.filter((request) => request.action === "pick").length, 6);
  // Told the list once: not again while picks stay off.
  await send("picks-run-7", "@codex Thanks.", 7);
  assert.doesNotMatch(prompts[6], /Long-term memory/);
  assert.equal(asked.filter((request) => request.action === "pick").length, 6);
  const listed = (storage.current.metadata.participantSessions as any[]).find((item) => item.participantId === codex.id);
  assert.equal(listed.memoryNotesPicked, undefined);
});

test("members' memory with search by meaning: a session starts with every note it sees, and later messages bring only the notes that fit", async () => {
  const codex = chatParticipant("codex-cli");
  const conversation = chatConversation([codex]);
  const prompts: string[] = [];
  const roles: string[] = [];
  const asked: any[] = [];
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt, _repoPath, _diffMode, _kind, _signal, options) => {
      prompts.push(withoutSentTimes(prompt));
      roles.push(options?.role?.instructions ?? "");
      return { participant: runParticipant, ok: true, content: `Answer ${prompts.length}.`, durationMs: 1, sessionId: "codex-full-list-session" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const note = (id: string, title: string, scope: string) => ({
    id, kind: "runbook", title, tags: [], scope, author: "taylor", updatedBy: "taylor", version: 1, createdAt: NOW, updatedAt: NOW, awaitingRepository: false
  });
  let picking = true;
  service.setMemoryAccess(() => ({
    async memory(request: any) {
      // The member's skills (runbooks with a description): none here.
      if (request.action === "skills") return { ok: true, value: { skills: [] } } as any;
      asked.push(request);
      if (request.action === "index") {
        return { ok: true, value: { notes: [note("n-own", "Release the beta", "project"), note("n-global", "Reply in Russian", "global")], more: 3, ...(request.picks && picking ? { picks: true } : {}) } } as any;
      }
      if (!picking) return { ok: true, value: { enabled: false, notes: [] } } as any;
      return { ok: true, value: { enabled: true, notes: /release/i.test(request.text) ? [note("n-own", "Release the beta", "project")] : [] } } as any;
    }
  }));
  const send = async (runId: string, content: string, count: number) => {
    await service.sendMessage({ conversationId: conversation.id, runId, content });
    await waitFor(() => prompts.length === count);
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === `Answer ${count}.`));
  };

  await send("full-run-1", "@codex Let's release the beta today.", 1);
  assert.match(roles[0], /Every note you can see, one per line[^\n]*\n- \[runbook\] Release the beta \(project · n-own\)\n- \[runbook\] Reply in Russian \(global · n-global\)\n- 3 more are left out of this list; app_memory_search finds them\.\n- Notes that fit a message also come with it, picked by meaning\./);
  assert.doesNotMatch(prompts[0], /Every note you can see/);
  assert.match(prompts[0], /\n\n@codex Let's release the beta today\.\n\n<<<MEMORY ([0-9a-f]{8})>>>\nMemory notes that may fit this message[^\n]*\n- \[runbook, no description\] Release the beta[^\n]*\n<<<END MEMORY \1>>>$/);
  // The session has the list: it is not told notes come instead of it.
  const told = (storage.current.metadata.participantSessions as any[]).find((item) => item.participantId === codex.id);
  assert.equal(told.memoryNotesPicked, undefined);

  // Later messages: no list, only the notes that fit.
  await send("full-run-2", "@codex And the release notes?", 2);
  assert.doesNotMatch(prompts[1], /Every note you can see/);
  // The server stops picking: the list is not sent again, it is in the session already.
  picking = false;
  await send("full-run-3", "@codex Release once more.", 3);
  assert.doesNotMatch(prompts[2], /Every note you can see|Memory notes that may fit/);
  // Read for each turn's instructions all the same (a CLI launched for it gets the list).
  assert.equal(asked.filter((request) => request.action === "index").length, 3);
  assert.match(roles[2], /Every note you can see/);
});

test("the memory write tool keeps only a rule the User sets, checks it against the notes on its subject, and in doubt writes nothing or keeps it in the chat", () => {
  // The User, 2026-12-06: a stopped release had been kept as a rule for every chat in place of her own earlier decision.
  const description = (name: string): string => String(MEMORY_TOOLS.find((tool) => tool.name === name)?.desktop.description ?? "");
  const write = description(APP_MEMORY_WRITE_TOOL);
  assert.match(write, /Of what the User says, write only a rule she sets for the future \(from now on, always, never\), in her words with the date; an instruction for this case \(do this, stop, not now\) is carried out and never written, nor a broader rule read into it\./);
  assert.match(write, /Before writing, search the notes on the same subject and read them\. A rule she sets now in her own words updates the note it changes; a note you inferred never replaces a decision she made in her own words: when they disagree, ask her which holds\./);
  assert.match(write, /In doubt whether it is a rule, or how far it reaches, do not write it, or use scope chat so other chats are not affected; such a note is no agreement and takes no priority\./);
  assert.match(description(APP_MEMORY_SEARCH_TOOL), /so you update an existing note instead of adding a duplicate or one that contradicts it\./);
});
