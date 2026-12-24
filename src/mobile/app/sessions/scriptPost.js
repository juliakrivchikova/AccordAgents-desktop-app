import { lineIcon } from "../base/icons.js";
import { cardRowElement } from "../cards/cardRows.js";
import { formatClockTime } from "../chat/messageRows.js";
import { syncChatLinks } from "../chat/chatLinks.js";
import { renderMessageContent } from "../text/messageText.js";

// A calendar with dots: the desktop's icon for a scheduled task (Phosphor's
// CalendarDots; lucide's calendar-days).
const CALENDAR_ICON_PATHS = [
  "M8 2v4", "M16 2v4", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z", "M3 10h18",
  "M8 14h.01", "M12 14h.01", "M16 14h.01", "M8 18h.01", "M12 18h.01", "M16 18h.01"
];

/** The scheduled-task posts open on this page, by message id: opened stays
 *  opened through redraws, as a used card does. */
const openScriptPosts = new Set();

/** A scheduled task's post in the sessions view, as on the desktop
 *  (ChatScriptPostLine): the line of a used card (its icon, the start of
 *  the text, the task's name and when), opened in place to its whole text
 *  (the User, 2026-12-14: a long post read as the agent's own words and
 *  pushed its running reply off the screen). */
export function scriptPostElement(entry) {
  const post = entry.scriptPost;
  const key = entry.sourceId || entry.id;
  const wrap = document.createElement("article");
  wrap.className = "control-card-answered used-card script-post";
  const when = entry.createdAt ? formatClockTime(entry.createdAt) : "";
  const row = cardRowElement("button", lineIcon(CALENDAR_ICON_PATHS, 14), post.preview, [post.name, when].filter(Boolean).join(" · "), true);
  row.setAttribute("aria-label", post.name + ": " + post.preview);
  wrap.append(row);
  const show = function (open) {
    row.setAttribute("aria-expanded", open ? "true" : "false");
    const drawn = wrap.querySelector(".used-card-body");
    if (drawn) drawn.remove();
    if (!open) return;
    const body = document.createElement("div");
    body.className = "used-card-body";
    const content = document.createElement("div");
    content.className = "message-content";
    renderMessageContent(content, post.text);
    syncChatLinks(content);
    body.append(content);
    wrap.append(body);
  };
  show(openScriptPosts.has(key));
  // Opened and folded in place: the line stays under the finger.
  row.addEventListener("click", function () {
    if (openScriptPosts.has(key)) openScriptPosts.delete(key);
    else openScriptPosts.add(key);
    show(openScriptPosts.has(key));
  });
  return wrap;
}
