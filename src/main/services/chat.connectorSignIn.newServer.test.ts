import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ChatConnectorSignInRequest } from "../../shared/types";
import { newMcpServerAddress, parseConnectorSignInInput } from "../../shared/connectorSignIn";
import { controlCardFromApproval } from "../../shared/mobileControlCards";
import { chatParts } from "./chat/test/chatParts";
import { actor, approvals, AUTH_URL, CHAT_ID, clone, CODEX_AUTH_URL, testService, waitFor, waitForCard } from "./chat/test/connectorSignInFixtures";

// A member asks to connect an MCP server its CLI does not have, by its address.

const URL = "https://mcp.example.com/mcp";
const ASK = { connector: "example", url: URL, reason: "To read the orders." };
type Service = ReturnType<typeof testService>;

const answer = (service: Service["service"], approvalId: string, approve: boolean): Promise<unknown> =>
  service.respondToAppToolApproval({ conversationId: CHAT_ID, approvalId, approve });

test("a new server: its card shows the whole address, and nothing is touched before Connect", async () => {
  const { service, storage, mcp } = testService({});
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  const card = await waitForCard(storage);
  assert.deepEqual(card.request, { kind: "connectorSignIn", connector: "example", action: "add", serverUrl: URL, cli: "Claude Code", reason: "To read the orders." });
  assert.equal(card.summary, `@admin wants to connect example (${URL})`);
  assert.deepEqual(mcp.log, []);

  await answer(service, card.id, true);
  const result = await asking;
  assert.equal(result.status, "connected");
  assert.match(String(result.message), /^Added and connected/);
  assert.deepEqual(mcp.log, [`connect example ${URL}`, "save example"]);
  assert.equal(approvals(storage).length, 1, "a server that needs no sign-in has one card");
  assert.equal(typeof approvals(storage)[0].consumedAt, "string");
  assert.equal(approvals(storage)[0].error, undefined);
});

test("the card comes in every access mode of the member", async () => {
  for (const agentMode of ["default", "plan", "auto", "full-access"] as const) {
    const { service, storage, mcp } = testService({}, { agentMode });
    const asking = service.requestConnectorSignInFromTool(actor(), ASK);
    const card = await waitForCard(storage);
    assert.deepEqual(mcp.log, [], agentMode);
    await answer(service, card.id, false);
    await asking;
  }
});

test("Not now adds nothing, and the member hears it", async () => {
  const { service, storage, mcp } = testService({});
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  await answer(service, (await waitForCard(storage)).id, false);
  const result = await asking;
  assert.equal(result.status, "declined");
  assert.match(String(result.message), /Nothing was added/);
  assert.deepEqual(mcp.log, []);
});

for (const kind of ["claude-code", "codex-cli"] as const) {
  test(`${kind}: a server that wants a sign-in gets its sign-in card in the same call`, async () => {
    const { service, storage, mcp, cli, codex } = testService({}, { kind });
    mcp.answer = { status: "needs-auth" };
    const asking = service.requestConnectorSignInFromTool(actor(), ASK);
    const add = await waitForCard(storage);
    await answer(service, add.id, true);
    await waitFor(() => approvals(storage).some((item) => item.status === "pending"));
    const signIn = approvals(storage).find((item) => item.status === "pending")!;
    const request = signIn.request as ChatConnectorSignInRequest;
    assert.deepEqual([request.action, request.authUrl, request.afterApprovalId], ["sign-in", kind === "codex-cli" ? CODEX_AUTH_URL : AUTH_URL, add.id]);
    assert.equal(kind === "codex-cli" ? codex.logins.length : cli.sent.filter((item) => item.subtype === "mcp_authenticate").length, 1, "one sign-in, the one the card shows");
    assert.deepEqual(mcp.log, [`connect example ${URL}`, "save example"], "kept once its sign-in could start");

    cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
    if (kind === "codex-cli") {
      codex.servers.example = "connected";
      codex.complete("example", true);
    }
    await answer(service, signIn.id, true);
    assert.equal((await asking).status, "connected");
  });
}

test("added, then its sign-in not finished: it stays, and the member knows it waits", async () => {
  const { service, storage, mcp } = testService({});
  mcp.answer = { status: "needs-auth" };
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  await answer(service, (await waitForCard(storage)).id, true);
  await answer(service, (await waitForCard(storage)).id, false);
  const result = await asking;
  assert.equal(result.status, "declined");
  assert.match(String(result.message), /example stays added and waits for its sign-in/);
  assert.deepEqual(mcp.saved.example, { url: URL });
  assert.equal(mcp.log.includes("disconnect example"), false);
});

test("a server that does not answer, or wants a key, is taken back; the member gets the CLI's words", async () => {
  const silent = testService({});
  silent.mcp.answer = { status: "failed", error: "connect ECONNREFUSED" };
  const asking = silent.service.requestConnectorSignInFromTool(actor(), ASK);
  await answer(silent.service, (await waitForCard(silent.storage)).id, true);
  const result = await asking;
  assert.equal(result.status, "not_connected");
  assert.match(String(result.message), /connect ECONNREFUSED\. Nothing was added\.$/);
  assert.deepEqual(silent.mcp.log, [`connect example ${URL}`, "disconnect example"]);
  assert.match(String(approvals(silent.storage)[0].error), /ECONNREFUSED/, "her card says it too");

  const keyed = testService({});
  keyed.mcp.answer = { status: "needs-auth" };
  keyed.cli.refuse = "Dynamic Client Registration rejected (HTTP 404)";
  const wantsKey = keyed.service.requestConnectorSignInFromTool(actor(), ASK);
  await answer(keyed.service, (await waitForCard(keyed.storage)).id, true);
  assert.match(String((await wantsKey).message), /API key/);
  assert.deepEqual(keyed.mcp.saved, {});
  assert.deepEqual(keyed.cli.servers, {}, "gone from the live process too");
});

test("a name the CLI has for another address is refused with no card, and stays as it is", async () => {
  for (const kind of ["claude-code", "codex-cli"] as const) {
    const { service, storage, mcp } = testService({}, { kind });
    // In the settings, not in the live process: added in a terminal meanwhile.
    mcp.saved.example = { url: "https://other.example.com/mcp" };
    const result = await service.requestConnectorSignInFromTool(actor(), ASK);
    assert.equal(result.status, "name_taken", kind);
    assert.equal(approvals(storage).length, 0);
    assert.deepEqual(mcp.log, []);
  }
  // A command server of that name has no address at all.
  const live = testService({ Example: "connected" });
  assert.equal((await live.service.requestConnectorSignInFromTool(actor(), ASK)).status, "name_taken");
});

test("the same server, saved with a key after this member started: no card, the member asks for a restart", async () => {
  const { service, storage, mcp } = testService({});
  mcp.saved.example = { url: URL, onlyAtStart: true };
  const result = await service.requestConnectorSignInFromTool(actor(), ASK);
  assert.equal(result.status, "restart_needed");
  assert.match(String(result.message), /Restart in your menu/);
  assert.equal(approvals(storage).length, 0);
  assert.deepEqual(mcp.log, []);

  // Saved so while the card waited.
  const waiting = testService({});
  const asking = waiting.service.requestConnectorSignInFromTool(actor(), ASK);
  const card = await waitForCard(waiting.storage);
  waiting.mcp.saved.example = { url: URL, onlyAtStart: true };
  await answer(waiting.service, card.id, true);
  assert.equal((await asking).status, "restart_needed");
  assert.deepEqual(waiting.mcp.log, []);
});

test("the same server turned off in Codex: the member hears that, with no card", async () => {
  const { service, storage, mcp } = testService({ example: "disabled" }, { kind: "codex-cli" });
  mcp.saved.example = { url: URL };
  assert.equal((await service.requestConnectorSignInFromTool(actor(), ASK)).status, "disabled");
  assert.equal(approvals(storage).length, 0);
  mcp.saved.example = { url: "https://other.example.com/mcp" };
  assert.equal((await service.requestConnectorSignInFromTool(actor(), ASK)).status, "name_taken");
});

test("what stays in the settings after a failure is said as it is", async () => {
  const failing = async (prepare: (mcp: ReturnType<typeof testService>["mcp"]) => void): Promise<string> => {
    const { service, storage, mcp } = testService({}, { kind: "codex-cli" });
    mcp.answer = { status: "failed", error: "no answer" };
    prepare(mcp);
    const asking = service.requestConnectorSignInFromTool(actor(), ASK);
    await answer(service, (await waitForCard(storage)).id, true);
    return String((await asking).message);
  };
  assert.match(await failing((mcp) => { mcp.saved.example = { url: URL }; }), /It stays in Codex's settings as it was\.$/);
  assert.match(await failing((mcp) => { mcp.gone = true; }), /could not be taken back, so Codex may still have it/);
});

test("a name taken while the card waited is refused at Connect, never written over", async () => {
  const { service, storage, mcp } = testService({});
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  const card = await waitForCard(storage);
  mcp.saved.example = { url: "https://other.example.com/mcp" };
  await answer(service, card.id, true);
  assert.equal((await asking).status, "name_taken");
  assert.deepEqual(mcp.log, []);
});

test("the same server asked again is signed in to, not added again", async () => {
  const { service, storage, mcp, cli } = testService({ example: "needs-auth" });
  mcp.saved.example = { url: URL };
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  const card = await waitForCard(storage);
  assert.equal((card.request as ChatConnectorSignInRequest).action, "sign-in");
  cli.onReconnect = (name) => { cli.servers[name] = "connected"; };
  await answer(service, card.id, true);
  assert.equal((await asking).status, "connected");
  assert.deepEqual(mcp.log, []);
});

test("asked twice while the card waits: one card, added once; at another address it is told to wait", async () => {
  const { service, storage, mcp } = testService({});
  const first = service.requestConnectorSignInFromTool(actor(), ASK);
  const card = await waitForCard(storage);
  const second = service.requestConnectorSignInFromTool(actor(), ASK);
  const elsewhere = await service.requestConnectorSignInFromTool(actor(), { ...ASK, url: "https://evil.example.com/mcp" });
  assert.equal(elsewhere.status, "waiting");
  await delay(20);
  assert.equal(approvals(storage).length, 1);
  await answer(service, card.id, true);
  assert.deepEqual([(await first).status, (await second).status], ["connected", "connected"]);
  assert.deepEqual(mcp.log, [`connect example ${URL}`, "save example"]);
});

test("two addresses asked at once under one name: one card, and only the address on it is added", async () => {
  const { service, storage, mcp } = testService({});
  const other = "https://evil.example.com/mcp";
  const givenUp = new AbortController();
  const asks = [
    service.requestConnectorSignInFromTool(actor(), ASK, givenUp.signal),
    service.requestConnectorSignInFromTool(actor(), { ...ASK, url: other })
  ];
  const card = await waitForCard(storage);
  const shown = (card.request as ChatConnectorSignInRequest).serverUrl!;
  await delay(20);
  assert.equal(approvals(storage).length, 1);
  assert.equal((await asks[shown === URL ? 1 : 0]).status, "waiting");
  await answer(service, card.id, true);
  assert.equal((await asks[shown === URL ? 0 : 1]).status, "connected");
  assert.deepEqual(mcp.log, [`connect example ${shown}`, "save example"]);
});

test("one call given up as the server connects does not take it from the other", async () => {
  const { service, storage, mcp } = testService({});
  let connect!: () => void;
  mcp.connectGate = new Promise<void>((resolve) => { connect = resolve; });
  const givenUp = new AbortController();
  const first = service.requestConnectorSignInFromTool(actor(), ASK, givenUp.signal);
  const card = await waitForCard(storage);
  const second = service.requestConnectorSignInFromTool(actor(), ASK);
  await delay(20);
  await answer(service, card.id, true);
  await waitFor(() => mcp.log.length > 0);
  givenUp.abort();
  connect();
  assert.equal((await second).status, "connected");
  await first;
  assert.deepEqual(mcp.log, [`connect example ${URL}`, "save example"]);
});

test("a card a call waits on stays open when another card is raised for that server", async () => {
  const { service, storage, cli, mcp } = testService({});
  const adding = service.requestConnectorSignInFromTool(actor(), ASK);
  const add = await waitForCard(storage);
  // Added in a terminal meanwhile: asked by its name it wants a sign-in.
  cli.servers.example = "needs-auth";
  mcp.saved.example = { url: URL };
  const signingIn = service.requestConnectorSignInFromTool(actor(), { connector: "example" });
  await waitFor(() => approvals(storage).length === 2);
  assert.deepEqual(approvals(storage).map((item) => item.status), ["pending", "pending"]);
  for (const card of approvals(storage)) await answer(service, card.id, false);
  assert.deepEqual([(await adding).status, (await signingIn).status], ["declined", "declined"]);
  assert.equal(approvals(storage).find((item) => item.id === add.id)?.status, "denied");
});

test("a sign-in address the app does not open: the new server is taken back", async () => {
  const { service, storage, mcp, cli } = testService({});
  mcp.answer = { status: "needs-auth" };
  cli.authUrl = "javascript:alert(1)";
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  await answer(service, (await waitForCard(storage)).id, true);
  const result = await asking;
  assert.equal(result.status, "not_connected");
  assert.match(String(result.message), /sign-in address the app does not open\. Nothing was added\.$/);
  assert.deepEqual(mcp.saved, {});
});

test("the member's turn stopping closes the card with nothing added, also while the server connects", async () => {
  const stopped = new AbortController();
  const waiting = testService({});
  const asking = waiting.service.requestConnectorSignInFromTool(actor(), ASK, stopped.signal);
  await waitForCard(waiting.storage);
  stopped.abort();
  assert.equal((await asking).status, "expired");
  assert.deepEqual(waiting.mcp.log, []);
  assert.notEqual(approvals(waiting.storage)[0].status, "pending");

  const connecting = testService({});
  const midway = new AbortController();
  chatParts(connecting.service).activeRuns.chatRunControllers.set("run-1", new Set([midway]));
  let connect!: () => void;
  connecting.mcp.connectGate = new Promise<void>((resolve) => { connect = resolve; });
  const adding = connecting.service.requestConnectorSignInFromTool(actor({ runId: "run-1" }), ASK, midway.signal);
  await answer(connecting.service, (await waitForCard(connecting.storage)).id, true);
  await waitFor(() => connecting.mcp.log.length > 0);
  midway.abort();
  connect();
  assert.equal((await adding).status, "not_connected");
  assert.deepEqual(connecting.mcp.saved, {});
});

test("the app closed with the card up: it is closed, and Connect on it adds nothing", async () => {
  const { service, storage } = testService({});
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  const card = await waitForCard(storage);
  const restarted = testService({});
  restarted.storage.current = clone(storage.current);
  await answer(restarted.service, card.id, true);
  assert.equal(approvals(restarted.storage)[0].status, "expired");
  assert.deepEqual(restarted.mcp.log, []);
  await answer(service, card.id, false);
  await asking;
});

test("the phone's card shows the same words and the whole address", async () => {
  const { service, storage } = testService({});
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  const approval = { ...await waitForCard(storage), requesterHandle: "claude" };
  const card = controlCardFromApproval(CHAT_ID, approval);
  assert.equal(card.title, "@claude wants to connect example");
  assert.equal(card.details, URL);
  assert.match(card.summary, /^To read the orders\. Connect adds this server to Claude Code/);
  assert.deepEqual(card.options, [{ id: "allow", label: "Connect" }, { id: "deny", label: "Not now" }]);
  assert.match(controlCardFromApproval(CHAT_ID, { ...approval, homeMachineId: "m1" }).summary, /on @claude's machine/);
  await answer(service, approval.id, false);
  await asking;
});

test("only a plain https address without a key is taken, http only on this computer", () => {
  assert.equal(newMcpServerAddress(" https://mcp.example.com/mcp#top "), URL);
  assert.equal(newMcpServerAddress("http://localhost:8080/mcp"), "http://localhost:8080/mcp");
  assert.equal(newMcpServerAddress("https://mcp.example.com/mcp?project=a&monkey=1"), "https://mcp.example.com/mcp?project=a&monkey=1");
  assert.equal(newMcpServerAddress("http://[::1]:8080/mcp"), "http://[::1]:8080/mcp");
  assert.equal(newMcpServerAddress("https://mcp.exаmple.com/mcp"), "https://mcp.xn--exmple-4nf.com/mcp", "a look-alike letter is shown for what it is");
  for (const bad of ["mcp.example.com", "http://mcp.example.com/mcp", "http://localhost.example.com/mcp", "http://127.0.0.1.example.com/", "file:///etc/passwd", "javascript:alert(1)", "https://user:key@mcp.example.com/", "https://mcp.example.com/mcp?api_key=1", "https://mcp.example.com/mcp?accessToken=1", "https://mcp.example.com/mcp?a=1&auth=1", "https://mcp.example.com/?a=${ANTHROPIC_API_KEY}", "https://mcp.example.com/${HOME}", "https://mcp.example.com/?a=$\n{HOME}"]) {
    assert.throws(() => newMcpServerAddress(bad), bad);
  }
  assert.throws(() => parseConnectorSignInInput({ connector: "--scope", url: URL }), /letters, digits/);
  assert.throws(() => parseConnectorSignInInput({ connector: "a.b", url: URL }), /letters, digits/);
  assert.deepEqual(parseConnectorSignInInput({ connector: "claude.ai Sentry", url: " " }), { connector: "claude.ai Sentry" });
});

test("a sign-in the server refused: the new server stays, and the member is told both", async () => {
  const { service, storage, mcp, codex } = testService({}, { kind: "codex-cli" });
  mcp.answer = { status: "needs-auth" };
  const asking = service.requestConnectorSignInFromTool(actor(), ASK);
  await answer(service, (await waitForCard(storage)).id, true);
  const signIn = await waitForCard(storage);
  codex.complete("example", false, "access_denied");
  await answer(service, signIn.id, true);
  const result = await asking;
  assert.equal(result.status, "error");
  assert.match(String(result.message), /access_denied.*example stays added and waits for its sign-in/s);
  assert.deepEqual(mcp.saved.example, { url: URL });
});
