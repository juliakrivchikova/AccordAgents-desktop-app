import { mobileSharedRules } from "../members/avatars.js";
import { hubPhoneGet } from "../sync/serverReads.js";
import { renderMessageContent } from "../text/messageText.js";

// A document (artifact) opened from its link, its card or the Accord's Open:
// its current version, read from the User's server, as a screen of the chat
// (as the live reply is). Reading only: it is edited and signed elsewhere.
let opened = 0;

export function openArtifactView(artifactId, label) {
  const view = document.getElementById("artifact-view");
  if (!view || !artifactId) return;
  const request = ++opened;
  view.hidden = false;
  view.dataset.artifactId = artifactId;
  show(label || "Document", "Loading…", "");
  void readArtifact(artifactId).then(function (shown) {
    if (request === opened) show(shown.name || label || "Document", shown.status, shown.signers, shown.content, shown.empty);
  }, function (error) {
    if (request === opened) show(label || "Document", "", "", undefined, "Could not open it: " + (error && error.message ? error.message : "try again") + ".");
  });
}

export function closeArtifactView() {
  const view = document.getElementById("artifact-view");
  opened += 1;
  if (view) view.hidden = true;
}

async function readArtifact(artifactId) {
  const shared = mobileSharedRules();
  const path = shared && shared.HUB_ARTIFACT_PATH ? shared.HUB_ARTIFACT_PATH : "/v3/artifact";
  const answer = await hubPhoneGet(path, { artifactId: artifactId });
  if (!answer || !answer.artifact) return { name: "", status: "", signers: "", empty: "This document is no longer on your server." };
  const reading = shared.artifactReading(answer.artifact);
  if (!reading.head) return { ...reading, empty: "Drafts are being collected. The document appears once it is published." };
  const body = await hubPhoneGet(path, { artifactId: artifactId, revision: reading.head.versionEventId });
  if (!body || !body.revision) throw new Error("your server does not have this version");
  return { ...reading, content: body.revision.content };
}

function show(name, status, signers, content, empty) {
  const body = document.getElementById("artifact-body");
  document.getElementById("artifact-title").textContent = name;
  document.getElementById("artifact-state").textContent = status;
  const line = document.getElementById("artifact-signers");
  line.textContent = signers;
  line.hidden = !signers;
  if (typeof content === "string") renderMessageContent(body, content);
  else body.textContent = empty || "";
  body.parentElement.scrollTop = 0;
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
