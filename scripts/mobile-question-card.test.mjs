/**
 * A member's CLI asking with its own question tool, on the phone, driven
 * through the real PWA in a browser against a real hub: the card the
 * member's device raises is the desktop's question card (every question,
 * its options, one answer or several, her own words, a note); Submit sends
 * her answers by question id, Cancel sends a Cancel; Activity opens the
 * card instead of answering in the row.
 *
 * A browser check, not the installed phone: it runs the files the phone runs,
 * under the same origin headers.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, sleep, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const SITE_PORT = 8403;
const CDP_PORT = 9553;
const CONVERSATION = "conv-question-card-qa";
const DREW = member("drew");

const QUESTIONS = {
  questions: [
    { id: "q1", header: "Color", question: "Which color do you prefer?", options: [{ label: "Blue", description: "Calm" }, { label: "Red" }], multiSelect: false, allowsOther: true },
    { id: "q2", header: "Fruits", question: "Which fruits do you like?", options: [{ label: "Apple" }, { label: "Banana" }], multiSelect: true, allowsOther: true }
  ]
};

function questionApproval(id, minute) {
  const at = new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
  return {
    id,
    conversationId: CONVERSATION,
    requesterParticipantId: DREW.id,
    requesterHandle: "drew",
    requesterRoleConfigId: DREW.roleConfigId,
    toolName: "app_tool_permission",
    capability: "permissions.request",
    status: "pending",
    summary: "Which color do you prefer? (+1 more)",
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: QUESTIONS },
    createdAt: at,
    updatedAt: at
  };
}

test("a CLI's own questions on the phone are one card, answered together or cancelled", { timeout: 180_000 }, async () => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: SITE_PORT, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-question-");
  const chrome = launchChrome({ port: CDP_PORT, profile, url: `${site.origin}/`, width: 430, height: 860 });
  let app;
  try {
    await hub.createChat(CONVERSATION, { title: "Question QA", participants: [DREW], messages: [] });
    await hub.raiseApproval(CONVERSATION, questionApproval("question-answer", 0), { participantId: DREW.id });
    await hub.raiseApproval(CONVERSATION, questionApproval("question-cancel", 1), { participantId: DREW.id });
    app = await attachApp({ port: CDP_PORT });
    await pairPage(app, { hub, siteOrigin: site.origin });
    await openChat(app, CONVERSATION);
    const evaluate = app.evaluate;
    const cardText = (id) => evaluate(`(() => { const card = document.querySelector('[data-card-id="${id}"]'); return card ? card.innerText : null; })()`);

    let text = null;
    for (let i = 0; i < 60 && !text; i += 1) {
      text = await cardText("question-answer");
      if (!text) await sleep(500);
    }
    assert.ok(text, "the question card never appeared on the phone");
    for (const words of ["Which color do you prefer?", "Calm", "Which fruits do you like?", "Apple", "Banana", "Write your own answer", "Cancel", "Submit"]) {
      assert.ok(text.includes(words), `the card says "${words}"`);
    }
    assert.doesNotMatch(text, /\bAllow\b|\bDeny\b/, "not a permission's Allow and Deny");
    const card = `[data-card-id="question-answer"]`;
    assert.equal(await evaluate(`document.querySelector('${card} .control-card-submit').disabled`), true, "nothing answered yet");

    // Blue with a note; Apple and her own fruit.
    await evaluate(`(() => {
      const section = (index) => document.querySelectorAll('${card} .control-card-question')[index];
      const row = (index, label) => Array.from(section(index).querySelectorAll('.control-card-choice')).find((node) => node.dataset.optionId === label);
      row(0, "Blue").click();
      return true;
    })()`);
    await evaluate(`(() => {
      const section = (index) => document.querySelectorAll('${card} .control-card-question')[index];
      const note = section(0).querySelectorAll('textarea')[1];
      note.value = "navy if possible";
      note.dispatchEvent(new Event("input", { bubbles: true }));
      Array.from(section(1).querySelectorAll('.control-card-choice')).find((node) => node.dataset.optionId === "Apple").click();
      Array.from(section(1).querySelectorAll('.control-card-choice')).find((node) => node.dataset.optionId === "__other__").click();
      const own = section(1).querySelectorAll('textarea')[0];
      own.value = "Mango";
      own.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    assert.equal(await evaluate(`document.querySelector('${card} [data-option-id="Apple"]').getAttribute("aria-checked")`), "true");
    assert.equal(await evaluate(`document.querySelector('${card} [data-option-id="Apple"]').getAttribute("role")`), "checkbox", "several fruits");
    assert.equal(await evaluate(`document.querySelector('${card} [data-option-id="Blue"]').getAttribute("role")`), "radio", "one color");
    await evaluate(`document.querySelector('${card} .control-card-submit').click()`);
    await app.waitFor(`AccordAgentsMobile.listOutboxEntries().then((rows) => rows.some((row) => row.kind === "card.answer" && row.payload.cardId === "question-answer" && row.status === "acked"))`,
      "the server took the answers", 20_000);
    await hub.settle();
    assert.deepEqual((await hub.card("question-answer")).answer, { approve: true, questionAnswers: {
      q1: { selected: ["Blue"], note: "navy if possible" },
      q2: { selected: ["Apple"], other: "Mango" }
    } });
    await app.waitFor(`/Answered: Color: Blue \\(note: navy if possible\\); Fruits: Apple, "Mango"\\. Waiting for it to be applied\\./.test(document.querySelector('[data-card-id="question-answer"]')?.innerText || "")`,
      "the card says what she answered", 20_000);

    // Cancel: the CLI's own Esc.
    await evaluate(`document.querySelector('[data-card-id="question-cancel"] .control-card-cancel').click()`);
    await app.waitFor(`AccordAgentsMobile.listOutboxEntries().then((rows) => rows.some((row) => row.kind === "card.answer" && row.payload.cardId === "question-cancel" && row.status === "acked"))`,
      "the server took the Cancel", 20_000);
    await hub.settle();
    assert.deepEqual((await hub.card("question-cancel")).answer, { approve: false });

    // Activity: the row opens the card, answered in full there.
    await hub.raiseApproval(CONVERSATION, questionApproval("question-activity", 2), { participantId: DREW.id });
    await evaluate(`document.getElementById("back-to-chats").click()`);
    await app.waitFor(`Boolean(document.querySelector('[data-home-tab="activity"]'))`, "the Activity tab", 20_000);
    await evaluate(`document.querySelector('[data-home-tab="activity"]').click()`);
    await app.waitFor(`Boolean(document.querySelector('[data-activity-tab="pending"]'))`, "the Pending tab", 20_000);
    await evaluate(`document.querySelector('[data-activity-tab="pending"]').click()`);
    await app.waitFor(`Boolean(document.querySelector('.act-row[data-card-id="question-activity"]'))`, "the question's Activity row", 20_000);
    assert.equal(await evaluate(`document.querySelectorAll('.act-row[data-card-id="question-activity"] .act-pill').length`), 0, "no answer pills in the row");
    await evaluate(`document.querySelector('.act-row[data-card-id="question-activity"]').click()`);
    await app.waitFor(`/Which fruits do you like\\?/.test(document.querySelector('[data-card-id="question-activity"].control-card')?.innerText || "")`,
      "the row opens the whole card", 20_000);
  } finally {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
