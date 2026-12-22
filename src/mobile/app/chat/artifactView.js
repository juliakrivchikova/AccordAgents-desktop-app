import { selectedConversationId } from "../chats/openChat.js";
import { mobileSharedRules } from "../members/avatars.js";
import { memberChipElement } from "../members/memberChips.js";
import { sessionsStateState } from "../sessions/sessionsState.js";
import { hubPhoneGet } from "../sync/serverReads.js";
import { renderMessageContent } from "../text/messageText.js";
import { artifactNoteCardForEntry } from "./artifactNotes.js";

// A document (artifact) opened from its link, its card or the Accord's Open:
// its current version, read from the User's server, as a screen of the chat
// (as the live reply is). Reading only: it is edited and signed elsewhere.
let opened = 0;
// The chat's notes about the open document when it was last read.
let notesRead = "";
// The body of the version last read (a version never changes).
let bodyRead = { id: "", content: "" };

/** `again`: read once more in place (a note arrived), without Loading or moving the reader. */
export function openArtifactView(artifactId, label, again) {
  const view = document.getElementById("artifact-view");
  if (!view || !artifactId) return;
  const request = ++opened;
  view.hidden = false;
  view.dataset.artifactId = artifactId;
  if (!again) {
    notesRead = "";
    show(label || "Document", "Loading…", {});
  }
  void readArtifact(artifactId).then(function (shown) {
    if (request === opened) show(shown.name || label || document.getElementById("artifact-title").textContent, shown.status, shown, again);
  }, function (error) {
    const reason = String(error && error.message ? error.message : "try again").replace(/[.!]$/, "");
    if (request === opened && !again) show(label || "Document", "", { empty: "Could not open it: " + reason + "." });
  });
}

export function closeArtifactView() {
  const view = document.getElementById("artifact-view");
  opened += 1;
  if (!view) return;
  view.hidden = true;
  delete view.dataset.artifactId;
}

/** Every redraw of the chat: a new note about the open document (a version,
 *  a signature) reads it again. */
export function refreshArtifactView(rows) {
  const view = document.getElementById("artifact-view");
  const artifactId = view && !view.hidden ? view.dataset.artifactId : undefined;
  if (!artifactId) return;
  const notes = rows.filter(function (row) {
    const card = artifactNoteCardForEntry(row);
    return Boolean(card && card.artifactId === artifactId);
  }).map(function (row) { return row.rowKey || row.id; }).join("\n");
  if (notes === notesRead) return;
  notesRead = notes;
  openArtifactView(artifactId, undefined, true);
}

async function readArtifact(artifactId) {
  const shared = mobileSharedRules();
  if (!shared || typeof shared.artifactReading !== "function") throw new Error("this app is still loading");
  const answer = await hubPhoneGet(shared.HUB_ARTIFACT_PATH, { artifactId: artifactId });
  if (!answer || !answer.artifact) return { name: "", status: "", empty: "This document is no longer on your server." };
  const reading = shared.artifactReading(answer.artifact);
  if (!reading.head && answer.artifact.record.lifecycle === "collecting_drafts") {
    return { ...reading, empty: "Drafts are being collected. The document appears once it is published." };
  }
  if (!reading.head) throw new Error("your server does not have its current version yet");
  if (bodyRead.id !== reading.head.versionEventId) {
    const body = await hubPhoneGet(shared.HUB_ARTIFACT_PATH, { artifactId: artifactId, revision: reading.head.versionEventId });
    if (!body || !body.revision) throw new Error("your server does not have this version");
    bodyRead = { id: reading.head.versionEventId, content: body.revision.content };
  }
  return { ...reading, content: bodyRead.content };
}

/** The open chat changed on the server: read the open document again (a rationale posts no note). */
export function rereadOpenArtifact() {
  const view = document.getElementById("artifact-view");
  if (view && !view.hidden && view.dataset.artifactId) openArtifactView(view.dataset.artifactId, undefined, true);
}

/** `shown`: the text (`content`, its unsigned `rationale`) or what stands
 *  instead (`empty`), its `subject` and `signers`. */
function show(name, status, shown, again) {
  const body = document.getElementById("artifact-body");
  const rationale = document.getElementById("artifact-rationale");
  document.getElementById("artifact-title").textContent = name;
  document.getElementById("artifact-state").textContent = status;
  showSubject(name, shown.subject, shown.signers || []);
  // The document's text as written: no member chips of the sessions view.
  const mentions = sessionsStateState.sessionsMentionScope;
  sessionsStateState.sessionsMentionScope = undefined;
  try {
    if (typeof shown.content === "string") renderMessageContent(body, shown.content);
    else body.textContent = shown.empty || "";
    rationale.hidden = typeof shown.content !== "string" || !shown.rationale;
    document.getElementById("artifact-rationale-unsigned").hidden = !shown.asksSignatures;
    if (!rationale.hidden) renderMessageContent(document.getElementById("artifact-rationale-body"), shown.rationale);
  } finally {
    sessionsStateState.sessionsMentionScope = mentions;
  }
  if (!again) body.parentElement.scrollTop = 0;
}

/** Under the head: the subject, unless it only repeats the name, then who
 *  signs the current version, with how many have (green once all have). */
function showSubject(name, subjectText, signers) {
  const words = function (text) { return String(text).trim().replace(/\s+/g, " ").toLowerCase(); };
  const subject = subjectText && words(subjectText) !== words(name) ? subjectText.replace(/\n\s*\n+/g, "\n") : "";
  const signed = signers.filter(function (signer) { return signer.signed; }).length;
  const box = document.getElementById("artifact-subject");
  const text = document.getElementById("artifact-subject-text");
  const pill = document.getElementById("artifact-subject-pill");
  const more = document.getElementById("artifact-subject-more");
  box.hidden = !subject && !signers.length;
  box.classList.toggle("is-only-signers", !subject);
  box.classList.toggle("is-complete", signers.length > 0 && signed === signers.length);
  box.querySelector(".note-band-head").hidden = text.hidden = !subject;
  text.replaceChildren(...artifactLinkedText(subject));
  text.classList.remove("is-expanded");
  pill.hidden = !signers.length;
  pill.textContent = "Signed " + signed + "/" + signers.length;
  pill.classList.toggle("is-complete", signers.length > 0 && signed === signers.length);
  const entry = { conversationId: selectedConversationId(), ...(sessionsStateState.sessionsMentionScope ? { presentation: "sessions" } : {}) };
  document.getElementById("artifact-subject-signers").replaceChildren(...signers.map(function (signer) {
    const chip = memberChipElement(entry, signer.handle, signer.signed, !signer.signed);
    if (signer.handle === "user") chip.querySelector(".member-name-handle").textContent = "User";
    return chip;
  }));
  more.hidden = true;
  more.textContent = "Show all";
  requestAnimationFrame(function () { more.hidden = !subject || text.scrollHeight <= text.clientHeight + 1; });
}

/** Plain text (a subject) as written, but for its document references,
 *  which show as their links (shared artifactTextPieces). */
export function artifactLinkedText(text) {
  const shared = mobileSharedRules();
  const pieces = shared && typeof shared.artifactTextPieces === "function" ? shared.artifactTextPieces(String(text || "")) : [{ text: String(text || "") }];
  return pieces.map(function (piece) {
    return piece.artifactId ? artifactLinkElement(piece.artifactId, piece.label) : document.createTextNode(piece.text);
  });
}

/** A reference to a document in a message, `[label](#artifact:<id>)` or a
 *  bare `#artifact:<id>`, as the desktop's link: it opens the document. */
export function artifactLinkElement(artifactId, label) {
  const link = document.createElement("a");
  link.className = "artifact-link";
  link.setAttribute("role", "button");
  link.tabIndex = 0;
  link.dataset.openArtifact = artifactId;
  if (label) link.dataset.artifactLabel = label;
  link.textContent = label || "artifact";
  return link;
}

/** A tap on anything that names a document opens it, wherever it is. */
export function wireArtifactView() {
  const close = document.getElementById("artifact-close");
  if (!close || close.dataset.wired === "1") return;
  close.dataset.wired = "1";
  close.addEventListener("click", closeArtifactView);
  document.getElementById("artifact-subject-more").addEventListener("click", function (event) {
    event.currentTarget.textContent = document.getElementById("artifact-subject-text").classList.toggle("is-expanded") ? "Show less" : "Show all";
  });
  const opener = function (event) {
    const target = event.target && event.target.closest ? event.target.closest("[data-open-artifact]") : undefined;
    if (!target || (event.type === "keydown" && event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    openArtifactView(target.dataset.openArtifact, target.dataset.artifactLabel);
  };
  document.addEventListener("click", opener, true);
  document.addEventListener("keydown", opener, true);
}
