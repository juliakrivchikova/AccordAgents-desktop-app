import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ChatAppToolApproval, ChatParticipant, ChatRoleConfig, Conversation } from "../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../shared/chatPromptContext";
import { connectorSignInHost, matchMcpServer, parseConnectorSignInInput, signInReturnAddress, signInReturnsToMemberComputer } from "../../shared/connectorSignIn";
import type { CodexMcpSignIn } from "./cliAgents/types";
import { approvalHasCard, controlCardFromApproval } from "../../shared/mobileControlCards";
import { isHubApprovalCardAnswer, wantedHubCards } from "../../shared/hubCards";
import { APP_CONNECTOR_SIGN_IN_TOOL } from "../../shared/appMcpToolContracts";
import { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import { isChatAppToolApproval } from "./chat/approvals/approvalRecords";
import { appMcpToolNamesFor, appToolCapabilitiesForRun } from "./chat/turns/promptSections";
import { GENERIC_ROLE, mainSessionChat, member, sessionRecord } from "./chat/test/mainSessionFixtures";

const NOW = "2026-01-01T00:00:00.000Z";
const ROLE: ChatRoleConfig = { id: "engineer", label: "Engineer", instructions: "Answer directly.", version: 1, updatedAt: NOW };
const AUTH_URL = "https://claude.ai/api/organizations/org/mcp/start-auth/sentry?state=abc";
const CODEX_AUTH_URL = "https://mcp.notion.com/authorize?response_type=code&client_id=c1&redirect_uri=http%3A%2F%2F127.0.0.1%3A53123%2Fcallback&state=s1";
/** A server's own sign-in whose return Claude Code takes on its computer. */
const LOOPBACK_AUTH_URL = "https://github.com/login/oauth/authorize?client_id=c2&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=st1";

test("a connector already connected answers at once, with no card", async () => {
  const { service, storage, cli } = testService({ "claude.ai Sentry": "connected" });
  let signedIn = 0;
  service.setConnectorSignedInObserver(() => { signedIn += 1; });
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  assert.equal(signedIn, 0, "already connected: no sign-in through the card");
  assert.equal(result.status, "connected");
  assert.equal(approvals(storage).length, 0);
  assert.deepEqual(cli.sent.map((request) => request.subtype), ["mcp_status"]);
});

test("a name the CLI does not list gives the names like it, never the whole list", async () => {
  const servers: Record<string, string> = { "claude.ai Sentry": "needs-auth", "claude.ai Slack": "needs-auth" };
  for (let index = 0; index < 40; index++) servers[`plugin:p${index}:tool${index}`] = "needs-auth";
  const { service, storage } = testService(servers);
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "sentry-io" });
  assert.equal(result.status, "not_found");
  assert.deepEqual(result.similar, ["claude.ai Sentry"]);
  assert.equal(approvals(storage).length, 0);
});

test("signing in: the card carries the CLI's address, Done reconnects the server and the member gets connected", async () => {
  const { service, storage, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  let signedIn = 0;
  service.setConnectorSignedInObserver(() => { signedIn += 1; });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "Sentry", reason: "To read the crash in issue 42." });
  const card = await waitForCard(storage);
  assert.equal(card.toolName, APP_CONNECTOR_SIGN_IN_TOOL);
  assert.deepEqual(card.request, { kind: "connectorSignIn", connector: "claude.ai Sentry", action: "sign-in", authUrl: AUTH_URL, reason: "To read the crash in issue 42." });
  assert.equal(card.summary, "@admin needs you to sign in to claude.ai Sentry");
  assert.deepEqual(cli.sent.map((request) => request.subtype), ["mcp_status", "mcp_authenticate"]);

  // The User signs in in the browser, then presses Done.
  cli.servers["claude.ai Sentry"] = "needs-auth";
  cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  const result = await asking;

  assert.equal(result.status, "connected");
  assert.equal(signedIn, 1, "the usage signal is told once");
  assert.match(String(result.message), /available now, in this same reply/);
  assert.deepEqual(cli.sent.map((request) => request.subtype), ["mcp_status", "mcp_authenticate", "mcp_reconnect", "mcp_status"]);
  const answered = approvals(storage)[0];
  assert.equal(answered.status, "approved");
  assert.equal(typeof answered.consumedAt, "string");
  assert.equal(answered.error, undefined);
});

test("Done without finishing in the browser says the CLI still wants a sign-in", async () => {
  const { service, storage } = testService({ "claude.ai Sentry": "needs-auth" });
  let signedIn = 0;
  service.setConnectorSignedInObserver(() => { signedIn += 1; });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  const result = await asking;
  assert.equal(result.status, "needs-auth");
  assert.equal(signedIn, 0);
  assert.match(String(approvals(storage)[0].error), /still reports needs-auth/);
});

test("Not now declines, and nothing is reconnected", async () => {
  const { service, storage, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  let signedIn = 0;
  service.setConnectorSignedInObserver(() => { signedIn += 1; });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: false });
  const result = await asking;
  assert.equal(result.status, "declined");
  assert.equal(signedIn, 0);
  assert.equal(approvals(storage)[0].status, "denied");
  assert.equal(cli.sent.some((request) => request.subtype === "mcp_reconnect"), false);
});

test("a server that failed to connect asks for a reconnect, with no address", async () => {
  const { service, storage, cli } = testService({ "local-db": "failed" });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "local-db" });
  const card = await waitForCard(storage);
  assert.deepEqual(card.request, { kind: "connectorSignIn", connector: "local-db", action: "reconnect" });
  assert.equal(card.summary, "@admin can't reach local-db");
  assert.equal(cli.sent.some((request) => request.subtype === "mcp_authenticate"), false, "nothing to sign in to");
  cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  assert.equal((await asking).status, "connected");
});

test("asked again while its card waits, the member joins that card and its sign-in is not started again", async () => {
  const { service, storage, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  const firstGivesUp = new AbortController();
  const first = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" }, firstGivesUp.signal);
  const card = await waitForCard(storage);
  const second = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  await waitFor(() => cli.sent.filter((request) => request.subtype === "mcp_status").length >= 2);
  await delay(20);
  assert.equal(cli.sent.filter((request) => request.subtype === "mcp_authenticate").length, 1, "a second sign-in would spoil the one the User may be in");
  assert.equal(approvals(storage).length, 1);

  firstGivesUp.abort();
  assert.equal((await first).status, "expired");
  assert.equal(approvals(storage)[0].status, "pending", "the other call still waits on it");

  cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  assert.equal((await second).status, "connected");
  assert.equal(cli.sent.filter((request) => request.subtype === "mcp_reconnect").length, 1);
});

test("Done keeps the card open, here and on the User's server, until what came of it is recorded", async () => {
  const { service, storage, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  let finishReconnect!: () => void;
  const reconnecting = new Promise<void>((resolve) => { finishReconnect = resolve; });
  cli.reconnectGate = reconnecting;
  cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  await waitFor(() => cli.sent.some((request) => request.subtype === "mcp_reconnect"));
  const answered = approvals(storage)[0];
  assert.equal(answered.status, "approved");
  assert.equal(approvalHasCard(answered), true, "its server card is kept, not settled before the result");
  assert.equal(wantedHubCards(storage.current, { approval: () => true, message: () => true })[0]?.keepOnly, true);
  const phone = controlCardFromApproval(CHAT_ID, answered);
  assert.deepEqual([phone.status, phone.waiting, phone.outcome, phone.options.length], ["answered", true, "Reconnecting claude.ai Sentry…", 0]);
  finishReconnect();
  assert.equal((await asking).status, "connected");
  assert.equal(approvalHasCard(approvals(storage)[0]), false, "settled once recorded, with the result");
});

test("a turn that ends closes its card as closed, never as the User's Not now", async () => {
  const { service, storage } = testService({ "claude.ai Sentry": "needs-auth" });
  const asking = service.requestConnectorSignInFromTool(actor({ runId: "run-2" }), { connector: "claude.ai Sentry" });
  await waitForCard(storage);
  const chat = clone(storage.current);
  chatParts(service).approvalDecisions.markPendingAppToolApprovalsForRunTerminal(chat, "run-2", "Stopped by user.");
  storage.current = chat;
  const result = await asking;
  assert.equal(result.status, "expired");
  assert.equal(approvals(storage)[0].status, "cancelled");
  assert.equal(approvals(storage)[0].error, "Stopped by user.");
});

test("a member removed while its card waits: the card closes and the call ends", async () => {
  const { service, storage } = testService({ "claude.ai Sentry": "needs-auth" });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  await waitForCard(storage);
  const chat = clone(storage.current);
  chatParts(service).members.cleanupRemovedParticipantState(chat, (chat.metadata.participants as ChatParticipant[])[0], NOW);
  storage.current = chat;
  assert.equal((await asking).status, "expired");
  assert.equal(approvals(storage)[0].status, "expired");
});

test("a sign-in whose return address is not in its link cannot be finished away from the member's computer", async () => {
  const { service, storage, cli } = testService({ "github": "needs-auth" });
  cli.callbackExpected = true;
  cli.authUrl = "https://github.com/login/oauth/authorize?request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3Aabc&client_id=x";
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "github" });
  const card = await waitForCard(storage);
  const phone = controlCardFromApproval(CHAT_ID, card);
  assert.match(phone.summary ?? "", /cannot be done from this phone/);
  assert.equal(phone.signInUrl, undefined, "nothing to open that could come back here");
  assert.equal(phone.signInReturnTo, undefined);
  // An unanswered card keeps its call waiting for half an hour, and the test file with it.
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: false });
  assert.equal((await asking).status, "declined");
});

test("a sign-in that returns to the member's computer, finished elsewhere: the address the browser landed on goes to Claude Code", async () => {
  const { service, storage, cli } = testService({ "github": "needs-auth" });
  cli.callbackExpected = true;
  cli.authUrl = LOOPBACK_AUTH_URL;
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "github" });
  const card = await waitForCard(storage);
  assert.equal((card.request as { callbackOnMemberComputer?: boolean }).callbackOnMemberComputer, true);
  const phone = controlCardFromApproval(CHAT_ID, card);
  assert.equal(phone.signInUrl, LOOPBACK_AUTH_URL, "the phone opens the sign-in too");
  assert.equal(phone.signInReturnTo, "http://localhost:4567/callback", "and asks for the page the browser landed on");

  // Another sign-in's return is refused before anything is claimed: the card stays open.
  await assert.rejects(service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true,
    signInCallbackUrl: "http://localhost:4567/callback?code=c0&state=other" }), /not the address this sign-in returned to/);
  assert.equal(approvals(storage)[0].status, "pending");

  cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true,
    signInCallbackUrl: " http://localhost:4567/callback?code=c1&state=st1 " });
  const result = await asking;
  assert.equal(result.status, "connected");
  assert.deepEqual(cli.sent.map((request) => request.subtype), ["mcp_status", "mcp_authenticate", "mcp_oauth_callback_url", "mcp_reconnect", "mcp_status"]);
  assert.deepEqual(cli.sent[2], { subtype: "mcp_oauth_callback_url", serverName: "github", callbackUrl: "http://localhost:4567/callback?code=c1&state=st1" });
});

test("Claude Code refusing the pasted return reaches the member and the card in its own words, with no reconnect", async () => {
  const { service, storage, cli } = testService({ "github": "needs-auth" });
  cli.callbackExpected = true;
  cli.authUrl = LOOPBACK_AUTH_URL;
  cli.refuseCallback = "Callback URL not accepted: it belongs to a different sign-in attempt (OAuth state mismatch)";
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "github" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true,
    signInCallbackUrl: "http://localhost:4567/callback?code=c1&state=st1" });
  const result = await asking;
  assert.equal(result.status, "error");
  assert.match(String(result.message), /could not finish signing in to github: Callback URL not accepted/);
  assert.equal(cli.sent.some((request) => request.subtype === "mcp_reconnect"), false);
  await waitFor(() => typeof approvals(storage)[0].consumedAt === "string");
  assert.match(String(approvals(storage)[0].error), /OAuth state mismatch/);
});

test("Codex finished elsewhere: the pasted return reaches Codex's own listener on the member's computer", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  const hits: string[] = [];
  const listener = createServer((request, response) => {
    hits.push(String(request.url));
    codex.complete("notion", true);
    codex.servers.notion = "connected";
    response.end("Authentication complete. You may close this window.");
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  try {
    const port = (listener.address() as AddressInfo).port;
    codex.authUrl = `https://mcp.notion.com/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A${port}%2Fcallback&state=s1`;
    const asking = service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
    const card = await waitForCard(storage);
    await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true,
      signInCallbackUrl: `http://127.0.0.1:${port}/callback?code=k1&state=s1` });
    const result = await asking;
    assert.equal(result.status, "connected");
    assert.deepEqual(hits, ["/callback?code=k1&state=s1"]);
  } finally {
    listener.close();
  }
});

test("Codex no longer listening for the pasted return says so instead of waiting for a sign-in that cannot come", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  codex.authUrl = `https://mcp.notion.com/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A${port}%2Fcallback&state=s1`;
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true,
    signInCallbackUrl: `http://127.0.0.1:${port}/callback?code=k1&state=s1` });
  const result = await asking;
  assert.equal(result.status, "error");
  assert.match(String(result.message), /no longer waiting for this sign-in/);
});

test("a pasted return counts only as this sign-in's own: its loopback address and path, with the server's answer", () => {
  assert.equal(signInReturnAddress(LOOPBACK_AUTH_URL, "http://localhost:4567/callback?code=c&state=st1"), "http://localhost:4567/callback?code=c&state=st1");
  assert.equal(signInReturnAddress(LOOPBACK_AUTH_URL, "http://localhost:4567/callback?error=access_denied&state=st1"),
    "http://localhost:4567/callback?error=access_denied&state=st1", "a refusal goes back too, for the CLI to say so");
  assert.equal(signInReturnAddress(LOOPBACK_AUTH_URL, "http://127.0.0.1:4567/callback?code=c&state=st1"), undefined, "another host");
  assert.equal(signInReturnAddress(LOOPBACK_AUTH_URL, "http://localhost:4568/callback?code=c&state=st1"), undefined, "another port");
  assert.equal(signInReturnAddress(LOOPBACK_AUTH_URL, "http://localhost:4567/other?code=c&state=st1"), undefined, "another path");
  assert.equal(signInReturnAddress(LOOPBACK_AUTH_URL, "http://localhost:4567/callback?state=st1"), undefined, "no answer from the server");
  assert.equal(signInReturnAddress(AUTH_URL, "http://localhost:4567/callback?code=c"), undefined, "a sign-in that does not return to a computer");
  assert.equal(isHubApprovalCardAnswer({ approve: true, signInCallbackUrl: "http://localhost:4567/callback?code=c" }), true);
  assert.equal(isHubApprovalCardAnswer({ approve: true, signInCallbackUrl: `http://localhost/${"x".repeat(9000)}` }), false);
});

test("a member's turn stopping closes its card unanswered", async () => {
  const { service, storage } = testService({ "claude.ai Sentry": "needs-auth" });
  const controller = new AbortController();
  chatParts(service).activeRuns.chatRunControllers.set("run-1", new Set([controller]));
  const asking = service.requestConnectorSignInFromTool(actor({ runId: "run-1" }), { connector: "claude.ai Sentry" });
  await waitForCard(storage);
  controller.abort();
  const result = await asking;
  assert.equal(result.status, "expired");
  assert.equal(approvals(storage)[0].status, "cancelled");
});

test("a sign-in address that is not a web page is never put on a card", async () => {
  const { service, storage, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  cli.authUrl = "file:///etc/passwd";
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  assert.equal(result.status, "error");
  assert.equal(approvals(storage).length, 0);
});

test("only Claude Code and Codex members sign in from the chat; others are told how", async () => {
  for (const kind of ["gemini-cli", "grok-cli"] as const) {
    const { service, storage, cli, codex } = testService({ "claude.ai Sentry": "needs-auth" }, { kind });
    const result = await service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
    assert.equal(result.status, "unsupported", kind);
    assert.equal(cli.sent.length + codex.logins.length, 0);
    assert.equal(approvals(storage).length, 0);
  }
});

test("Codex: the card carries the address Codex gave, and Done finds the server started again in the member's thread", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  let signedIn = 0;
  service.setConnectorSignedInObserver(() => { signedIn += 1; });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "notion", reason: "To read the spec page." });
  const card = await waitForCard(storage);
  assert.deepEqual(card.request, {
    kind: "connectorSignIn", connector: "notion", action: "sign-in", authUrl: CODEX_AUTH_URL, callbackOnMemberComputer: true, reason: "To read the spec page."
  });
  assert.deepEqual(codex.logins, [{ name: "notion", timeoutSecs: 1800 }], "Codex listens for the browser as long as the card waits");

  // The browser came back to Codex, which starts the server again by itself.
  codex.complete("notion", true);
  codex.servers.notion = "connected";
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  const result = await asking;
  assert.equal(result.status, "connected");
  assert.match(String(result.message), /available now, in this same reply/);
  assert.equal(signedIn, 1);
  assert.equal(approvals(storage)[0].error, undefined);
  assert.equal(typeof approvals(storage)[0].consumedAt, "string");
});

test("Codex: Done before the browser came back, and a sign-in Codex reports as failed, each reach the member", async () => {
  const notBack = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  notBack.codex.resultWait = 0;
  const asking = notBack.service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  const card = await waitForCard(notBack.storage);
  await notBack.service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  const result = await asking;
  assert.equal(result.status, "needs-auth");
  assert.match(String(result.message), /no sign-in to notion came back to Codex/);
  assert.match(String(approvals(notBack.storage)[0].error), /no sign-in to notion came back/);

  const failed = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  const failing = failed.service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  const failedCard = await waitForCard(failed.storage);
  failed.codex.complete("notion", false, "invalid_grant");
  await failed.service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: failedCard.id, approve: true });
  const failure = await failing;
  assert.equal(failure.status, "error");
  assert.match(String(failure.message), /Codex could not sign in to notion: invalid_grant/);
});

test("Codex: a sign-in from before this card does not count", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  codex.resultWait = 0;
  codex.complete("notion", true, undefined, Date.now() - 60_000);
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  assert.equal((await asking).status, "needs-auth");
});

test("Codex: a server that failed for another reason gets no card, since signing in does not fix it", async () => {
  const { service, storage, codex } = testService({ "local-db": "failed", notion: "connected", off: "disabled" }, { kind: "codex-cli" });
  const failed = await service.requestConnectorSignInFromTool(actor(), { connector: "local-db" });
  assert.equal(failed.status, "failed");
  assert.match(String(failed.message), /Codex reports failed for local-db/);
  assert.equal((await service.requestConnectorSignInFromTool(actor(), { connector: "notion" })).status, "connected");
  const off = await service.requestConnectorSignInFromTool(actor(), { connector: "off" });
  assert.equal(off.status, "disabled");
  assert.match(String(off.message), /enabled = false/);
  assert.equal(approvals(storage).length, 0);
  assert.equal(codex.logins.length, 0);
});

test("Codex: right after the sign-in its old state is not taken for the result", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  const card = await waitForCard(storage);
  codex.complete("notion", true);
  // Codex reports the state from before the sign-in a moment longer.
  let asked = 0;
  codex.statusOf = (name) => (++asked < 3 ? "failed" : name === "notion" ? "connected" : undefined);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  assert.equal((await asking).status, "connected");
});

test("Codex: a server still starting is told as such, not as a failure", async () => {
  const { service } = testService({ notion: "pending" }, { kind: "codex-cli" });
  // The member's CLI gives up on the call before the 15 s Codex is given.
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "notion" }, AbortSignal.timeout(30));
  assert.equal(result.status, "pending");
  assert.match(String(result.message), /still starting notion/);
});

test("Codex: a member with no live Codex process here says so, and what to do instead", async () => {
  const { service, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  codex.live = false;
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  assert.equal(result.status, "unavailable");
  assert.match(String(result.message), /no live Codex process.*codex mcp login/);
});

test("Codex: the member's process replaced before Done, the process the sign-in started in tells how it went", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "notion" });
  const card = await waitForCard(storage);
  codex.complete("notion", true);
  codex.generation += 1;
  // The new process is still starting the server it now has a sign-in for.
  let asked = 0;
  codex.statusOf = () => (++asked < 3 ? "failed" : "connected");
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  assert.equal((await asking).status, "connected");
});

test("Codex: the member's turn stopping while Done waits for Codex closes it as stopped, not as a failed sign-in", async () => {
  const { service, storage, codex } = testService({ notion: "needs-auth" }, { kind: "codex-cli" });
  codex.resultWait = 60_000;
  const controller = new AbortController();
  chatParts(service).activeRuns.chatRunControllers.set("run-3", new Set([controller]));
  const asking = service.requestConnectorSignInFromTool(actor({ runId: "run-3" }), { connector: "notion" });
  const card = await waitForCard(storage);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: true });
  await delay(20);
  controller.abort();
  const result = await asking;
  assert.equal(result.status, "cancelled");
  assert.match(String(approvals(storage)[0].error), /turn stopped before Codex confirmed/);
});

test("a member with no live process here says so", async () => {
  const { service, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  cli.live = false;
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  assert.equal(result.status, "unavailable");
});

test("the CLI's refusal reaches the member in its own words", async () => {
  const { service, cli } = testService({ "claude.ai Sentry": "needs-auth" });
  cli.refuse = "mcp_authenticate is not supported in this context (callback not registered)";
  const result = await service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  assert.equal(result.status, "error");
  assert.match(String(result.message), /callback not registered/);
});

test("a sign-in card survives the chat being read back from storage", async () => {
  const { service, storage } = testService({ "claude.ai Sentry": "needs-auth" });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  const card = await waitForCard(storage);
  assert.equal(isChatAppToolApproval(card), true);
  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: card.id, approve: false });
  await asking;
});

test("a card no call waits on any more (the app restarted) is closed, never answered into nothing", async () => {
  const { service, storage } = testService({ "claude.ai Sentry": "needs-auth" });
  const asking = service.requestConnectorSignInFromTool(actor(), { connector: "claude.ai Sentry" });
  const waitingCard = await waitForCard(storage);
  await service.hydrateContextUsage(clone(storage.current));
  assert.equal(approvals(storage)[0].status, "pending", "a card a call still waits on stays");

  // The same chat read by a new process: nothing waits on its card.
  const restarted = testService({ "claude.ai Sentry": "needs-auth" });
  restarted.storage.current = clone(storage.current);
  await restarted.service.hydrateContextUsage(clone(restarted.storage.current));
  assert.equal(approvals(restarted.storage)[0].status, "expired");
  assert.match(String(approvals(restarted.storage)[0].error), /No member is waiting/);

  const stuck = testService({ "claude.ai Sentry": "needs-auth" });
  stuck.storage.current = clone(storage.current);
  (stuck.storage.current.metadata.pendingAppToolApprovals as ChatAppToolApproval[])[0].status = "approved";
  await stuck.service.hydrateContextUsage(clone(stuck.storage.current));
  const closedAfterQuit = approvals(stuck.storage)[0];
  assert.equal(typeof closedAfterQuit.consumedAt, "string", "a Done whose reconnect the app quit before is closed");
  assert.match(String(closedAfterQuit.error), /closed before it could reconnect/);

  const answered = testService({ "claude.ai Sentry": "needs-auth" });
  answered.storage.current = clone(storage.current);
  await answered.service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: waitingCard.id, approve: true });
  assert.equal(approvals(answered.storage)[0].status, "expired", "Done on such a card closes it");
  assert.equal(answered.cli.sent.length, 0, "and reconnects nothing");

  await service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId: waitingCard.id, approve: false });
  assert.equal((await asking).status, "declined");
});

test("the phone's card: Sign in opens the CLI's address, Done and Not now answer", () => {
  const approval = {
    id: "a1", conversationId: CHAT_ID, requesterParticipantId: "claude-1", requesterHandle: "claude", requesterRoleConfigId: ROLE.id,
    toolName: APP_CONNECTOR_SIGN_IN_TOOL, capability: "permissions.request", status: "pending",
    request: { kind: "connectorSignIn", connector: "claude.ai Sentry", action: "sign-in", authUrl: AUTH_URL, reason: "For issue 42." },
    summary: "@claude needs you to sign in to claude.ai Sentry", createdAt: NOW, updatedAt: NOW
  } as ChatAppToolApproval;
  const card = controlCardFromApproval(CHAT_ID, approval);
  assert.equal(card.title, "@claude needs you to sign in to claude.ai Sentry");
  assert.equal(card.signInUrl, AUTH_URL);
  assert.equal(card.summary, "For issue 42. Sign in opens claude.ai in your browser. When you have finished, tap Done.");
  assert.deepEqual(card.options, [{ id: "allow", label: "Done" }, { id: "deny", label: "Not now" }]);
  const reconnect = controlCardFromApproval(CHAT_ID, { ...approval, request: { kind: "connectorSignIn", connector: "local-db", action: "reconnect" } } as ChatAppToolApproval);
  assert.equal(reconnect.signInUrl, undefined);
  assert.deepEqual(reconnect.options.map((option) => option.label), ["Reconnect", "Not now"]);
});

test("the member's words: its connector, matched as the CLI names it", () => {
  const servers = [{ name: "claude.ai Sentry", status: "needs-auth" }, { name: "plugin:acme:sentry", status: "connected" }, { name: "late", status: "failed" }];
  assert.deepEqual(matchMcpServer(servers, "claude.ai sentry"), { kind: "match", server: servers[0] });
  assert.deepEqual(matchMcpServer(servers, "Sentry"), { kind: "ambiguous", names: ["claude.ai Sentry", "plugin:acme:sentry"] });
  assert.deepEqual(matchMcpServer(servers, "LATE"), { kind: "match", server: servers[2] });
  assert.deepEqual(matchMcpServer(servers, "datadog"), { kind: "none", suggestions: [] });
  assert.throws(() => parseConnectorSignInInput({}), /connector is required/);
  assert.deepEqual(parseConnectorSignInInput({ connector: " late ", reason: " why " }), { connector: "late", reason: "why" });
  assert.equal(connectorSignInHost("javascript:alert(1)"), undefined);
  assert.equal(connectorSignInHost(AUTH_URL), "claude.ai");
  assert.equal(signInReturnsToMemberComputer(CODEX_AUTH_URL), true);
  assert.equal(signInReturnsToMemberComputer("https://x.test/a?redirect_uri=http%3A%2F%2Flocalhost%3A9%2Fcb"), true);
  assert.equal(signInReturnsToMemberComputer("https://x.test/a?redirect_uri=http%3A%2F%2F%5B%3A%3A1%5D%3A9%2Fcb"), true);
  assert.equal(signInReturnsToMemberComputer("https://x.test/a?redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb"), false);
  assert.equal(signInReturnsToMemberComputer(AUTH_URL), false);
  assert.equal(signInReturnsToMemberComputer("not a url"), false);
});

test("the sign-in tool goes only to members whose CLI signs its live process in, and no role gives it to another", () => {
  for (const kind of ["claude-code", "codex-cli", "gemini-cli", "grok-cli"] as const) {
    const participant = member(`${kind}-id`, kind.split("-")[0], { kind });
    const conversation = { ...mainSessionChat([participant]), metadata: { participants: [participant] } } as Conversation;
    const session = { ...sessionRecord(participant, "s", GENERIC_ROLE), roleAppToolCapabilities: ["connectors.sign-in" as const] };
    const tools = appMcpToolNamesFor(appToolCapabilitiesForRun(conversation, participant, session, normalizeChatAgentPermissions(participant.permissions)));
    assert.equal(tools.includes(APP_CONNECTOR_SIGN_IN_TOOL), kind === "claude-code" || kind === "codex-cli", kind);
  }
});

// --- helpers ------------------------------------------------------------------

const CHAT_ID = "chat-connector";

function actor(patch: Record<string, unknown> = {}): any {
  return {
    conversationId: CHAT_ID, participantId: "claude-admin", roleConfigId: ROLE.id, roleConfigVersion: 1,
    capabilities: ["permissions.request"], triggerMessageId: "m1", ...patch
  };
}

function approvals(storage: any): ChatAppToolApproval[] {
  return (storage.current.metadata.pendingAppToolApprovals ?? []) as ChatAppToolApproval[];
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await delay(5);
  }
  throw new Error("timed out waiting");
}

async function waitForCard(storage: any): Promise<ChatAppToolApproval> {
  await waitFor(() => approvals(storage).some((approval) => approval.status === "pending"));
  return approvals(storage).find((approval) => approval.status === "pending")!;
}

/** The member's live Claude Code process, as its control requests see it. */
function fakeCli(servers: Record<string, string>) {
  const cli = {
    servers,
    sent: [] as Array<Record<string, unknown>>,
    authUrl: AUTH_URL,
    live: true,
    refuse: undefined as string | undefined,
    onReconnect: undefined as ((name: string) => void) | undefined,
    reconnectGate: undefined as Promise<void> | undefined,
    callbackExpected: false,
    refuseCallback: undefined as string | undefined,
    async memberClaudeControl(_conversationId: string, _participantId: string, request: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
      if (!cli.live) return undefined;
      cli.sent.push(request);
      if (cli.refuse && request.subtype === "mcp_authenticate") throw new Error(cli.refuse);
      if (request.subtype === "mcp_status") return { mcpServers: Object.entries(cli.servers).map(([name, status]) => ({ name, status })) };
      if (request.subtype === "mcp_authenticate") return { authUrl: cli.authUrl, requiresUserAction: true, callbackExpected: cli.callbackExpected };
      if (request.subtype === "mcp_oauth_callback_url") {
        if (cli.refuseCallback) throw new Error(cli.refuseCallback);
        return {};
      }
      if (request.subtype === "mcp_reconnect") {
        await cli.reconnectGate;
        cli.onReconnect?.(String(request.serverName));
        return {};
      }
      throw new Error(`unexpected ${String(request.subtype)}`);
    }
  };
  return cli;
}

/** The member's live Codex app-server, as its MCP sign-in requests see it. */
function fakeCodex(servers: Record<string, string>) {
  const completions: Array<{ name: string; success: boolean; error?: string; at: number; generation: number }> = [];
  const codex = {
    servers,
    logins: [] as Array<{ name: string; timeoutSecs: number }>,
    authUrl: CODEX_AUTH_URL,
    live: true,
    resultWait: 200,
    /** Bumped when the member's process is replaced: each process hears only its own sign-ins. */
    generation: 0,
    statusOf: undefined as ((name: string) => string | undefined) | undefined,
    complete(name: string, success: boolean, error?: string, at = Date.now()): void {
      completions.push({ name, success, ...(error ? { error } : {}), at, generation: codex.generation });
    },
    memberCodexMcp(): CodexMcpSignIn | undefined {
      if (!codex.live) return undefined;
      const generation = codex.generation;
      return {
        // Codex lists the servers its thread started; one turned off only by its name.
        servers: async () => Object.entries(codex.servers).filter(([, status]) => status !== "disabled").map(([name, status]) => ({ name, status })),
        server: async (name) => {
          const status = codex.statusOf?.(name) ?? codex.servers[name];
          return status ? { name, status } : undefined;
        },
        login: async (name, timeoutSecs) => {
          codex.logins.push({ name, timeoutSecs });
          return { authUrl: codex.authUrl, loginId: "l1" };
        },
        loginResult: async (name, since, waitMs, signal) => {
          const deadline = Date.now() + Math.min(waitMs, codex.resultWait);
          for (;;) {
            const mine = completions.filter((item) => item.name === name && item.at >= since && item.generation === generation);
            const found = mine.find((item) => item.success) ?? mine.at(-1);
            if (found || Date.now() >= deadline || signal?.aborted) return found ? { success: found.success, ...(found.error ? { error: found.error } : {}) } : undefined;
            await delay(5);
          }
        }
      };
    }
  };
  return codex;
}

function testService(servers: Record<string, string>, participantPatch: Partial<ChatParticipant> = {}) {
  const participant: ChatParticipant = {
    id: "claude-admin", handle: "admin", roleConfigId: ROLE.id, kind: "claude-code", agentMode: "default",
    permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions()), ...participantPatch
  };
  const conversation: Conversation = {
    id: CHAT_ID, title: "Connector test", kind: "chat", createdAt: NOW, updatedAt: NOW, findings: [],
    messages: [{ id: "m1", role: "user", content: "Look at the crash in Sentry.", createdAt: NOW } as any],
    metadata: { participants: [participant], participantSessions: [] }
  };
  const storage = {
    current: clone(conversation),
    async getConversation(id: string): Promise<Conversation | undefined> {
      return this.current?.id === id ? clone(this.current) : undefined;
    },
    async saveConversation(saved: Conversation): Promise<void> {
      this.current = clone(saved);
    },
    conversationTombstones() {
      return { isDeleted: async () => false, mark: async () => undefined, pendingCopies: async () => [] };
    }
  };
  const settings = {
    async getPublicSettings(): Promise<Record<string, unknown>> {
      return { chatRoleConfigs: [ROLE], chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT };
    }
  };
  const cli = fakeCli(servers);
  const codex = fakeCodex(servers);
  const cliRunner: any = {
    async detectAgents(): Promise<[]> { return []; },
    memberClaudeControl: cli.memberClaudeControl,
    memberCodexMcp: codex.memberCodexMcp,
    async run(): Promise<Record<string, unknown>> { throw new Error("No turn expected in this test."); }
  };
  const debugLogs = { async write(): Promise<void> { return undefined; } };
  return { service: new ChatService(storage as never, settings as never, cliRunner as never, debugLogs as never), storage, cli, codex };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
