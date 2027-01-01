import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import type test from "node:test";
import { documentWords } from "../../../../shared/documentWords";
import type { ArtifactResult, DecisionPlace, PaperEdit, PhoneConfirmation } from "../../../../shared/types";
import { APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_PUBLISH_TOOL, APP_ARTIFACT_REVISE_TOOL } from "../../appMcp";
import type { ArtifactServerLink } from "../../artifactClient";
import { runCommand } from "../../command";
import { createDeviceIdentity } from "../../deviceIdentity";
import type { HubSigningIdentity } from "../../hubAuth";
import { systemSqliteExecutable } from "../../sqliteCli";
import { documents, localChat, published, setup, until } from "./serverArtifactsFixtures";

export const LOCKED_CONTENT = "Saved in one action: messages and pictures.\n\nIt stands in the menu.";
export const LOCKED_CHAT = "chat-locks";

/** What a program with a terminal does around the app. */
export const sql = (dbPath: string, statements: string) => runCommand(systemSqliteExecutable(), ["-bail", "-cmd", ".timeout 5000", dbPath], { input: statements, primeLoginShellEnv: false });
/** Writes other words into the current version's body, in place. */
export const rewrite = (dbPath: string, from: string, to: string) => sql(dbPath, `
  drop trigger if exists artifact_revision_immutable;
  update artifact_revisions set content = replace(content, '${from}', '${to}');`);

/** A published document of @drew's (a cloud member) with "one action", or `words`, locked by the User. */
export async function lockedDocument(t: test.TestContext, desktopWaitMs?: number, { content: CONTENT = LOCKED_CONTENT, words = "one action" } = {}) {
  const file: { text?: string; unread?: boolean } = {};
  const phone = createDeviceIdentity("2026-12-31T01:00:00.000Z");
  const agreedText = { load: async () => { if (file.unread) throw new Error("locked"); return file.text; }, save: async (text: string) => { file.text = text; } };
  const h = await setup(t, localChat(LOCKED_CHAT), { phone, agreedText, desktopWaitMs });
  const created = published(await h.desktopTool("taylor", LOCKED_CHAT, APP_ARTIFACT_CREATE_TOOL, { name: "Plan", content: CONTENT, contributors: ["drew"] }));
  const at = { conversationId: LOCKED_CHAT, artifactId: created.summary.id };
  await h.desktopTool("taylor", LOCKED_CHAT, APP_ARTIFACT_PUBLISH_TOOL, { artifactId: at.artifactId, note: "The plan" });
  const from = documentWords(CONTENT).text.indexOf(words);
  const locked = published(await h.desktopArtifacts.lock("user", { ...at, versionEventId: created.version.versionEventId, from, to: from + words.length }));
  const lock = locked.locks![0];
  await until(async () => file.text ?? "", (text) => text.includes(lock.id));
  const read = async () => published(await h.desktopArtifacts.read("user", at));
  const onServer = async () => (await h.ops.artifacts.store.heldHeads([at.artifactId]))[0];
  /** The app started again: only the file and the databases are left of what it knew. */
  let running = h.desktopArtifacts;
  const restart = () => {
    const before = running as unknown as { guard?: unknown; link: ArtifactServerLink };
    before.guard = undefined;
    const client = running = documents(h.desktopStorage, h.desktopDb, h.desktopChat, "desktop", undefined, agreedText, phone);
    client.setServerLink(before.link);
    return { check: () => client.checkLockedText(), seen: () => client.seenRestored(at), read: async () => published(await client.read("user", at)), unlock: (part: { versionEventId: string; from: number; to: number }) => client.unlock("user", { ...at, ...part }) };
  };
  /** Her answers to questions of papers, as a message of hers from one of her devices. */
  const answer = async (device: HubSigningIdentity, role: "owner" | "phone", answers: { place: DecisionPlace; confirmation?: PhoneConfirmation }[], status = "accepted") => {
    const createdAt = "2026-12-31T01:00:00.000Z";
    const comments = answers.map(({ place, confirmation }) => ({ id: randomUUID(), to: "drew-id", text: place.option?.label ?? "", createdAt, place, ...(confirmation ? { confirmation } : {}) }));
    const message = { id: randomUUID(), role: "user", content: "", createdAt, status: "done", metadata: { comments } };
    const { results } = await h.ops.apply({ deviceId: device.originId, publicKeyDerBase64: device.publicKeyDerBase64, role, name: role, addedAt: "" } as never,
      { ops: [{ opId: randomUUID(), kind: "message.create", conversationId: LOCKED_CHAT, message }] });
    assert.deepEqual(results.map((result) => result.status), [status], JSON.stringify(results));
    return { message, comments, reason: results[0]?.status === "rejected" ? results[0].reason : undefined };
  };
  /** @drew changes the paper from the machine, on the text the server holds now. */
  const revise = async (change: { edits: PaperEdit[] } | { content: string }) => {
    const { versionEventId } = (await onServer()).revision;
    await until(() => h.machineArtifacts.read("drew", at), (copy) => copy.ok && copy.value.lifecycle === "published" && copy.value.version.versionEventId === versionEventId);
    return h.machineTool("drew", LOCKED_CHAT, APP_ARTIFACT_REVISE_TOOL, { ...at, baseVersionEventId: versionEventId, ...change }) as Promise<ArtifactResult<unknown>>;
  };
  return { h, at, lock, file, read, onServer, phone, restart, answer, revise };
}
