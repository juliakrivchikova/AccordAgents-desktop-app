/**
 * A document opens on the phone (the User, 2026-12-19: «с мобилки сейчас не
 * открываются артефакты вообще»): its link in a message and its note card
 * show its current version from the User's server, under its subject and
 * who signs it, and apart from it its unsigned rationale.
 * Driven through the real PWA in a browser against a real hub.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

test("a document opens from its link and its card, at its current version", { timeout: 120_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8441, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-artifact-view-");
  const chrome = launchChrome({ port: 9601, profile, url: `${site.origin}/`, width: 430, height: 860 });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const taylor = member("taylor");
  await hub.createChat("conv-doc", { title: "Docs", participants: [taylor] });
  const act = async (kind, actor, request) => {
    const answer = await hub.ops([{ opId: hub.nextOpId(), kind, conversationId: "conv-doc", actor, request: { conversationId: "conv-doc", ...request } }]);
    return answer.results[0].artifact.result.value;
  };
  const created = await act("artifact.create", "user", { name: "Plan", content: "# Plan v1", requiredSigners: ["taylor"], subject: "Review PR #41\n\nat abc123" });
  const artifactId = created.summary.id;
  await act("artifact.sign", "taylor", { artifactId, versionEventId: created.version.versionEventId, contentHash: created.version.contentHash });
  await act("artifact.revise", "user", { artifactId, baseVersion: 1, content: "# Plan v2\n\nStep **one**" });
  await act("artifact.rationale", "user", { artifactId, rationale: "Because of the **logs**." });
  const plain = (await act("artifact.create", "user", { name: "Notes", content: "Notes", subject: " notes " })).summary.id;
  await act("artifact.rationale", "user", { artifactId: plain, rationale: "From the call." });
  await hub.addMessages("conv-doc", [
    { id: "m-link", role: "participant", participantId: taylor.id, participantLabel: "@taylor", status: "done", createdAt: new Date().toISOString(),
      content: `See [the plan](#artifact:${artifactId}) and #artifact:gone-doc.` },
    { id: "m-note", role: "system", status: "done", createdAt: new Date().toISOString(), content: `User revised [Plan](#artifact:${artifactId}) · v2`,
      metadata: { appMessageSource: "app_artifact_note", artifactEventId: "event-note" } },
    { id: "m-plain", role: "participant", participantId: taylor.id, participantLabel: "@taylor", status: "done", createdAt: new Date().toISOString(), content: `[Notes](#artifact:${plain})` }
  ]);
  app = await attachApp({ port: 9601 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-doc");
  await app.waitFor(`document.querySelectorAll("#message-list .artifact-link").length === 3`, "the references are links");
  const opened = () => app.evaluate(`(() => ({
    shown: !document.getElementById("artifact-view").hidden,
    title: document.getElementById("artifact-title").textContent,
    state: document.getElementById("artifact-state").textContent,
    subject: document.getElementById("artifact-subject").hidden ? null : {
      text: document.getElementById("artifact-subject-text").hidden ? null : document.getElementById("artifact-subject-text").textContent,
      pill: document.getElementById("artifact-subject-pill").hidden ? null : document.getElementById("artifact-subject-pill").textContent,
      signers: [...document.querySelectorAll("#artifact-subject-signers .member-chip")].map((chip) => [chip.querySelector(".member-name-handle").textContent, chip.classList.contains("is-given")]),
      complete: document.getElementById("artifact-subject").classList.contains("is-complete")
    },
    heading: document.querySelector("#artifact-body .markdown-heading")?.textContent ?? null,
    text: document.getElementById("artifact-body").textContent,
    rationale: document.getElementById("artifact-rationale").hidden ? null : document.getElementById("artifact-rationale-body").textContent,
    unsigned: !document.getElementById("artifact-rationale-unsigned").hidden
  }))()`);
  const current = { shown: true, title: "Plan", state: "v2 by User · 0/1 signed", heading: "Plan v2", text: "Plan v2Step one",
    subject: { text: "Review PR #41\nat abc123", pill: "Signed 0/1", signers: [["@taylor", false]], complete: false }, rationale: "Because of the logs.", unsigned: true };

  assert.equal(await app.evaluate(`document.querySelector("#message-list .artifact-link").textContent`), "the plan");
  await app.evaluate(`document.querySelector("#message-list .artifact-link").click()`);
  await app.waitFor(`document.getElementById("artifact-state").textContent.startsWith("v2")`, "the link opens the document");
  assert.deepEqual(await opened(), current, "the current version, not the signed one before it");
  assert.equal(await app.evaluate(`document.getElementById("message-list").dataset.conversationId`), "conv-doc", "the chat stays open behind it");

  await app.evaluate(`document.getElementById("artifact-close").click()`);
  assert.equal((await opened()).shown, false, "Back closes it");
  await app.waitFor(`document.querySelectorAll('#message-list .artifact-note-card[data-open-artifact]').length === 1`, "the note is a card that opens");
  await app.evaluate(`document.querySelector("#message-list .artifact-note-card").click()`);
  await app.waitFor(`document.getElementById("artifact-state").textContent.startsWith("v2")`, "the card opens the document");
  assert.deepEqual(await opened(), current);
  // Signed while it is open: the note about it reads it again, in place.
  const v2 = (await hub.call("GET", `/v3/artifact?artifactId=${artifactId}`)).artifact.revisions[1];
  await act("artifact.sign", "taylor", { artifactId, versionEventId: v2.versionEventId, contentHash: v2.contentHash });
  await hub.addMessages("conv-doc", [{ id: "m-signed", role: "system", status: "done", createdAt: new Date().toISOString(),
    content: `@taylor signed [Plan](#artifact:${artifactId}) v2 (fully approved)`, metadata: { appMessageSource: "app_artifact_note", artifactEventId: "event-signed" } }]);
  await app.waitFor(`document.getElementById("artifact-state").textContent === "v2 by User · fully approved"`, "the open document follows its signature");
  const signedSubject = { text: "Review PR #41\nat abc123", pill: "Signed 1/1", signers: [["@taylor", true]], complete: true };
  assert.deepEqual((await opened()).subject, signedSubject, "its signers' band turns green");
  // A new rationale posts no note: the open document still follows it.
  await act("artifact.rationale", "user", { artifactId, rationale: "Checked again." });
  await app.waitFor(`document.getElementById("artifact-rationale-body").textContent === "Checked again."`, "the open document follows its rationale");
  assert.deepEqual((await opened()).subject, signedSubject, "signatures kept");

  await app.evaluate(`document.getElementById("artifact-close").click()`);
  await app.evaluate(`document.querySelectorAll("#message-list .artifact-link")[1].click()`);
  await app.waitFor(`document.getElementById("artifact-body").textContent === "This document is no longer on your server."`, "a document the server lacks says so");
  assert.equal((await opened()).rationale, null, "and shows no rationale");
  await app.evaluate(`document.getElementById("artifact-close").click(); document.querySelectorAll("#message-list .artifact-link")[2].click()`);
  await app.waitFor(`document.getElementById("artifact-rationale-body").textContent === "From the call."`, "a document nobody signs");
  assert.equal((await opened()).unsigned, false, "does not mark its rationale as not signed");
  assert.equal((await opened()).subject, null, "and with no signers and a subject that only repeats the name, has no subject band");

  // A subject that points to another document shows that document's link,
  // never its markup, and the link opens it.
  const pointing = (await act("artifact.create", "user", { name: "Second round", content: "# The plan, whole",
    subject: `The plan\nContext: version 2 of [the plan](#artifact:${artifactId})` })).summary.id;
  await hub.addMessages("conv-doc", [{ id: "m-pointing", role: "participant", participantId: taylor.id, participantLabel: "@taylor", status: "done",
    createdAt: new Date().toISOString(), content: `[Second round](#artifact:${pointing})` }]);
  await app.evaluate(`document.getElementById("artifact-close").click()`);
  await app.waitFor(`document.querySelectorAll("#message-list .artifact-link").length === 4`, "the new reference is a link");
  await app.evaluate(`document.querySelectorAll("#message-list .artifact-link")[3].click()`);
  await app.waitFor(`document.getElementById("artifact-title").textContent === "Second round" && !document.getElementById("artifact-subject").hidden`, "the pointing document opens");
  assert.equal((await opened()).subject.text, "The plan\nContext: version 2 of the plan");
  assert.equal(await app.evaluate(`document.querySelectorAll("#artifact-subject-text .artifact-link").length`), 1, "the reference is a link");
  await app.evaluate(`document.querySelector("#artifact-subject-text .artifact-link").click()`);
  await app.waitFor(`document.getElementById("artifact-title").textContent === "Plan" && document.getElementById("artifact-state").textContent.startsWith("v2")`, "the link in the subject opens the document it names");

  await app.evaluate(`document.getElementById("back-to-chats").click()`);
  await app.waitFor(`document.getElementById("artifact-view").hidden`, "leaving the chat closes it");
});
