import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import type { AppMcpActor } from "../appMcp";
import { MemberAccess, type AskUser, type MemberAccessDependencies } from "./memberAccess";

const member = (fields: Partial<AppMcpActor> = {}): AppMcpActor =>
  ({ conversationId: "chat", participantId: "ana", runId: "run-1", agentMode: "default", ...fields }) as AppMcpActor;

/** The User's cards: each is answered by the test. */
function cards(): { ask: AskUser; asked: string[]; answer(allow: boolean, message?: string): void; answerLast(allow: boolean): void } {
  const asked: string[] = [];
  const open: Array<(answer: Record<string, unknown>) => void> = [];
  return {
    asked,
    ask: (_actor, request, signal) => new Promise((resolve) => {
      asked.push(JSON.stringify(request.input));
      signal?.addEventListener("abort", () => resolve({ behavior: "deny" }));
      open.push(resolve);
    }),
    answer: (allow, message) => open.shift()!({ behavior: allow ? "allow" : "deny", message }),
    answerLast: (allow) => open.pop()!({ behavior: allow ? "allow" : "deny" })
  };
}

const accessOf = (deps: Partial<MemberAccessDependencies> = {}): MemberAccess =>
  new MemberAccess({ offered: () => true, turnRuns: () => true, allowedSites: () => [], askUser: cards().ask, allowedInChat: async () => () => false, ...deps });

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("the project's own pages and the sites she listed need no card; another site does, however alike", async () => {
  const access = accessOf({ allowedSites: () => ["linear.app"] });
  const may = (url: string, actor = member()) => access.mayUse(actor, url, "/project");
  for (const url of ["", "about:blank", "http://localhost:3000/", "http://127.0.0.1:8000/x", "https://www.linear.app/team"]) assert.equal(await may(url), true, url);
  for (const url of ["https://example.com/", "https://linear.app.evil.dev/", "https://linear.app:8443/", "https://localhost.evil.dev/", "http://192.168.1.1/"]) {
    assert.equal(await may(url), false, url);
  }
  // A mode that asks nothing opens any site, for a member that may use the web at all.
  for (const webAccess of [true, false]) {
    const runPermissions = { ...normalizeChatAgentPermissions(undefined), webAccess };
    assert.equal(await may("https://example.com/", member({ agentMode: "full-access", runPermissions })), webAccess);
  }
  // Codex's Plan only looks: a page with her sign-ins is asked about.
  const planning = { ...normalizeChatAgentPermissions(undefined), webAccess: true, cliApprovals: true as const, codexPlanMode: true as const };
  assert.equal(may("https://example.com/", member({ agentMode: "auto", runPermissions: planning })), false);
});

test("a dev server's command runs without a card only in a mode that asks before none", async () => {
  const user = cards();
  const access = accessOf({ askUser: user.ask });
  const rights = normalizeChatAgentPermissions(undefined);
  const start = (agentMode: AppMcpActor["agentMode"], runPermissions = rights, signal?: AbortSignal) =>
    access.requireCommand(member({ agentMode, runPermissions }), "npm run dev", "Start web", signal);
  await start("auto");
  await start("full-access");
  assert.equal(user.asked.length, 0);
  const denied = { ...rights, shell: { ...rights.shell, rules: [{ action: "deny" as const, match: "prefix" as const, pattern: "rm" }] } };
  const asks = [start("default"), start("default"), start("auto", { ...rights, cliApprovals: true as const, codexPlanMode: true as const }), start("full-access", denied)];
  await settled();
  assert.equal(user.asked.length, asks.length, "one card starts one server");
  for (const _ of asks) user.answer(true);
  await Promise.all(asks);
  // A call given up before its card, or while it is open, starts nothing.
  await assert.rejects(start("default", rights, AbortSignal.abort()));
  assert.equal(user.asked.length, asks.length);
  const given = new AbortController();
  const waiting = assert.rejects(start("default", rights, given.signal), /aborted/);
  await settled();
  given.abort();
  await waiting;
});

test("a file opens only inside the project, whatever leads to it; with full access any does", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "browser-access-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project");
  await mkdir(root);
  await Promise.all([writeFile(path.join(root, "a.html"), ""), writeFile(path.join(dir, "secret.html"), "")]);
  await symlink(path.join(dir, "secret.html"), path.join(root, "link.html"));
  const access = accessOf();
  const url = (...parts: string[]) => pathToFileURL(path.join(dir, ...parts)).href;
  assert.equal(await access.mayUse(member(), url("project", "a.html"), root), true);
  for (const outside of [url("secret.html"), url("project", "link.html"), url("project", "missing.html")]) {
    await assert.rejects(access.requirePage(member(), outside, root), /Only files of this chat's project/);
  }
  assert.equal(await access.mayUse(member({ agentMode: "full-access" }), url("secret.html"), root), true);
});

test("a site allowed once holds for the reply being written, for that member alone", async () => {
  const user = cards();
  const access = accessOf({ askUser: user.ask });
  // Two calls at once share one card.
  const both = Promise.all([access.requirePage(member(), "https://example.com/a", "/p"), access.requirePage(member(), "https://www.example.com/b", "/p")]);
  await settled();
  assert.equal(user.asked.length, 1);
  user.answer(true);
  await both;
  assert.equal(await access.mayUse(member(), "https://example.com/c", "/p"), true);
  assert.equal(await access.mayUse(member({ participantId: "bo" }), "https://example.com/", "/p"), false);
  assert.equal(await access.mayUse(member({ runId: "run-2" }), "https://example.com/", "/p"), false);
  assert.equal(access.mayUse(member(), "https://example.com/", "/p"), true, "a look on behalf of another turn takes nothing from this one");
});

test("an answer to an older turn's card takes nothing from the newer one; a turn that is over keeps nothing", async () => {
  const user = cards();
  const running = new Set(["run-1", "run-2"]);
  const access = accessOf({ askUser: user.ask, turnRuns: (runId) => running.has(runId!) });
  const older = access.requirePage(member(), "https://older.dev/", "/p");
  const newer = access.requirePage(member({ runId: "run-2" }), "https://newer.dev/", "/p");
  await settled();
  user.answerLast(true);
  await newer;
  user.answer(true);
  await older;
  assert.equal(access.mayUse(member({ runId: "run-2" }), "https://newer.dev/", "/p"), true);
  assert.equal(access.mayUse(member(), "https://older.dev/", "/p"), true, "both still run");

  running.delete("run-1");
  assert.equal(access.mayUse(member(), "https://older.dev/", "/p"), false, "what still works in the background asks again");
  const late = access.requirePage(member(), "https://older.dev/", "/p");
  await settled();
  user.answer(true);
  await late;
  const another = access.requirePage(member({ runId: "run-2" }), "https://another.dev/", "/p");
  await settled();
  user.answer(true);
  await another;
  assert.equal(access.mayUse(member(), "https://older.dev/", "/p"), true, "allowed once its reply was over, whatever another turn is allowed");
  assert.equal(access.mayUse(member({ runId: "run-2" }), "https://newer.dev/", "/p"), true);
});

test("a leave for the whole chat counts where the User is asked by mode, not in Auto", async () => {
  const access = accessOf({ allowedInChat: async () => (url) => url.startsWith("https://example.com/") });
  await access.readChatLeaves(member());
  assert.equal(access.mayUse(member(), "https://example.com/", "/p"), true);
  const runPermissions = { ...normalizeChatAgentPermissions(undefined), webAccess: false };
  assert.equal(access.mayUse(member({ agentMode: "auto", runPermissions }), "https://example.com/", "/p"), false);
});

test("the page a tab comes to rest on is the one asked about, again when it moved while User answered", async () => {
  const user = cards();
  const access = accessOf({ askUser: user.ask });
  // An allowed address that leads to another site, which leads to a third one.
  let page = "https://bank.example/";
  const arrival = access.requireArrivedPage(member(), async () => page, "/p");
  await settled();
  assert.deepEqual(user.asked, [`{"url":"https://bank.example/"}`]);
  page = "https://mail.example/inbox";
  user.answer(true);
  await settled();
  assert.equal(user.asked[1], `{"url":"https://mail.example/inbox"}`);
  user.answer(true);
  assert.equal(await arrival, page);
  // Back on a page of the project no card comes, and a refusal ends it.
  assert.equal(await access.requireArrivedPage(member(), async () => "http://localhost:3000/", "/p"), "http://localhost:3000/");
  const refused = assert.rejects(access.requireArrivedPage(member(), async () => "https://other.dev/", "/p"), /did not let you use other\.dev/);
  await settled();
  user.answer(false);
  await refused;
  assert.equal(user.asked.length, 3);
});

test("a refusal says why; a card given up by its call is asked again by the one waiting on it", async () => {
  const user = cards();
  const access = accessOf({ askUser: user.ask });
  const refused = assert.rejects(access.requirePage(member(), "https://example.com/", "/p"), /did not let you use example\.com in the browser\. Use the docs/);
  await settled();
  user.answer(false, "Use the docs.");
  await refused;

  const first = new AbortController();
  const given = assert.rejects(access.requirePage(member(), "https://other.dev/", "/p", first.signal));
  await settled();
  const waiting = access.requirePage(member(), "https://other.dev/", "/p");
  await settled();
  assert.equal(user.asked.length, 2);
  first.abort();
  await given;
  await settled();
  assert.equal(user.asked.length, 3);
  // The card given up is closed: the next answer is the new card's.
  user.answer(false);
  user.answer(true);
  await waiting;
});

test("a call that waits on another's card ends when it is given up itself", async () => {
  const user = cards();
  const access = accessOf({ askUser: user.ask });
  const first = access.requirePage(member(), "https://example.com/", "/p");
  const second = new AbortController();
  const given = assert.rejects(access.requirePage(member(), "https://example.com/x", "/p", second.signal), /aborted/);
  await settled();
  second.abort();
  await given;
  user.answer(true);
  await first;
  assert.equal(user.asked.length, 1);
});
