// A paper of two members on the User's server, for the tests of where it stands.
import assert from "node:assert/strict";
import type test from "node:test";
import type { HubOpsResponse } from "../../../shared/hubOps";
import { ArtifactService } from "../../../main/services/artifacts";
import { answersToSend } from "../../../shared/paperStatus";
import type { ChatMessage, ChatMessageMetadata, PaperSent, PublishedArtifactReadResult } from "../../../shared/types";
import { PaperNotices } from "../../paperNotices";
import { answerOf, artifactOp, createChat, hub, id, type Identity, userMessage } from "./hubOpsFixtures";

export const question = (name: string, ask: string, ...options: string[]): string =>
  `\`\`\`decision\nid: ${name}\nquestion: ${ask}\n${options.map((option) => `option: ${option} | ${option} it is`).join("\n")}\n\`\`\``;
export const DAY = question("day", "Which day?", "Friday", "Saturday");
export const PLACE = question("place", "Which place?", "Office", "Cafe");

/** A chat with @desk, who owns the paper, and @box, who writes it too. */
export async function paperStand(t: test.TestContext, content = `Meet.\n\n${DAY}`, made: Record<string, unknown> = {}) {
  const h = await hub(t);
  await h.write(h.owner, createChat("chat"));
  const notices = new PaperNotices(h.ops, h.storage.hubOps(), () => undefined);
  const telling: Promise<void>[] = [];
  h.ops.onApplied(({ entry }) => { telling.push(notices.applied(entry)); });
  const created = answerOf(await h.write(h.owner, artifactOp("artifact.create", "chat", "desk", { name: "Plan", content, contributors: ["box"], signable: true, draft: true, ...made })));
  assert.ok(created.ok, JSON.stringify(created.error));
  const artifactId = created.value!.summary!.id;

  const reader = new ArtifactService({ store: h.ops.artifacts.store, getMembers: async () => ["user", "desk", "box"], postNote: async () => undefined });
  const read = async (version?: number): Promise<PublishedArtifactReadResult> => {
    const answer = await reader.read("user", { conversationId: "chat", artifactId, ...(version ? { version } : {}) });
    assert.ok(answer.ok && answer.value.lifecycle === "published", JSON.stringify(answer));
    return answer.value;
  };
  /** An act on the paper; its error's words, when it was refused. */
  const act = async (kind: string, actor: string, request: Record<string, unknown> = {}, device: Identity = actor === "box" ? h.machine : h.owner): Promise<string | undefined> => {
    const response = await h.write(device, artifactOp(`artifact.${kind}`, "chat", actor, { artifactId, ...request }));
    const answer = answerOf(response);
    const [result] = response.body.results;
    return answer ? answer.error?.message : result!.status === "rejected" ? result!.reason : undefined;
  };
  /** A member's change of the text as it stands now. */
  const write = async (actor: string, text: string | ((content: string) => string), more: Record<string, unknown> = {}) => {
    const { version, summary } = await read();
    return act("revise", actor, { baseVersion: summary.headVersion, baseVersionEventId: version.versionEventId, draft: true, content: typeof text === "string" ? text : text(version.content), ...more });
  };
  const publish = async (actor: string, more: Record<string, unknown> = {}) => act("publishDraft", actor, { versionEventId: (await read()).version.versionEventId, ...more });
  const sign = async (actor: string, version: number) => act("sign", actor, { version });
  const pick = async (decisionId: string, option: string | null, device?: Identity) => {
    const asked = (await read()).decisions?.find((one) => one.id === decisionId)?.question ?? "?";
    return act("answer", "user", { decisionId, question: asked, answer: option === null ? null : { option } }, device);
  };

  /** Her Send all: what she picked, as her devices make the message of it. `only`: her answer to this one alone, with the Send of its card. */
  const sendAll = async (sent: { only?: string; papers?: PaperSent[]; comments?: ChatMessageMetadata["comments"]; device?: Identity; to?: string; /** What gets to the server before it. */ meanwhile?: () => Promise<unknown> } = {}) => {
    const { summary, version, decisions, locks } = await read();
    const to = sent.to ?? "p-desk";
    const answers = answersToSend({ artifactId, name: "Plan", version: version.version, draft: version.draft, content: version.content, decisions: sent.only ? decisions?.filter((one) => one.id === sent.only) : decisions, locks }, () => to, () => id("answer"));
    const message = userMessage(id("message"), "Answers", [to]);
    message.metadata = { ...message.metadata, comments: [...sent.comments ?? [], ...answers], ...(sent.only ? {} : { sentAll: true as const }), ...(sent.papers ? { papersSent: sent.papers } : {}) };
    await sent.meanwhile?.();
    return { summary, ...await post(message, sent.device) };
  };
  const post = async (message: ChatMessage, device: Identity = h.owner) => {
    const { body } = await h.write(device, { opId: id("op"), kind: "message.create", conversationId: "chat", message });
    return { message, refused: refusal(body) };
  };
  const takeBack = async (message: ChatMessage, device: Identity = h.owner) =>
    refusal((await h.write(device, { opId: id("op"), kind: "message.remove", conversationId: "chat", messageId: message.id })).body);
  const messages = async (): Promise<ChatMessage[]> => (await h.ops.chat("chat"))!.messages;
  const comment = (text = "Why?") => ({
    id: id("comment"), to: "p-desk", text, createdAt: new Date().toISOString(),
    place: { kind: "artifact" as const, artifactId, name: "Plan", version: 1, passage: { from: 0, to: 4, quote: "Meet", before: "", after: "" } }
  });
  /** What members were told by the server: the kind, and to whom. */
  const told = async (): Promise<string[]> => {
    while (telling.length) await telling.shift();
    return (await messages()).flatMap(({ metadata }) => (metadata?.paperNotice ? [`${metadata.paperNotice.kind} ${metadata.paperNotice.participantId}`] : []));
  };
  /** In one line: "Draft", or "v1 Published", with the version in force beside a Draft. */
  const stands = async (): Promise<string> => {
    const { headVersion, paper } = (await read()).summary;
    return paper!.status === "draft" ? `Draft${paper!.inForce ? ` beside v${paper!.inForce.version}` : ""}` : `v${headVersion} ${paper!.status}`;
  };
  /** Each question's answer, "?" with one she has not sent, and after a slash what she sent before it. */
  const answers = async (): Promise<Record<string, string>> => Object.fromEntries(((await read()).decisions ?? []).map(({ id: name, answer, sent }) =>
    [name, `${answer ? `${answer.option ?? answer.words}${answer.unsent ? "?" : ""}` : "-"}${sent ? `/${sent.option}` : ""}`]));
  return { h, notices, artifactId, read, act, write, publish, sign, pick, sendAll, post, takeBack, messages, comment, told, stands, answers };
}

const refusal = ({ results: [result] }: HubOpsResponse): string | undefined => (result!.status === "rejected" ? result!.reason : undefined);
