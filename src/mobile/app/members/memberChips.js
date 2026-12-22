import { lineIcon } from "../base/icons.js";
import { textElement } from "../base/elements.js";
import { selectedConversationId } from "../chats/openChat.js";
import { avatarForLabel, paintAvatar } from "./avatars.js";
import { conversationMembers } from "./mentions.js";
import { sessionsStateState } from "../sessions/sessionsState.js";
import { providerLogoElement } from "../sessions/sessionsStatus.js";

/** A member of the open chat by its handle, as the sessions view names it. */
export function sessionsMemberByHandle(handle) {
  return sessionsStateState.sessionsMentionScope ? sessionsStateState.sessionsMentionScope.byHandle.get(String(handle || "").replace(/^@/, "").toLowerCase()) : undefined;
}

/** A member named on a card: its avatar and handle; in the sessions view its
 *  logo and the model it runs on (a former member its task), no avatar or
 *  handle, the main session its logo alone, as on the desktop. */
export function memberNameElement(entry, handle) {
  const wrap = textElement("span", "member-name");
  const name = textElement("span", "member-name-handle", "@" + handle);
  if (entry.presentation === "sessions") {
    const member = sessionsMemberByHandle(handle);
    const main = sessionsStateState.sessionsMentionScope && String(handle).toLowerCase() === sessionsStateState.sessionsMentionScope.mainHandle;
    const mainKind = main && sessionsStateState.lastSessionsState && sessionsStateState.lastSessionsState.mainMember ? sessionsStateState.lastSessionsState.mainMember.kind : "";
    name.textContent = member ? member.cardName || member.title : main ? "" : handle;
    wrap.append(providerLogoElement(member ? member.kind : mainKind || "", "is-chip"));
    if (name.textContent) wrap.append(name);
    return wrap;
  }
  const avatar = textElement("span", "message-avatar member-name-avatar");
  avatar.setAttribute("aria-hidden", "true");
  const conversationId = entry.conversationId || selectedConversationId();
  paintAvatar(avatar, avatarForLabel(conversationMembers(conversationId), "@" + handle), conversationId);
  wrap.append(avatar, name);
  return wrap;
}

/** A member as a chip with a check once it has done its part; `waiting`
 *  outlines one still waited for. */
export function memberChipElement(entry, handle, given, waiting) {
  const chip = memberNameElement(entry, handle);
  chip.classList.add("member-chip");
  if (given) chip.classList.add("is-given");
  else if (waiting) chip.classList.add("is-waiting");
  if (given) {
    const check = lineIcon(["M20 6 9 17l-5-5"], 12);
    check.classList.add("member-chip-check");
    chip.append(check);
  }
  return chip;
}
