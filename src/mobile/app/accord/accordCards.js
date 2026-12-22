import { lineIcon, SVG_NS } from "../base/icons.js";
import { textElement } from "../base/elements.js";
import { sessionsViewTextFor } from "../cards/cardText.js";
import { artifactLinkedText } from "../chat/artifactView.js";
import { messageStatusLabel } from "../chat/messageRows.js";
import { selectedConversationId } from "../chats/openChat.js";
import { avatarForLabel, avatarSignature, mobileSharedRules } from "../members/avatars.js";
import { memberChipElement, memberNameElement } from "../members/memberChips.js";
import { conversationMembers } from "../members/mentions.js";

/** A message that starts an Accord — the User's own, or one the chat's
 *  main session wrote (app_chat_start_accord) — read by the desktop's own
 *  rule (accordLaunchCard.ts); anything else stays a bubble. */
export function accordLaunchCardForEntry(entry) {
  if (!entry || entry.scaffolding) return undefined;
  if (entry.author !== "you" && !(entry.author === "agent" && entry.accordLaunchByMainSession)) return undefined;
  const shared = mobileSharedRules();
  if (shared && typeof shared.accordLaunchCardForMessage === "function") {
    return shared.accordLaunchCardForMessage({
      role: entry.author === "you" ? "user" : "participant",
      content: entry.content,
      metadata: {
        ...(Array.isArray(entry.attachments) && entry.attachments.length > 0 ? { imageAttachments: entry.attachments } : {}),
        ...(entry.accordLaunchByMainSession ? { accordLaunchByMainSession: true } : {})
      }
    });
  }
  // Pictures are never on a launch the app wrote, and the card would hide them.
  if (entry.author !== "you" || (Array.isArray(entry.attachments) && entry.attachments.length > 0)) return undefined;
  return shared && typeof shared.parseAccordLaunchCard === "function"
    ? shared.parseAccordLaunchCard(entry.content)
    : undefined;
}

// The desktop's Start Accord glyph: a merge whose three branches keep their
// own colors (styles/accord.css), so the icon ignores currentColor.
const ACCORD_ICON_PATHS = [
  ["m8 6 4-4 4 4", "top"],
  ["M12 2v10.3", "top"],
  ["M12 12.3a4 4 0 0 1-1.172 2.872L4 22", "left"],
  ["m20 22-5-5", "right"]
];

export function accordIcon(size) {
  const svg = lineIcon([], size);
  svg.setAttribute("stroke-width", "2.4");
  for (const [d, branch] of ACCORD_ICON_PATHS) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", "accord-icon-" + branch);
    svg.append(path);
  }
  return svg;
}

/** What the card's member avatars show, so the row is redrawn when the
 *  member list arrives after it or a member's picture changes. */
export function accordLaunchAvatarSignature(entry, card) {
  const members = conversationMembers(entry.conversationId || selectedConversationId());
  return [card.facilitator].concat(card.members).map(function (handle) {
    return avatarSignature(avatarForLabel(members, "@" + handle));
  }).join("|");
}

/** The Accord launch as the desktop shows it: the artifact note's card
 *  with the Start Accord icon, the subject as its title, and who leads it
 *  and who is in it. The row keeps the message's own status (its time, or
 *  why the server refused it) and its replies' chip. */
export function accordLaunchCardElement(entry, card) {
  const shared = mobileSharedRules();
  const parts = shared.accordLaunchTitleAndBody(card.subject);
  const wrap = textElement("div", "artifact-note-card accord-launch-card");
  const icon = textElement("span", "artifact-note-icon accord-launch-icon");
  icon.append(accordIcon(22));
  const text = textElement("div", "artifact-note-text");
  const title = textElement("div", "artifact-note-title");
  title.append(...artifactLinkedText(parts.title));
  const meta = textElement("div", "artifact-note-meta accord-launch-meta");
  const kind = textElement("span", "accord-launch-kind", "Accord");
  const led = document.createElement("span");
  led.append(document.createTextNode("led by "), memberNameElement(entry, card.facilitator));
  const withMembers = textElement("span", "accord-launch-with");
  withMembers.append(document.createTextNode("with "));
  card.members.forEach(function (handle, index) {
    if (index > 0) withMembers.append(document.createTextNode(", "));
    withMembers.append(memberNameElement(entry, handle));
  });
  const status = textElement("span", "message-status", messageStatusLabel(entry));
  meta.append(kind, led, withMembers, status);
  text.append(title, meta);
  if (parts.body) {
    const body = textElement("div", "artifact-note-body accord-launch-body");
    body.append(...artifactLinkedText(parts.body));
    text.append(body);
  }
  wrap.append(icon, text);
  return wrap;
}

export function accordStageElement(entry, stage) {
  const item = textElement("li", "accord-progress-stage is-" + stage.state);
  const mark = textElement("span", "accord-progress-mark is-" + stage.state);
  mark.setAttribute("aria-hidden", "true");
  if (stage.state === "done") mark.append(lineIcon(["M20 6 9 17l-5-5"], 12));
  const text = textElement("div", "accord-progress-stage-text");
  const name = textElement("span", "accord-progress-label", stage.label);
  text.append(name);
  const detail = sessionsViewTextFor(entry && entry.conversationId, stage.detail);
  if (detail) {
    const line = textElement("span", "accord-progress-detail", detail);
    text.append(line);
  }
  if (stage.members.length > 0) {
    const list = textElement("span", "member-chips");
    for (const member of stage.members) list.append(memberChipElement(entry, member.handle, member.given, member.waiting));
    text.append(list);
  }
  item.append(mark, text);
  return item;
}
