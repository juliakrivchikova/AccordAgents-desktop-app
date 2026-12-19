import { mobileSharedRules } from "../members/avatars.js";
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

/** `again`: read once more in place (a note about it arrived), without
 *  Loading and without moving the reader. */
export function openArtifactView(artifactId, label, again) {
  const view = document.getElementById("artifact-view");
  if (!view || !artifactId) return;
  const request = ++opened;
  view.hidden = false;
  view.dataset.artifactId = artifactId;
  if (!again) {
    notesRead = "";
    show(label || "Document", "Loading…", "");
  }
  void readArtifact(artifactId).then(function (shown) {
    if (request === opened) show(shown.name || label || document.getElementById("artifact-title").textContent, shown.status, shown.signers, shown.content, shown.empty, again);
  }, function (error) {
    const reason = String(error && error.message ? error.message : "try again").replace(/[.!]$/, "");
    if (request === opened && !again) show(label || "Document", "", "", undefined, "Could not open it: " + reason + ".");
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
  if (!answer || !answer.artifact) return { name: "", status: "", signers: "", empty: "This document is no longer on your server." };
  const reading = shared.artifactReading(answer.artifact);
  if (!reading.head && answer.artifact.record.lifecycle === "collecting_drafts") {
    return { ...reading, empty: "Drafts are being collected. The document appears once it is published." };
  }
  if (!reading.head) throw new Error("your server does not have its current version yet");
  const body = await hubPhoneGet(shared.HUB_ARTIFACT_PATH, { artifactId: artifactId, revision: reading.head.versionEventId });
  if (!body || !body.revision) throw new Error("your server does not have this version");
  return { ...reading, content: body.revision.content };
}

function show(name, status, signers, content, empty, again) {
  const body = document.getElementById("artifact-body");
  document.getElementById("artifact-title").textContent = name;
  document.getElementById("artifact-state").textContent = status;
  const line = document.getElementById("artifact-signers");
  line.textContent = signers;
  line.hidden = !signers;
  // The document's text as written: no member chips of the sessions view.
  const mentions = sessionsStateState.sessionsMentionScope;
  sessionsStateState.sessionsMentionScope = undefined;
  try {
    if (typeof content === "string") renderMessageContent(body, content);
    else body.textContent = empty || "";
  } finally {
    sessionsStateState.sessionsMentionScope = mentions;
  }
  if (!again) body.parentElement.scrollTop = 0;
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
