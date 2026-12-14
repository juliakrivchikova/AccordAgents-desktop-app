/**
 * The phone answering a card, driven through the real PWA in a browser.
 *
 * A permission a member is waiting on is raised exactly the way the member's
 * device raises it — a card on the User's own server, a real hub here — the
 * card is tapped in the page, and what the phone then holds and sends is
 * checked: the answer and its queue entry, the request it approves carried
 * back, the answer taken by the server as the card's one answer, the card
 * then waiting for the member's device, and all of it surviving a reload.
 *
 * This is a browser check, not the installed phone: it runs the same files the
 * phone runs, under the same origin headers, but a physically installed PWA is
 * not claimed by it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, sleep, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const require = createRequire(import.meta.url);
const SITE_PORT = 8165;
const CDP_PORT = 9355;
const CONVERSATION = "conv-cards-qa";
const DREW = member("drew");

// The approval the desktop holds for its member, as it publishes it.
const approval = {
  id: "card-qa-1",
  conversationId: CONVERSATION,
  requesterParticipantId: DREW.id,
  requesterHandle: "drew",
  requesterRoleConfigId: DREW.roleConfigId,
  toolName: "app_artifact_read",
  capability: "artifacts.read",
  status: "pending",
  request: { capability: "read", path: "src/index.ts" },
  summary: "@drew wants to read a file: Read src/index.ts from the project.",
  machineName: "cloud-box",
  createdAt: new Date(Date.UTC(2026, 8, 7, 9, 0)).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 8, 7, 9, 0)).toISOString()
};

// A member's message exactly as it arrives when it asks the User to choose:
// the prose, then the `User choice:` block the desktop turns into the card
// below it. The desktop hides that block from the bubble
// (src/renderer/components/chat/chat-display-content.ts); the phone shows the
// same message and must hide it too, or the User reads the question twice —
// once as protocol text, once as the card.
const message = {
  id: "m1", role: "participant", participantId: DREW.id, participantLabel: "@drew",
  content: [
    "Working on it.",
    "",
    "User choice:",
    "T: Where to fix",
    "Q: Which fix should I build?",
    "O1: In the relay | needs a deploy",
    "O2: On the phone | no deploy",
    "R: O1",
    "",
    // Prose after the block: a rule that simply cuts everything from the block
    // to the end of the message would eat this, and the User would never know
    // what the member wrote.
    "I will start as soon as you pick.",
    "",
    "```",
    "User choice:",
    "Q: this one is inside a fence and is not a control block",
    "```",
    "",
    "User choice:",
    "T: Second block",
    "Q: And this one is real too?",
    "O1: Yes",
    "O2: No"
  ].join("\n"),
  status: "done", createdAt: new Date(Date.UTC(2026, 8, 7, 8, 59)).toISOString()
};

test("a card published by the desktop is answered on the phone and survives a reload", { timeout: 180_000 }, async (t) => {
  const { createDeviceIdentity } = require("../dist/main/main/services/deviceIdentity.js");
  const machine = createDeviceIdentity(new Date().toISOString());
  // A cloud machine the server can start: its Wake belongs in Settings.
  const hub = await startMobileHub({ rosterDevices: [
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "cloud-box", machineId: "m1" }
  ] });
  await hub.call("PUT", "/v1/machine-wake", { machines: [{
    machineId: "m1", instanceId: "i-0abcdef1234567890", region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLEWAKEKEY001", secretAccessKey: "syntheticSecretKeyForQaOnly00000", region: "us-east-1" }
  }] });
  const site = await serveMobileShell({ port: SITE_PORT, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-cards-");
  const chrome = launchChrome({ port: CDP_PORT, profile, url: `${site.origin}/`, width: 430, height: 860 });
  let app;
  try {
    await hub.createChat(CONVERSATION, { title: "Cards QA", participants: [DREW], messages: [message] });
    await hub.raiseApproval(CONVERSATION, approval, { participantId: DREW.id });
    app = await attachApp({ port: CDP_PORT });
    await pairPage(app, { hub, siteOrigin: site.origin });
    await openChat(app, CONVERSATION);
    const evaluate = app.evaluate;

    const cardText = async () => evaluate(`(() => {
      const card = document.querySelector('[data-card-id="card-qa-1"]');
      return card ? card.innerText : null;
    })()`);
    let text = null;
    for (let i = 0; i < 60 && !text; i += 1) {
      text = await cardText();
      if (!text) await sleep(500);
    }
    assert.ok(text, "the card never appeared on the phone");
    assert.match(text, /wants to read a file/);
    assert.match(text, /Read src\/index\.ts/);
    assert.match(text, /cloud-box/);
    t.diagnostic(`card rendered: ${text.replace(/\n/g, " | ")}`);

    // The question is asked once: the card. The protocol block that produced
    // it is not chat text and never reaches the bubble.
    await app.waitFor(`Boolean(document.querySelector("#message-list .message-content"))`, "the member's message reached the phone");
    const bubble = await evaluate(`(() => {
      const node = document.querySelector("#message-list .message-content");
      return node ? node.innerText : null;
    })()`);
    assert.ok(bubble, "the member's message is on the phone's timeline");
    assert.match(bubble, /Working on it\./, "what the member wrote is still shown");
    assert.match(bubble, /I will start as soon as you pick\./, "prose after the block survives");
    assert.match(bubble, /inside a fence/, "a block inside a code fence is quoted text, not protocol");
    assert.doesNotMatch(bubble, /^\s*T: Where to fix/m, "the first raw choice block is gone");
    assert.doesNotMatch(bubble, /^\s*T: Second block/m, "the second one is gone too");
    assert.doesNotMatch(bubble, /^\s*O1: In the relay/m, "no protocol option lines in the bubble");
    assert.doesNotMatch(bubble, /^\s*Q: Which fix should I build\?/m, "no protocol question line in the bubble");

    // The User's own words are never control text, whatever they start with.
    await hub.addMessages(CONVERSATION, [{
      id: "m2", role: "user",
      content: "User choice: I would rather do it the other way.",
      status: "done", createdAt: new Date(Date.UTC(2026, 8, 7, 9, 5)).toISOString()
    }]);
    const ownWords = await (async () => {
      for (let i = 0; i < 40; i += 1) {
        const text = await evaluate(`(() => {
          const rows = [...document.querySelectorAll('#message-list .message-row')];
          const mine = rows.filter((row) => row.dataset.author !== "agent").map((row) => row.innerText).join(String.fromCharCode(10));
          return mine.trim() ? mine : null;
        })()`);
        if (text && /other way/.test(text)) return text;
        await sleep(500);
      }
      return null;
    })();
    assert.ok(ownWords, "the User's own message is shown as she wrote it");
    assert.match(ownWords, /User choice: I would rather do it the other way\./,
      "her words are not treated as a protocol block");

    // The question the User answered keeps its place under the message, the
    // way the desktop keeps it: the record of what was asked and chosen.
    await hub.updateMessages(CONVERSATION, [{ ...message, metadata: { pendingChoice: {
      id: "choice-answered", title: "Where to fix", question: "Which fix should I build?",
      options: [{ id: "relay", label: "In the relay" }, { id: "phone", label: "On the phone" }],
      status: "selected", selectedOptionId: "relay", selectedAt: new Date(Date.UTC(2026, 8, 7, 9, 1)).toISOString()
    } } }]);
    const answered = await (async () => {
      for (let i = 0; i < 40; i += 1) {
        const text = await evaluate(`(() => {
          const node = document.querySelector("#message-list .control-card-answered");
          return node ? node.innerText : null;
        })()`);
        if (text) return text;
        await sleep(500);
      }
      return null;
    })();
    assert.ok(answered, "the answered question is kept under its message");
    // One line, like a folded urgent alert (the User, 2026-11-16): what was
    // asked, then who asked, what was chosen and when.
    assert.match(answered, /Where to fix/, "what was asked");
    assert.match(answered, /In the relay \d{1,2}:\d{2}/, "what was chosen is shown, and when");
    assert.doesNotMatch(answered, /Which fix should I build\?/, "the question itself is not repeated");
    assert.equal(await evaluate(`document.querySelectorAll("#message-list .control-card-answered .card-row").length`), 1, "a single line");
    // A tap opens it (the User, 2026-12-13): the card as it asked, read-only,
    // the option picked marked; a second tap folds it.
    const opened = await evaluate(`(() => {
      const row = document.querySelector("#message-list .control-card-answered button.card-row");
      if (!row || row.getAttribute("aria-expanded") !== "false") return null;
      row.click();
      const body = document.querySelector("#message-list .control-card-answered .used-card-body");
      return body ? {
        expanded: row.getAttribute("aria-expanded"),
        text: body.innerText,
        picked: [...body.querySelectorAll(".used-card-options li.is-picked strong")].map((node) => node.textContent),
        controls: body.querySelectorAll("input, textarea, button").length,
        focused: document.activeElement && document.activeElement.tagName
      } : null;
    })()`);
    assert.ok(opened, "the line opens");
    assert.equal(opened.expanded, "true");
    assert.match(opened.text, /Which fix should I build\?/, "the question as it was asked");
    assert.match(opened.text, /On the phone/, "every option it offered");
    assert.deepEqual(opened.picked, ["In the relay"], "the one picked, marked");
    assert.match(opened.text, /Answered by you/, "who answered");
    assert.equal(opened.controls, 0, "read-only");
    assert.notEqual(opened.focused, "TEXTAREA", "nothing focused from script");
    assert.equal(await evaluate(`(() => {
      document.querySelector("#message-list .control-card-answered button.card-row").click();
      return document.querySelectorAll("#message-list .control-card-answered .used-card-body").length;
    })()`), 0, "a second tap folds it");
    assert.equal(await evaluate(`document.querySelectorAll('#message-list .control-card:not(.control-card-answered)[data-card-id="choice-answered"]').length`), 0,
      "an answered question is not offered for answering again");

    // Waking the machine lives in Settings, never over a chat (the User,
    // 2026-10-20: "это вообще не место для плашки").
    assert.equal(await evaluate(`(() => {
      const screen = document.getElementById("timeline-screen");
      return /Wake machine|Machine asleep|Asleep\\?/.test(screen.innerText) ||
        [...screen.querySelectorAll("button")].some((button) => /wake/i.test(button.innerText));
    })()`), false, "a chat must not carry the wake control");

    // Tap Allow, in the page.
    await evaluate(`(() => {
      document.querySelector('[data-card-id="card-qa-1"] [data-option-id="allow"]').click();
      return true;
    })()`);
    // At once the card folds to her answer: nothing to tap again.
    const folded = await evaluate(`(() => {
      const card = document.querySelector('[data-card-id="card-qa-1"]');
      const allow = card && card.querySelector('[data-option-id="allow"]');
      return { text: card ? card.innerText : "", allowOffered: Boolean(allow && !allow.disabled) };
    })()`);
    assert.equal(folded.allowOffered, false, "an answered card does not offer the action again");
    await app.waitFor(`AccordAgentsMobile.listOutboxEntries().then((rows) => rows.some((row) => row.kind === "card.answer" && row.status === "acked"))`,
      "the server took the answer", 20_000);

    const stored = await evaluate(`(async () => {
      const outbox = await AccordAgentsMobile.listOutboxEntries();
      return outbox.find((entry) => entry.kind === "card.answer") || null;
    })()`);
    assert.ok(stored, "the answer was not written to the phone's queue");
    assert.equal(stored.payload.cardId, "card-qa-1");
    assert.equal(stored.payload.answer.approve, true);
    assert.deepEqual(stored.payload.answer.draftOverride, { capability: "read", path: "src/index.ts" });

    // The server took it as the card's one answer, under the queue entry's
    // id, for the device the member runs on to apply.
    await hub.settle();
    const placed = await hub.phoneOps("card.answer");
    assert.equal(placed.length, 1, "the answer reached the server once");
    assert.equal(placed[0].opId, stored.eventId, "the operation is the queue entry");
    assert.equal(placed[0].effect.card.cardId, "card-qa-1");
    assert.equal(placed[0].effect.card.state, "answered");
    assert.equal((await hub.card("card-qa-1")).state, "answered");
    // The phone then shows it answered, waiting for the member's device.
    await app.waitFor(`/Allowed\. Waiting for it to be applied\./.test(document.querySelector('[data-card-id="card-qa-1"]')?.innerText || "")`,
      "the card says it was allowed and waits to be applied", 20_000);
    t.diagnostic(`folded: ${folded.text.replace(/\n/g, " | ")}`);

    // A reload must not lose it. A fresh start opens on New chat (the User,
    // 2026-11-01): the chat is opened again from the list, as she would.
    await app.send("Page.reload", {});
    await app.waitFor(`(() => { const screen = document.getElementById("new-chat-screen"); return Boolean(screen && !screen.hidden); })()`, "New chat after the reload", 20_000);
    await app.evaluate(`document.getElementById("new-chat-close").click()`);
    await openChat(app, CONVERSATION);
    let reloaded = null;
    for (let i = 0; i < 40 && !reloaded; i += 1) {
      reloaded = await cardText().catch(() => null);
      if (!reloaded) await sleep(500);
    }
    assert.ok(reloaded, "the waiting card did not survive a reload");
    assert.match(reloaded, /Waiting for it to be applied/);

    // Once the member's device applied it (settled on the server), it leaves.
    await hub.settleCard(CONVERSATION, "card-qa-1", { applied: true });
    let gone = false;
    for (let i = 0; i < 60 && !gone; i += 1) {
      gone = await evaluate(`document.querySelector('[data-card-id="card-qa-1"]') === null`) === true;
      if (!gone) await sleep(500);
    }
    assert.equal(gone, true, "an answered card must stop offering an action");

    // And the machine's Wake is where it belongs: in Settings.
    await evaluate(`document.getElementById("back-to-chats").click()`);
    await evaluate(`document.querySelector('[data-home-tab="settings"]').click()`);
    await app.waitFor(`/cloud-box/.test(document.getElementById("settings-list").innerText) && [...document.querySelectorAll("#settings-list button")].some((button) => /Wake/.test(button.innerText))`,
      "Settings offers to wake the machine");
  } finally {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    // Chrome is still letting go of its profile for a moment after the kill.
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("in a sessions-view chat a card names the main session by nothing and a member by its task, cut with an ellipsis, never off the screen", { timeout: 180_000 }, async (t) => {
  const chatChanges = require("../dist/main/main/services/chatChanges.js");
  for (const key of ["mainSessionParticipantId", "chatView"]) {
    if (!chatChanges.SHARED_CONVERSATION_METADATA_KEYS.includes(key)) chatChanges.SHARED_CONVERSATION_METADATA_KEYS.push(key);
  }
  const main = member("main", { id: "p-main", roleConfigId: "main-session" });
  const sessionsChat = "conv-cards-sessions";
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8166, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-cards-sessions-");
  // A narrow phone: the label must still fit.
  const chrome = launchChrome({ port: 9356, profile, url: `${site.origin}/`, width: 360, height: 800 });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const longTitle = "Check that the login page keeps the session after a reload on every browser";
  const now = Date.now();
  await hub.createChat(sessionsChat, { title: "Sessions cards", participants: [main, DREW], metadata: { mainSessionParticipantId: main.id, chatView: "sessions" },
    messages: [
      { id: "u1", role: "user", content: "Run the tests", status: "done", createdAt: new Date(now - 60_000).toISOString(), metadata: { deliveryTargets: [main.id] } },
      { id: "req", role: "participant", participantId: main.id, participantLabel: "@main", content: "@drew check it", status: "done", createdAt: new Date(now - 50_000).toISOString(),
        metadata: { sourceMessageId: "u1", participantRequest: { id: "b", requesterParticipantId: main.id, requesterHandle: "main", source: "mcp", resumeRequester: true,
          status: "running", depth: 1, createdAt: new Date(now - 50_000).toISOString(), updatedAt: new Date(now - 50_000).toISOString(),
          items: [{ targetParticipantId: DREW.id, targetHandle: "drew", prompt: "Check it", title: longTitle, status: "running", createdAt: new Date(now - 50_000).toISOString() }] } } }
    ] });
  const bash = {
    ...approval, conversationId: sessionsChat, toolName: "app_tool_permission", capability: "permissions.request", machineName: undefined,
    request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: "npm test -- --grep 'the login page keeps the session after a reload'" } },
    summary: "Use Bash: npm test -- --grep 'the login page keeps the session after a reload'"
  };
  await hub.raiseApproval(sessionsChat, { ...bash, id: "card-sessions-1", requesterParticipantId: main.id, requesterHandle: "main", requesterRoleConfigId: "main-session" },
    { participantId: main.id });
  await hub.raiseApproval(sessionsChat, { ...bash, id: "card-sessions-2", requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId },
    { participantId: DREW.id });
  app = await attachApp({ port: 9356 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, sessionsChat);
  await app.waitFor(`Boolean(document.querySelector('[data-card-id="card-sessions-1"]')) && Boolean(document.querySelector('[data-card-id="card-sessions-2"] .control-card-who'))`,
    "both cards, the member's with who raised it");
  // Its task is known once the chat's messages are read.
  await app.waitFor(`document.querySelector('[data-card-id="card-sessions-2"] .control-card-who')?.textContent === ${JSON.stringify(longTitle)}`, "the member named by its task");
  // The main session is named by nothing: no who line, no handle, no label.
  const mainCard = await app.evaluate(`(() => { const card = document.querySelector('[data-card-id="card-sessions-1"]');
    return { who: card.querySelectorAll(".control-card-who").length, head: card.querySelector(".control-card-head").textContent }; })()`);
  assert.equal(mainCard.who, 0, "no who for the main session");
  assert.doesNotMatch(mainCard.head, /@main|Main session/);
  const who = await app.evaluate(`(() => {
    const node = document.querySelector('[data-card-id="card-sessions-2"] .control-card-who');
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    return { text: node.textContent, overflow: style.textOverflow, wrap: style.whiteSpace, hidden: style.overflow,
      inside: box.right <= document.documentElement.clientWidth + 0.5 && box.left >= 0,
      cardInside: node.closest(".control-card").getBoundingClientRect().right <= document.documentElement.clientWidth + 0.5 };
  })()`);
  assert.deepEqual(who, { text: longTitle, overflow: "ellipsis", wrap: "nowrap", hidden: "hidden", inside: true, cardInside: true },
    "a member by its task, no handle; cut with an ellipsis rather than pushed off the screen");
  assert.doesNotMatch(await app.evaluate(`document.querySelector('[data-card-id="card-sessions-2"] .control-card-head').textContent`), /@drew/);
});
