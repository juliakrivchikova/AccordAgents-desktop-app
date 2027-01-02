import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import type { ArtifactReadResult, ArtifactResult, ArtifactSummary, ChatMessage, PublishedArtifactReadResult } from "../../shared/types";
import { PAPER_NEXT_STEP } from "../../shared/taskPapers";
import { wireArtifactToolHandler } from "../appToolWiring";
import {
  APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_DRAFT_SAVE_TOOL, APP_ARTIFACT_DRAFT_SUBMIT_TOOL, APP_ARTIFACT_PUBLISH_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_ARTIFACT_SET_RATIONALE_TOOL, APP_ARTIFACT_SIGN_TOOL
} from "./appMcp";
import { ArtifactStore } from "./artifactStore";
import { runCommand } from "./command";
import { signHubRequest } from "./hubAuth";
import { HubTransientError } from "./hubClient";
import { PapersFirst } from "./chat/server/paperOutcomes";
import { desk, remote, localChat, save, until, value, published, setup } from "./chat/test/serverArtifactsFixtures";
import { UserLocks } from "./userLocks";

const ASK = "```decision\nid: day\nquestion: Which day?\noption: Friday | Friday it is\noption: Saturday | Saturday it is\n```";

test("a member on the computer creates and revises a document, a member on a machine signs it, and the computer sees the signature under the version signed", async (t) => {
  const h = await setup(t, localChat("chat-a"));
  // @taylor runs on the computer: its tool calls go through the computer.
  const created = published(await h.desktopTool("taylor", "chat-a", APP_ARTIFACT_CREATE_TOOL, {
    name: "Spec", content: "Version one", requiredSigners: ["drew", "user"], contributors: ["drew"]
  }));
  const artifactId = created.summary.id;
  const publish = (versionEventId: string) => h.desktopTool("taylor", "chat-a", APP_ARTIFACT_PUBLISH_TOOL, { artifactId, versionEventId, note: "As agreed" }).then(published);
  await publish(created.version.versionEventId);
  // The computer's own next read sees its change at once.
  assert.equal(value<ArtifactSummary[]>(await h.desktopArtifacts.list("taylor", "chat-a")).length, 1);
  const draft = published(await h.desktopTool("taylor", "chat-a", APP_ARTIFACT_REVISE_TOOL, {
    artifactId, baseVersionEventId: created.version.versionEventId, content: "Version two"
  }));
  assert.equal(draft.version.version, undefined, "a Draft has no number");
  const revised = await publish(draft.version.versionEventId);
  assert.equal(revised.version.version, 2);

  // The machine's copy follows the server; @drew reads v2 there and signs it.
  const onMachine = await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-a", artifactId }),
    (read) => read.ok && read.value.summary.headVersion === 2 && read.value.summary.paper?.status === "published");
  const v2 = (onMachine as { ok: true; value: PublishedArtifactReadResult }).value.version;
  assert.equal(v2.content, "Version two");
  assert.equal(v2.versionEventId, revised.version.versionEventId, "the same revision identity on every device");
  assert.equal(v2.contentHash, revised.version.contentHash);
  const signed = value<ArtifactSummary>(await h.machineTool("drew", "chat-a", APP_ARTIFACT_SIGN_TOOL, {
    artifactId, version: 2, versionEventId: v2.versionEventId, contentHash: v2.contentHash
  }));
  assert.deepEqual(signed.approval.signedCurrent, ["drew"]);

  // The computer sees @drew's signature under v2, and none under v1.
  const onDesktop = await until(() => h.desktopArtifacts.read("user", { conversationId: "chat-a", artifactId, includeHistory: true }),
    (read) => read.ok && read.value.summary.approval.signedCurrent.includes("drew"));
  const read = (onDesktop as { ok: true; value: PublishedArtifactReadResult }).value;
  assert.deepEqual(read.version.signatures.map((signature) => [signature.signer, signature.versionEventId, signature.contentHash]),
    [["drew", revised.version.versionEventId, revised.version.contentHash]]);
  assert.deepEqual(read.history?.map((meta) => [meta.version, meta.signatures.map((signature) => signature.signer)]), [[1, []], [2, ["drew"]]]);
  assert.equal(read.summary.approval.state, "partially-signed", "the User has not signed yet");

  // The rationale goes through the server to every copy, with no version and
  // no note, and @drew's signature stays.
  published(await h.desktopTool("taylor", "chat-a", APP_ARTIFACT_SET_RATIONALE_TOOL, { artifactId, rationale: "Because of the logs." }));
  const onMachineToo = await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-a", artifactId }),
    (current) => current.ok && current.value.lifecycle === "published" && current.value.rationale === "Because of the logs.");
  assert.ok(onMachineToo.ok && onMachineToo.value.summary.headVersion === 2 && onMachineToo.value.summary.approval.signedCurrent.includes("drew"));

  // Each change's chat note was written by the device that acted.
  const notes = await until(() => h.page("chat-a"), (current) => current.messages.filter((message) => message.metadata?.artifactEventId).length === 5);
  const byText = (pattern: RegExp) => notes.messages.find((message) => message.metadata?.artifactEventId && pattern.test(message.content));
  assert.equal(byText(/created paper/)?.metadata?.serverWriter, h.desktopIdentity.originId);
  assert.equal(byText(/revised .*Draft/)?.metadata?.serverWriter, h.desktopIdentity.originId);
  assert.equal(byText(/published .*v2/)?.metadata?.serverWriter, h.desktopIdentity.originId);
  assert.equal(byText(/@drew signed .*v2/)?.metadata?.serverWriter, h.machineIdentity.originId);
  // And every device shows each note once.
  for (const storage of [h.desktopStorage, h.machineStorage]) {
    const chat = await until(() => storage.getConversation("chat-a"), (current) =>
      (current?.messages.filter((message) => message.metadata?.artifactEventId).length ?? 0) === 5);
    assert.equal(new Set(chat!.messages.map((message) => message.metadata?.artifactEventId).filter(Boolean)).size, 5);
  }
});

test("a member that writes a paper with a question is told, before all else, to put it on a task; a question without its block comes back, on every device", async (t) => {
  const h = await setup(t, localChat("chat-a"));
  const question = "id: format\nquestion: Which format?\noption: Markdown\noption: HTML";
  for (const [tool, member] of [[h.desktopTool, "taylor"], [h.machineTool, "drew"]] as const) {
    const create = (content: string) => tool(member, "chat-a", APP_ARTIFACT_CREATE_TOOL, { name: `Plan of ${member}`, content }) as Promise<Record<string, unknown>>;
    assert.match(JSON.stringify(await create(question)), /"code":"invalid_request","message":"The options of a question stand in the paper as plain text/);
    const created = await create(`Text.\n\n\`\`\`decision\n${question}\n\`\`\``);
    assert.deepEqual([Object.keys(created)[0], created.next, created.ok], ["next", PAPER_NEXT_STEP, true]);
    const { summary, version: { versionEventId: baseVersionEventId } } = published(created);
    const loose = await tool(member, "chat-a", APP_ARTIFACT_REVISE_TOOL, { artifactId: summary.id, baseVersionEventId, content: question }) as { ok: boolean };
    const plain = await tool(member, "chat-a", APP_ARTIFACT_REVISE_TOOL, { artifactId: summary.id, baseVersionEventId, content: "Text." }) as Record<string, unknown>;
    assert.deepEqual([loose.ok, plain.ok, plain.next], [false, true, undefined]);
  }
});

test("a member changes pieces of a paper, on the computer and on a machine: the server takes the whole text, and the answer does not repeat it", async (t) => {
  const h = await setup(t, localChat("chat-a"));
  const text = `# Plan\n\nThe day is Monday.\n\n${"A long line of the plan. ".repeat(2_000)}\n\nThe place is the office.`;
  const created = published(await h.desktopTool("taylor", "chat-a", APP_ARTIFACT_CREATE_TOOL, { name: "Plan", content: text, contributors: ["drew"] }));
  const artifactId = created.summary.id;
  const edits = (oldText: string, newText: string) => [{ oldText, newText }];
  const revise = (tool: typeof h.desktopTool, member: string, request: Record<string, unknown>) => tool(member, "chat-a", APP_ARTIFACT_REVISE_TOOL, { artifactId, ...request }) as Promise<ArtifactResult<PublishedArtifactReadResult>>;
  const problem = async (answer: Promise<ArtifactResult<unknown>>) => { const { ok, ...rest } = await answer as { ok: boolean; error?: { code: string; message: string } }; return ok ? "accepted" : `${rest.error!.code}: ${rest.error!.message}`; };

  published(await h.desktopTool("taylor", "chat-a", APP_ARTIFACT_PUBLISH_TOOL, { artifactId, note: "As agreed" }));
  const second = await revise(h.desktopTool, "taylor", { publish: true, note: "Friday", baseVersion: 1, baseVersionEventId: created.version.versionEventId, edits: [...edits("Monday", "Friday"), ...edits("the office", "the garden")] });
  assert.ok(JSON.stringify(created).length + JSON.stringify(second).length < 4_000, "no answer repeats the text");
  assert.deepEqual([published(second).version.version, published(second).version.content], [2, undefined]);
  const onMachine = await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-a", artifactId }), (read) => read.ok && read.value.summary.headVersion === 2);
  const { version } = published(onMachine);
  assert.equal(version.content, text.replace("Monday", "Friday").replace("the office", "the garden"));
  published(await revise(h.machineTool, "drew", { publish: true, note: "Sunday", baseVersion: "2", edits: edits("Friday", "Sunday") }));

  // The version it names is not the current one any more, or not the text it read.
  await until(() => h.desktopArtifacts.read("taylor", { conversationId: "chat-a", artifactId }), (read) => read.ok && read.value.summary.headVersion === 3);
  assert.match(await problem(revise(h.desktopTool, "taylor", { baseVersion: 2, edits: edits("Friday", "Tuesday") })), /^stale_version: .*v3 is the version in force now/);
  assert.match(await problem(revise(h.desktopTool, "taylor", { baseVersion: 3, baseContentHash: version.contentHash, edits: edits("Sunday", "Tuesday") })), /^stale_version: Version 3 is not the text you read/);
  assert.match(await problem(revise(h.desktopTool, "taylor", { baseVersion: 3, edits: edits("Friday", "Tuesday") })), /^invalid_request: Nothing was saved.*version 3:\n- Edit 1: "Friday" is not in the text/);
  assert.match(await problem(revise(h.desktopTool, "taylor", { baseVersion: 9, edits: edits("a", "b") })), /^not_found: Version 9 /);
  for (const wrong of [{ edits: [] }, { edits: [{ oldText: "a" }] }, { edits: "a" }, { edits: edits("Sunday", "Friday"), content: "All of it" }, {}]) {
    assert.match(await problem(revise(h.desktopTool, "taylor", { baseVersion: 3, ...wrong })), /^invalid_request/);
  }
  assert.match(await problem(revise(h.desktopTool, "taylor", { edits: edits("Sunday", "Friday") })), /^invalid_request: Name the text your edits are based on: baseVersionEventId/);
});

test("an Accord's collection records its launch: every device's copy and every note of it name the launch, and a member cannot set it", async (t) => {
  const conversation = localChat("chat-accord");
  const launchId = "chat-accord-launch";
  conversation.messages.push({
    id: launchId, role: "user", createdAt: "2026-10-28T08:01:00.000Z", status: "done",
    content: [
      "@taylor /accord", "", "Subject:", "Sell now or hold?", "", "Selected accord members: drew.",
      "Run the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled request-members permission for you in this chat; the user can revoke it from your member controls."
    ].join("\n"),
    metadata: { threadId: launchId }
  });
  const h = await setup(t, conversation);

  // The app works the launch out from the facilitator's turn; anyone else's
  // turn, or a turn not under a launch, gets none.
  const actor = { conversationId: "chat-accord", participantId: desk.id, roleConfigId: "software-engineer", roleConfigVersion: 1, capabilities: [] };
  assert.equal(await h.desktopChat.accordLaunchMessageIdForActor({ ...actor, triggerMessageId: "reply-in-thread", triggerThreadId: launchId }), launchId);
  assert.equal(await h.desktopChat.accordLaunchMessageIdForActor({ ...actor, participantId: remote.id, triggerThreadId: launchId }), undefined,
    "@drew does not lead it");
  assert.equal(await h.desktopChat.accordLaunchMessageIdForActor({ ...actor, triggerMessageId: "chat-accord-start" }), undefined, "not a launch");

  const roster = {
    initialState: "collecting_drafts",
    name: "Sell or hold",
    allowedDraftAuthors: ["taylor", "drew"],
    requiredDraftAuthors: ["taylor", "drew"],
    audiencePolicyByAuthor: {
      taylor: { allowedReaders: [], requiredReaders: [] },
      drew: { allowedReaders: ["taylor"], requiredReaders: ["taylor"] }
    },
    operationId: `accord:${launchId}:create`,
    // A member's own say is not taken.
    originMessageId: "made-up"
  };
  const created = value<ArtifactReadResult>(await h.desktopTool("taylor", "chat-accord", APP_ARTIFACT_CREATE_TOOL, roster, { originMessageId: launchId }));
  assert.equal(created.summary.originMessageId, launchId);
  const artifactId = created.summary.id;
  const ignored = value<ArtifactReadResult>(await h.desktopTool("taylor", "chat-accord", APP_ARTIFACT_CREATE_TOOL, {
    ...roster, name: "Other", operationId: "other:create"
  }));
  assert.equal(ignored.summary.originMessageId, undefined, "an argument from the member sets nothing");

  // The machine's copy has it from the server, and its member's draft note,
  // written by the machine, names the launch as well.
  await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-accord", artifactId }),
    (read) => read.ok && read.value.summary.originMessageId === launchId);
  const draft = value<{ id: string; editRevision: number }>(await h.machineTool("drew", "chat-accord", APP_ARTIFACT_DRAFT_SAVE_TOOL, {
    artifactId, expectedEditRevision: 0, content: "Hold.", readers: ["taylor"], operationId: "drew:save"
  }));
  value(await h.machineTool("drew", "chat-accord", APP_ARTIFACT_DRAFT_SUBMIT_TOOL, {
    artifactId, draftId: draft.id, expectedEditRevision: draft.editRevision, operationId: "drew:submit"
  }));
  const notes = await until(() => h.page("chat-accord"), (current) =>
    current.messages.filter((message) => message.metadata?.artifactEventId && message.content.includes(artifactId)).length === 2);
  const filed = notes.messages.filter((message) => message.metadata?.artifactEventId && message.content.includes(artifactId));
  assert.deepEqual(filed.map((message) => message.metadata?.accordLaunchMessageId), [launchId, launchId]);
  assert.ok(filed.some((message) => message.metadata?.serverWriter === h.machineIdentity.originId), "the machine wrote its own note");
  // Where the Accord stands, for the User's screens: a member's list has the documents alone.
  const accordOf = async (actor: string) => value<ArtifactSummary[]>(await h.desktopArtifacts.list(actor, "chat-accord")).map(({ accordRecord }) => accordRecord).filter(Boolean);
  const [accord] = await until(() => accordOf("user"), ([found]) => found?.submitted.length === 1);
  assert.deepEqual(accord, {
    launchMessageId: launchId, artifactId, name: "Sell or hold", owner: "taylor", createdAt: created.summary.createdAt, draftAuthors: ["taylor", "drew"], submitted: ["drew"], requiredSigners: [], signed: []
  });
  assert.deepEqual(await accordOf("taylor"), []);
  // The other document's note is filed under nothing.
  const other = notes.messages.find((message) => message.metadata?.artifactEventId && message.content.includes(ignored.summary.id));
  assert.equal(other?.metadata?.accordLaunchMessageId, undefined);

  // Through the App MCP wiring itself: the facilitator's collection in the
  // launch's thread records it, with the launch's subject word for word as
  // the document's whatever the member sent; a published document, or
  // another member's collection, records nothing and keeps its own subject.
  let handler: ((actor: unknown, toolName: string, request: unknown) => Promise<unknown>) | undefined;
  wireArtifactToolHandler({ setArtifactToolHandler: (next: typeof handler) => { handler = next; } } as never, h.desktopChat, h.desktopTool);
  const facilitatorTurn = { ...actor, triggerMessageId: "a-reply", triggerThreadId: launchId };
  const viaTool = value<ArtifactReadResult>(await handler!(facilitatorTurn, APP_ARTIFACT_CREATE_TOOL, {
    ...roster, name: "Via tool", operationId: "via-tool:create", originMessageId: undefined, subject: "My retelling"
  }));
  assert.equal(viaTool.summary.originMessageId, launchId);
  assert.equal(viaTool.subject, "Sell now or hold?");
  await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-accord", artifactId: viaTool.summary.id }),
    (read) => read.ok && read.value.subject === "Sell now or hold?");
  const publishedDoc = value<ArtifactReadResult>(await handler!(facilitatorTurn, APP_ARTIFACT_CREATE_TOOL, { name: "Plain", content: "Text", subject: "PR #7" }));
  assert.equal(publishedDoc.summary.originMessageId, undefined);
  assert.equal(value<ArtifactReadResult>(await h.desktopArtifacts.read("taylor", { conversationId: "chat-accord", artifactId: publishedDoc.summary.id })).subject, "PR #7");
});

test("a stale revision is refused on both devices, with the current text to redo it on", async (t) => {
  const h = await setup(t, localChat("chat-b"));
  const created = published(await h.desktopArtifacts.create("user", {
    conversationId: "chat-b", name: "Plan", content: "Base", contributors: ["taylor", "drew"]
  }));
  const artifactId = created.summary.id;
  const revise = (tool: typeof h.desktopTool, member: string, content: string, baseVersionEventId?: string) =>
    tool(member, "chat-b", APP_ARTIFACT_REVISE_TOOL, { artifactId, content, ...(baseVersionEventId ? { baseVersionEventId } : { baseVersion: 1 }) }) as Promise<ArtifactResult<PublishedArtifactReadResult>>;
  await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-b", artifactId }), (read) => read.ok);
  // Both hold the Draft. The machine's member revises first.
  const first = published(await revise(h.machineTool, "drew", "Machine edit", created.version.versionEventId));
  // The computer's member, still on the text before, is refused by the server; so is the machine's, asking again on it.
  for (const [tool, member] of [[h.desktopTool, "taylor"], [h.machineTool, "drew"]] as const) {
    const stale = await revise(tool, member, "Late edit", created.version.versionEventId);
    assert.ok(!stale.ok);
    assert.deepEqual([stale.error.code, stale.error.current?.content], ["stale_version", "Machine edit"]);
    // Every edit of a Draft has the number of the one before it: a number alone could be any of them.
    const unnamed = await revise(tool, member, "Late edit");
    assert.match(unnamed.ok ? "" : unnamed.error.message, /pass its versionEventId as baseVersionEventId/);
  }
  // Nothing of the refused edits is anywhere.
  const head = await until(() => h.desktopArtifacts.read("user", { conversationId: "chat-b", artifactId }), (read) => read.ok && published(read).version.versionEventId === first.version.versionEventId);
  assert.equal(published(head).version.content, "Machine edit");
  // Redone on it, the computer's edit is the text everywhere.
  published(await revise(h.desktopTool, "taylor", "Desk edit", first.version.versionEventId));
  await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-b", artifactId }), (read) => read.ok && published(read).version.content === "Desk edit");
});

test("a machine never acts as the User or for a member of the computer", async (t) => {
  const h = await setup(t, localChat("chat-c"));
  const asUser = await h.machineArtifacts.create("user", { conversationId: "chat-c", name: "Forged", content: "x" });
  assert.equal(!asUser.ok && asUser.error.code, "access_denied");
  const asDesk = await h.machineArtifacts.create("taylor", { conversationId: "chat-c", name: "Forged", content: "x" });
  assert.equal(!asDesk.ok && asDesk.error.code, "access_denied");
  const asDrewOnDesktop = await h.desktopArtifacts.create("drew", { conversationId: "chat-c", name: "Forged", content: "x" });
  assert.equal(!asDrewOnDesktop.ok && asDrewOnDesktop.error.code, "access_denied", "the computer does not act for a member on a machine either");
  assert.deepEqual(await h.ops.artifacts.store.listByConversation("chat-c"), []);
});

test("the one-time move carries the computer's documents to the server intact, and every device then holds them", async (t) => {
  let before: Awaited<ReturnType<ArtifactStore["exportConversation"]>> | undefined;
  const h = await setup(t, localChat("chat-d"), {
    beforeLink: async (service, desktopDb) => {
      // Documents the computer held before the server owned them: a published
      // one with two versions and signatures on both, and one collecting drafts.
      const plan = published(await service.create("user", { conversationId: "chat-d", name: "Plan", content: "One", requiredSigners: ["user", "taylor"] }));
      value(await service.sign("user", { conversationId: "chat-d", artifactId: plan.summary.id }));
      published(await service.revise("user", { conversationId: "chat-d", artifactId: plan.summary.id, baseVersion: 1, content: "Two" }));
      value(await service.sign("taylor", { conversationId: "chat-d", artifactId: plan.summary.id, version: 2 }));
      const collecting = value<ArtifactReadResult>(await service.create("user", {
        conversationId: "chat-d", name: "Ideas", initialState: "collecting_drafts", operationId: "collect-1",
        allowedDraftAuthors: ["taylor", "drew"], requiredDraftAuthors: ["taylor"],
        audiencePolicyByAuthor: { taylor: { allowedReaders: ["drew"], requiredReaders: [] }, drew: { allowedReaders: [], requiredReaders: [] } }
      }));
      const draft = value<{ id: string; editRevision: number }>(await service.saveDraft("taylor", {
        conversationId: "chat-d", artifactId: collecting.summary.id, expectedEditRevision: 0, content: "Taylor's idea", readers: ["drew"], operationId: "draft-1"
      }));
      value(await service.submitDraft("taylor", { conversationId: "chat-d", artifactId: collecting.summary.id, draftId: draft.id, expectedEditRevision: 1, operationId: "submit-1" }));
      before = await new ArtifactStore(desktopDb).exportConversation("chat-d");
    }
  });
  assert.ok(before);
  assert.equal(before.artifacts.length, 2);
  assert.equal(before.revisions.length, 2);
  assert.equal(before.signatures.length, 2);
  assert.equal(before.drafts.length, 1);
  assert.ok(before.operations.length >= 3);
  // The server holds exactly what the computer held.
  const onServer = await h.ops.artifacts.store.exportConversation("chat-d");
  const strip = (rows: typeof onServer) => ({ ...rows, artifacts: rows.artifacts.map((record) => ({ ...record })) });
  assert.deepEqual(strip(onServer), strip(before), "ids, revision ids and hashes, numbering, signatures, drafts and operations moved intact");
  // Every device holds them as the server does.
  const onMachine = await until(() => new ArtifactStore(path.join(h.dir, "machine.sqlite3")).exportConversation("chat-d"),
    (rows) => rows.artifacts.length === 2 && rows.signatures.length === 2);
  assert.deepEqual({ ...onMachine, operations: [] }, { ...before, operations: [] }, "operations stay on the server");
  const onDesktop = await new ArtifactStore(path.join(h.dir, "desktop.sqlite3")).exportConversation("chat-d");
  assert.deepEqual({ ...onDesktop, operations: [] }, { ...before, operations: [] });
  // A moved operation keeps answering the same: the same draft submitted
  // again with its id returns the original answer, not a refusal.
  const ideas = before.artifacts.find((record) => record.name === "Ideas")!;
  const retried = await h.desktopArtifacts.submitDraft("taylor", {
    conversationId: "chat-d", artifactId: ideas.id, draftId: before.drafts[0].id, expectedEditRevision: 1, operationId: "submit-1"
  });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  // And the move is not done twice: a restart of the link moves nothing more.
  const head = await h.ops.head();
  await h.desktopLink.stop();
  await h.desktopLink.start();
  await until(async () => (await h.desktopLink.status())?.ready, (ready) => ready === true);
  assert.equal(await h.ops.head(), head);
});

test("with the server unreachable a document change is not made and is said so; it is never sent later (Д13)", async (t) => {
  const h = await setup(t, localChat("chat-e"), { desktopWaitMs: 1_500 });
  await h.stopHub();
  const started = Date.now();
  const result = await h.desktopArtifacts.create("user", { conversationId: "chat-e", name: "Offline", content: "Not yet" });
  assert.equal(!result.ok && result.error.code, "server_unavailable", JSON.stringify(result));
  assert.ok(Date.now() - started < 20_000, "the caller is answered, not left waiting");
  assert.equal(value<ArtifactSummary[]>(await h.desktopArtifacts.list("user", "chat-e")).length, 0, "nothing shown as made here");
  assert.equal((await h.desktopStorage.hubClientOps().forConversation("chat-e")).filter((row) => row.kind.startsWith("artifact.")).length, 0,
    "the action was taken back, not left queued");
  // The server comes back: what was taken back never arrives.
  await h.startHub();
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.deepEqual(await h.ops.artifacts.store.listByConversation("chat-e"), []);
  // And the next change goes through.
  published(await h.desktopArtifacts.create("user", { conversationId: "chat-e", name: "Online", content: "Now" }));
});

test("a lock she set just now goes without her finger, and a change this copy could not take is not told as made or refused", async (t) => {
  const h = await setup(t, localChat("chat-l"));
  const { summary: { id: artifactId }, version: { versionEventId } } = published(await h.desktopArtifacts.create("user", { conversationId: "chat-l", name: "Plan", content: "Ship it on Friday." }));
  const at = { conversationId: "chat-l", artifactId };
  let asked = 0;
  const locks = new UserLocks({ artifacts: () => h.desktopArtifacts, confirm: async () => { asked += 1; return { confirmed: true }; } });
  const [lock] = published(await locks.lock({ ...at, versionEventId, from: 0, to: 4 })).locks ?? [];
  assert.equal(published(await locks.undo({ ...at, lockId: lock!.id })).locks, undefined);
  assert.equal(asked, 0);

  const { store } = (h.desktopArtifacts as unknown as { deps: { store: ArtifactStore } }).deps;
  const write = store.applyServerStates.bind(store);
  store.applyServerStates = async () => { throw new Error("The disk is full."); };
  const renamed = await h.desktopArtifacts.rename("user", { ...at, newName: "The plan" });
  assert.equal(!renamed.ok && renamed.error.code, "server_unavailable");
  store.applyServerStates = write;
  assert.equal(value<ArtifactSummary>(await h.desktopArtifacts.rename("user", { ...at, newName: "Our plan" })).name, "Our plan");
});

test("a Stop ends the wait for the paper her message changes, and what she sent after it waits no longer", async () => {
  const papers = new PapersFirst(), stop = new AbortController(), other = new AbortController().signal;
  const message = { id: "m", role: "user", metadata: { papersSent: [{}] } } as unknown as ChatMessage;
  const link = { messageAccepted: () => new Promise<never>(() => undefined) };
  const plain = { ...message, metadata: {} };
  const started = Date.now();
  assert.deepEqual(Object.values(papers.wait("busy", message, link, stop.signal, true)).map(Boolean), [true, false], "a member at work has it in its queue at once");
  const waits = [papers.wait("chat", message, link, stop.signal, false), papers.wait("chat", message, link, stop.signal, true), papers.wait("chat", plain, link, other, false)].flatMap(({ papers: shown, turn }) => [shown, turn]);
  assert.ok(waits.every(Boolean));
  stop.abort();
  await Promise.all(waits);
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(papers.wait("chat", plain, link, stop.signal, false), { papers: undefined, turn: undefined });
});

test("a deleted chat's documents go from the server and from every device", async (t) => {
  const h = await setup(t, localChat("chat-f"));
  const created = published(await h.desktopArtifacts.create("user", { conversationId: "chat-f", name: "Doomed", content: "Soon gone" }));
  await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-f", artifactId: created.summary.id }), (read) => read.ok);
  await h.desktopChat.setArchived({ conversationId: "chat-f", archived: true });
  assert.equal(await h.desktopChat.deleteConversation({ conversationId: "chat-f" }), true);
  await until(async () => h.ops.artifacts.store.getById(created.summary.id), (record) => record === undefined);
  await until(async () => new ArtifactStore(path.join(h.dir, "machine.sqlite3")).getById(created.summary.id), (record) => record === undefined);
  assert.equal(await new ArtifactStore(path.join(h.dir, "desktop.sqlite3")).getById(created.summary.id), undefined);
});

test("the chat of a paper is found by the paper's id alone: in this copy, else on the server, which may have none, one of a chat not here, or not answer", async (t) => {
  const h = await setup(t, localChat("chat-h"));
  const { id } = published(await h.desktopArtifacts.create("user", { conversationId: "chat-h", name: "Linked", content: "Text" })).summary;
  assert.equal(value<string>(await h.desktopArtifacts.chatOf(id)), "chat-h");
  await new ArtifactStore(path.join(h.dir, "desktop.sqlite3")).applyServerStates("chat-h", [], new Map(), { replaceConversation: true });
  assert.equal(value<string>(await h.desktopArtifacts.chatOf(id)), "chat-h", "a copy behind the server");
  assert.equal(published(await h.desktopArtifacts.read("user", { conversationId: "chat-h", artifactId: id })).version.content, "Text", "which has it now");
  await new ArtifactStore(path.join(h.dir, "desktop.sqlite3")).applyServerStates("chat-h", [], new Map(), { replaceConversation: true });
  const none = await h.desktopArtifacts.chatOf("nothing");
  assert.equal(!none.ok && none.error.code, "not_found");
  await h.desktopStorage.deleteConversation("chat-h");
  const elsewhere = await h.desktopArtifacts.chatOf(id);
  assert.equal(!elsewhere.ok && elsewhere.error.message, "Its chat is not on this computer.");
  await h.stopHub();
  const unknown = await h.desktopArtifacts.chatOf(id);
  assert.equal(!unknown.ok && unknown.error.code, "server_unavailable");
});

test("a device that lost its place in the feed reads every chat's documents again", async (t) => {
  const h = await setup(t, localChat("chat-g"));
  const created = published(await h.desktopArtifacts.create("user", { conversationId: "chat-g", name: "Kept", content: "One" }));
  await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-g", artifactId: created.summary.id }), (read) => read.ok);
  await h.machineLink.stop();
  // Meanwhile the document changes, and the machine's copy is damaged.
  published(await h.desktopArtifacts.revise("user", { conversationId: "chat-g", artifactId: created.summary.id, baseVersion: 1, baseVersionEventId: created.version.versionEventId, content: "Two" }));
  const machineStore = new ArtifactStore(path.join(h.dir, "machine.sqlite3"));
  await machineStore.applyServerStates("chat-g", [], new Map(), { replaceConversation: true });
  assert.equal(await machineStore.getById(created.summary.id), undefined);
  // Its place is forgotten: it reads everything again.
  await h.machineStorage.hub().setClientState("ops-cursor", "not-a-number");
  await h.machineLink.start();
  const read = await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-g", artifactId: created.summary.id }),
    (current) => current.ok);
  assert.equal(published(read).version.content, "Two");
});

const DAY_ASKED = { decisionId: "day", question: "Which day?" };
/** Her answer as a message of hers, as this computer sends it. */
const answerFrom = async ({ hubUrl, desktopIdentity }: Awaited<ReturnType<typeof setup>>, conversationId: string, artifactId: string): Promise<string> => {
  const createdAt = new Date().toISOString(), id = randomUUID(), pathWithQuery = "/v3/ops";
  const comment = { id: randomUUID(), to: desk.id, text: "Friday", createdAt, place: { kind: "decision", artifactId, name: "Plan", version: 1, draft: true, ...DAY_ASKED, option: { label: "Friday" } } };
  const body = JSON.stringify({ ops: [{ opId: randomUUID(), kind: "message.create", conversationId, message: { id, role: "user", content: "", createdAt, status: "done", metadata: { comments: [comment] } } }] });
  const answer = await fetch(`${hubUrl}${pathWithQuery}`, { method: "POST", body, headers: { "content-type": "application/json", authorization: signHubRequest(desktopIdentity, { method: "POST", pathWithQuery, body }) } });
  assert.equal(answer.status, 200);
  return id;
};
const sql = (dbPath: string, input: string) => runCommand("sqlite3", ["-bail", "-cmd", ".timeout 10000", dbPath], { input, primeLoginShellEnv: false });

test("her answer is in this computer's copy of the paper before her message reads as taken by the server", async (t) => {
  const h = await setup(t, localChat("chat-t"));
  const { summary: { id: artifactId } } = published(await h.desktopArtifacts.create("user", { conversationId: "chat-t", name: "Plan", content: ASK }));
  const at = { conversationId: "chat-t", artifactId };
  const picked = published(await h.desktopArtifacts.answerDecision("user", { ...at, ...DAY_ASKED, answer: { option: "Friday" } }));
  assert.equal(picked.decisions?.[0]?.answer?.unsent, true);
  const taken = async () => (await h.desktopStorage.getConversation("chat-t"))?.messages.some(({ metadata }) => metadata?.comments?.length && metadata.serverSeq !== undefined) ?? false;
  // The paper is read again, for the first time, while the message is not here yet.
  const refresh = h.desktopArtifacts.refresh.bind(h.desktopArtifacts), wasHere: boolean[] = [];
  // The server is gone just then: both are read again together.
  h.desktopArtifacts.refresh = async (...paper) => { wasHere.push(await taken()); if (wasHere.length === 1) throw new HubTransientError("Gone."); return refresh(...paper); };
  await answerFrom(h, "chat-t", artifactId);
  await until(taken, (is) => is);
  assert.deepEqual(wasHere.slice(0, 2), [false, false]);
  const [answered] = published(await h.desktopArtifacts.read("user", at)).decisions ?? [];
  assert.deepEqual([answered?.answer?.option, answered?.answer?.unsent], ["Friday", undefined]);
  // A paper that cannot be read holds no message back, and one the server does not have yet stays here.
  h.desktopArtifacts.refresh = async () => { throw new Error("Could not be read."); };
  const messageHere = async (id: string) => until(() => h.desktopStorage.conversationMessageById("chat-t", id), (one) => one?.metadata?.serverSeq !== undefined);
  await messageHere(await answerFrom(h, "chat-t", artifactId));
  h.desktopArtifacts.refresh = refresh;
  // All the server had so far is here.
  assert.ok((await h.desktopArtifacts.rename("user", { ...at, newName: "The plan" })).ok);
  (h.desktopLink as unknown as { pendingArtifactMoves: Set<string> }).pendingArtifactMoves.add("chat-t");
  await sql(h.hubDb, `update artifacts set id = 'another', name_key = 'another' where id = '${artifactId}';`);
  await messageHere(await answerFrom(h, "chat-t", artifactId));
  assert.ok((await h.desktopArtifacts.read("user", at)).ok);
});

test("papers held from before statuses get theirs when the program is updated after the server, and when the server is updated under it", async (t) => {
  const h = await setup(t, localChat("chat-s"));
  await save(h.desktopChat, { ...localChat("chat-u"), updatedAt: new Date().toISOString() });
  const paper = async (conversationId: string) => published(await h.desktopArtifacts.create("user", { conversationId, name: "Plan", content: ASK })).summary.id;
  await until(() => h.machineStorage.getConversation("chat-u"), Boolean);
  const at = [{ conversationId: "chat-s", artifactId: await paper("chat-s") }, { conversationId: "chat-u", artifactId: await paper("chat-u") }];
  const statuses = (papers: typeof h.desktopArtifacts) => () => Promise.all(at.map(async (one) => { const read = await papers.read("user", one); return read.ok ? read.value.summary.paper?.status : undefined; }));
  const areDrafts = (is: unknown[]) => is.every((status) => status === "draft");
  await until(statuses(h.machineArtifacts), areDrafts);
  const forget = (dbPath: string) => sql(dbPath, "update artifacts set paper_json = null;");
  await h.machineLink.stop();
  await forget(path.join(h.dir, "machine.sqlite3"));
  assert.deepEqual(await statuses(h.machineArtifacts)(), [undefined, undefined]);
  await h.machineLink.start();
  await until(statuses(h.machineArtifacts), areDrafts);
  // A chat whose papers cannot be read holds no other one back; nor is one read before its papers moved to the server.
  await forget(h.desktopDb);
  const { link } = h.desktopArtifacts as unknown as { link: { conversationArtifacts: (id: string) => Promise<unknown> } }, ask = link.conversationArtifacts;
  link.conversationArtifacts = (id) => (id === "chat-u" ? Promise.reject(new Error("Could not be read.")) : ask(id));
  await h.desktopArtifacts.readStatuses((id) => id !== "chat-s");
  assert.deepEqual(await statuses(h.desktopArtifacts)(), [undefined, undefined]);
  await h.desktopArtifacts.readStatuses(() => true);
  assert.deepEqual(await statuses(h.desktopArtifacts)(), ["draft", undefined]);
  // She moved to another server while this one answered: what it lacks stays here.
  link.conversationArtifacts = async () => { h.desktopArtifacts.setServerLink({ ...link } as never); return []; };
  await h.desktopArtifacts.readStatuses(() => true);
  for (const one of at) assert.ok((await h.desktopArtifacts.read("user", one)).ok);
  link.conversationArtifacts = ask;
  h.desktopArtifacts.setServerLink(link as never);
  // An older server has none to give: the computer shows the papers as they were.
  for (const dbPath of [h.hubDb, h.desktopDb]) await forget(dbPath);
  await h.desktopArtifacts.readStatuses(() => true);
  assert.deepEqual(await statuses(h.desktopArtifacts)(), [undefined, undefined]);
  await h.stopHub();
  await new ArtifactStore(h.hubDb, "sqlite3", undefined, true).init();
  await h.startHub();
  await until(statuses(h.desktopArtifacts), areDrafts);
});

test("a server not updated yet never makes the computer lose its documents: the chats link, and the documents move once it is", async (t) => {
  let planId = "";
  const h = await setup(t, localChat("chat-h"), {
    oldServer: true,
    beforeLink: async (service) => {
      planId = published(await service.create("user", { conversationId: "chat-h", name: "Plan", content: "Held here" })).summary.id;
    }
  });
  // The chats are linked; the documents stay here as they were.
  assert.equal((await h.desktopLink.status())?.ready, true);
  const kept = await h.desktopArtifacts.read("user", { conversationId: "chat-h", artifactId: planId });
  assert.equal(kept.ok && kept.value.lifecycle === "published" && kept.value.version.content, "Held here");
  assert.equal(await h.ops.artifacts.store.getById(planId), undefined);
  // A change is refused by that server, said plainly, and nothing changes here.
  const refused = await h.desktopArtifacts.revise("user", { conversationId: "chat-h", artifactId: planId, baseVersion: 1, content: "x" });
  assert.equal(refused.ok, false);
  assert.equal((await new ArtifactStore(path.join(h.dir, "desktop.sqlite3")).getById(planId))?.headVersion, 1);
  // The server is updated: the documents move, intact, and every device holds them.
  h.between!.state.old = false;
  await until(async () => h.ops.artifacts.store.getById(planId), (record) => record?.name === "Plan", 30_000);
  const onMachine = await until(() => h.machineArtifacts.read("drew", { conversationId: "chat-h", artifactId: planId }), (read) => read.ok, 30_000);
  assert.equal((onMachine as { ok: true; value: PublishedArtifactReadResult }).value.version.content, "Held here");
  published(await h.desktopArtifacts.revise("user", { conversationId: "chat-h", artifactId: planId, baseVersion: 1, content: "Changed" }));
});

test("a document action still queued when the device stopped is never sent when it starts again", async (t) => {
  const h = await setup(t, localChat("chat-i"));
  await h.machineLink.stop();
  // As a run that ended left it: written, never sent, nobody waiting.
  await h.machineStorage.hubClientOps().enqueue([{ opId: "op-left-behind", kind: "artifact.create", conversationId: "chat-i", actor: "drew",
    request: { conversationId: "chat-i", name: "Ghost", content: "never" } } as never], new Date().toISOString());
  await h.machineLink.start();
  await until(async () => (await h.machineLink.status())?.ready, (ready) => ready === true);
  assert.equal(await h.machineStorage.hubClientOps().get("op-left-behind"), undefined, "taken back at start");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.deepEqual(await h.ops.artifacts.store.listByConversation("chat-i"), []);
});
