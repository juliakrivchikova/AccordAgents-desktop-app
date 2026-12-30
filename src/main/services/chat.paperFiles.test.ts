import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import type { ArtifactFile, ChatParticipant } from "../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { hub as phoneHub, pairPhone } from "../../hub/test/hubPhoneFixtures";
import { answerOf, artifactOp, createChat } from "../../hub/hubOps/test/hubOpsFixtures";
import { wireArtifactToolHandler } from "../appToolWiring";
import type { ArtifactClient } from "./artifactClient";
import type { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import { desk, localChat, published, remote, setup, until, value } from "./chat/test/serverArtifactsFixtures";
import { ChatImagePreviews } from "./chatImagePreviews";
import { HubClient } from "./hubClient";
import { toolImageResult } from "./appMcp/toolResults";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200.4"/>');
type Tool = (name: string, args: Record<string, unknown>) => Promise<unknown>;
type Added = { file: Omit<ArtifactFile, "filename"> & { name: string; standsInText: boolean }; markdown?: string; note: string };

/** The computer and a cloud machine, each with its own disk and its own
 *  project folder, and the tools their members call. */
async function paperStand(t: test.TestContext) {
  const h = await setup(t, localChat("chat"));
  const url = h.hubUrl;
  const device = async (name: string, chat: ChatService, papers: ArtifactClient, member: ChatParticipant, identity: typeof h.desktopIdentity): Promise<{ tool: Tool; repo: string; disk: string }> => {
    const [repo, disk] = [path.join(h.dir, name, "repo"), path.join(h.dir, name, "disk")];
    await Promise.all([repo, disk].map((folder) => mkdir(folder, { recursive: true })));
    const parts = chatParts(chat);
    (parts.attachments as unknown as { attachmentPath: (conversationId: string, key: string) => string }).attachmentPath = (_chat, key) => path.join(disk, key);
    const requireChat = parts.store.requireChat.bind(parts.store);
    parts.store.requireChat = async (id: string) => ({ ...await requireChat(id), repoPath: repo });
    chat.paperFiles.papers = papers;
    const client = new HubClient({ url, identity: async () => identity });
    chat.setHubBlobReader((reference) => client.downloadBytes(reference));
    let handler: ((actor: unknown, name: string, args: unknown) => Promise<unknown>) | undefined;
    wireArtifactToolHandler({ setArtifactToolHandler: (next: typeof handler) => { handler = next; } } as never, chat, name === "desktop" ? h.desktopTool : h.machineTool);
    const actor = { conversationId: "chat", participantId: member.id, roleConfigId: member.roleConfigId, roleConfigVersion: 1, capabilities: [], snapshotMaxSequence: 0,
      runId: "run", runPermissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), repoRead: true }) };
    return { tool: (tool, args) => handler!(actor, tool, args), repo, disk };
  };
  return { h, computer: await device("desktop", h.desktopChat, h.desktopArtifacts, desk, h.desktopIdentity), machine: await device("machine", h.machineChat, h.machineArtifacts, remote, h.machineIdentity) };
}

test("a member puts a picture where its text names it, and the other device and its members get the bytes from the server", async (t) => {
  const { h, computer, machine } = await paperStand(t);
  const made = published(await computer.tool("app_artifact_create", { name: "Plan", content: "Look: ![The menu](menu.png)", contributors: ["drew"] }));
  const artifactId = made.summary.id;
  const read = async (tool: Tool) => value<{ files?: Added["file"][]; missingPictures?: { names: string[] } }>(await tool("app_artifact_read", { artifactId }));
  assert.deepEqual((await read(computer.tool)).missingPictures?.names, ["menu.png"], "the member learns what the User sees an empty place for");

  await writeFile(path.join(machine.repo, "shot-1.png"), PNG);
  await writeFile(path.join(machine.repo, "scheme.svg"), SVG);
  await writeFile(path.join(machine.repo, "notes.md"), "# Notes");
  await until(async () => (await h.machineArtifacts.read("drew", { conversationId: "chat", artifactId })).ok, Boolean);
  const picture = value<Added>(await machine.tool("app_artifact_add_file", { artifactId, sourcePath: "shot-1.png", filename: "menu.png" }));
  assert.deepEqual([picture.file.name, picture.file.width, picture.file.standsInText, picture.markdown], ["menu.png", 1, true, "![menu](menu.png)"]);
  assert.match(picture.note, /shows it now/);
  const scheme = value<Added>(await machine.tool("app_artifact_add_file", { artifactId, sourcePath: path.join(machine.repo, "scheme.svg") }));
  assert.deepEqual([scheme.file.mimeType, scheme.file.width, scheme.file.height, scheme.file.standsInText], ["image/svg+xml", 400, 200, false]);
  assert.equal(value<Added>(await machine.tool("app_artifact_add_file", { artifactId, sourcePath: "notes.md" })).markdown, undefined);
  assert.ok(!inspect(picture).includes("attachments/"), "where the bytes are kept is the app's own");

  const seen = await until(() => read(computer.tool), (paper) => paper.files?.length === 3);
  assert.equal(seen.missingPictures, undefined);
  assert.deepEqual(await readdir(path.join(computer.disk, "attachments")).catch(() => []), [], "nothing of it is on the computer yet");
  // The window draws each kind of picture from the server's bytes; a file that is none is not drawn.
  const previews = new ChatImagePreviews();
  const drawn = async (index: number) => {
    const answer = await previews.serve(new URL(previews.url({ conversationId: "chat", attachmentId: seen.files![index]!.id })), h.desktopChat);
    return [answer.status, answer.headers.get("content-type"), Buffer.from(await answer.arrayBuffer())];
  };
  assert.deepEqual([await drawn(0), await drawn(1)], [[200, "image/png", PNG], [200, "image/svg+xml", SVG]]);
  assert.equal((await drawn(2))[0], 404);
  // A member gets a picture as an image, a text as its text, and a picture no model takes as a path.
  const image = toolImageResult(await computer.tool("app_artifact_read_file", { artifactId, file: "menu.png" })) as { content: Array<{ type: string; data?: string }> };
  assert.equal(image.content.find(({ type }) => type === "image")?.data, PNG.toString("base64"));
  assert.match(inspect(await computer.tool("app_artifact_read_file", { artifactId, file: "notes.md" })), /textContent: '# Notes'/);
  assert.match(inspect(await computer.tool("app_artifact_read_file", { artifactId, file: "scheme.svg" }), { breakLength: Infinity }), /localPath: '[^']+\.svg'/);
  assert.match(inspect(await computer.tool("app_artifact_read_file", { artifactId, file: "gone.png" })), /Its files: "menu.png", "scheme.svg", "notes.md"/);
});

test("a file that cannot go into a paper leaves nothing behind", async (t) => {
  const { h, computer } = await paperStand(t);
  const artifactId = published(await computer.tool("app_artifact_create", { name: "Plan", content: "Text" })).summary.id;
  await writeFile(path.join(h.dir, "outside.png"), PNG);
  await writeFile(path.join(computer.repo, "a.png"), PNG);
  const refusal = async (args: Record<string, unknown>) => ((await computer.tool("app_artifact_add_file", { artifactId, ...args })) as { error?: { message: string } }).error?.message ?? "";
  assert.match(await refusal({ sourcePath: path.join(h.dir, "outside.png") }), /outside allowed roots/);
  assert.match(await refusal({ sourcePath: "gone.png" }), /could not be inspected/);
  assert.match(await refusal({}), /Pass sourcePath/);
  assert.ok(await refusal({ sourcePath: "a.png", artifactId: "nope" }));
  const kept = () => readdir(path.join(computer.disk, "attachments")).catch(() => []);
  assert.deepEqual(await kept(), []);
  const first = value<Added>(await computer.tool("app_artifact_add_file", { artifactId, sourcePath: "a.png" }));
  const again = value<Added>(await computer.tool("app_artifact_add_file", { artifactId, sourcePath: "a.png" }));
  assert.equal(again.file.id, first.file.id, "the same file again is the one that is there");
  assert.equal((await kept()).length, 1);
});

test("the phone gets a paper's file of a chat it sees from the server", async (t) => {
  const h = await phoneHub(t);
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [{ deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }] });
  const write = async (op: ReturnType<typeof createChat>) => answerOf({ body: (await h.call(h.owner, "POST", "/v3/ops", { ops: [op] })).body } as never);
  await write(createChat("chat"));
  await write(createChat("other"));
  const artifactId = (await write(artifactOp("artifact.create", "chat", "user", { name: "Plan", content: "![a](a.png)" }))).value!.summary!.id;
  const hubBlob = await new HubClient({ url: h.base, identity: async () => h.owner }).uploadBytes(PNG);
  const file = { id: "picture-1", filename: "a.png", mimeType: "image/png", sizeBytes: PNG.length, storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2026-12-31T00:00:00.000Z", addedBy: "user", hubBlob };
  assert.ok((await write(artifactOp("artifact.file.add", "chat", "user", { artifactId, file }))).ok);
  const { client } = await pairPhone(h);
  const read = (conversationId: string) => client.getJson<{ dataBase64?: string; reason?: string }>("/v1/phone/attachment", { conversationId, attachmentId: "picture-1" });
  assert.equal((await read("chat")).dataBase64, PNG.toString("base64"));
  assert.equal((await read("other")).reason, "unavailable");
});
