import { syncChatLinks } from "../chat/chatLinks.js";
import { renderMessageContent } from "../text/messageText.js";
import { formatClockTime } from "../chat/messageRows.js";
import { cardAppText } from "./cardText.js";

/**
 * A used card, opened (the User, 2026-12-13): the card as it asked, read
 * only, what was picked marked, the words typed beside it, then how it
 * ended, who answered and when -- the desktop's ChatUsedCardBody, from the
 * same view (src/shared/usedCards.ts, `card.used`).
 */
export function usedCardBodyElement(card, ended) {
  const view = card.used || {};
  const body = document.createElement("div");
  body.className = "used-card-body";
  if (view.summary) body.append(textLine("used-card-summary", cardAppText(card, view.summary, true)));
  if (Array.isArray(view.details) && view.details.length) {
    const code = document.createElement("pre");
    code.className = "used-card-code";
    code.textContent = view.details.join("\n");
    body.append(code);
  }
  if (view.plan) body.append(planElement(view.plan));
  const questions = Array.isArray(view.questions) ? view.questions : [];
  // A question left out of an answer says so; a card nobody answered does
  // not repeat it under each question.
  const answered = questions.some(function (question) {
    return question.own || question.ownHidden || question.options.some(function (option) { return option.picked; });
  });
  for (const question of questions) {
    const block = document.createElement("div");
    block.className = "used-card-question";
    if (question.header) block.append(textLine("used-card-chip", question.header, "span"));
    block.append(textLine("used-card-summary", question.question));
    if (question.options.length) block.append(optionsElement(question.options));
    if (question.ownHidden) block.append(wordsElement("Your answer", "Hidden: a secret answer is not kept.", true));
    if (question.own) block.append(wordsElement("Your answer", question.own));
    if (question.note) block.append(wordsElement("Note", question.note));
    if (answered && !question.ownHidden && !question.own && !question.options.some(function (option) { return option.picked; })) {
      block.append(textLine("used-card-muted", "Not answered"));
    }
    body.append(block);
  }
  if (Array.isArray(view.options) && view.options.length) body.append(optionsElement(view.options));
  for (const word of Array.isArray(view.words) ? view.words : []) body.append(wordsElement(word.label, word.text));
  const by = view.by === "main" ? "by the main session" : view.by === "you" ? "by you" : "";
  // The line's outcome already names the main session when it answered.
  const end = typeof view.ended === "string" ? view.ended : ended;
  const said = by && end.endsWith(by) ? end : [end, by].filter(Boolean).join(" ");
  body.append(textLine("used-card-ended", cardAppText(card, said) + (view.at ? " · " + formatClockTime(view.at) : "")));
  return body;
}

function textLine(className, text, tag) {
  const node = document.createElement(tag || "p");
  node.className = className;
  node.textContent = text;
  return node;
}

function optionsElement(options) {
  const list = document.createElement("ol");
  list.className = "used-card-options";
  options.forEach(function (option, index) {
    const item = document.createElement("li");
    if (option.picked) item.className = "is-picked";
    const mark = textLine("used-card-mark", option.picked ? "✓" : index + 1 + ".", "span");
    mark.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.className = "used-card-option";
    const title = document.createElement("span");
    title.className = "used-card-option-title";
    if (option.picked) title.append(textLine("sr-only", "Picked: ", "span"));
    title.append(textLine("", option.label, "strong"));
    if (option.recommended) title.append(textLine("used-card-chip", "Recommended", "small"));
    text.append(title);
    if (option.description) text.append(textLine("used-card-muted", option.description, "span"));
    item.append(mark, text);
    list.append(item);
  });
  return list;
}

function wordsElement(label, text, muted) {
  const words = document.createElement("div");
  words.className = "used-card-words";
  words.append(textLine("used-card-words-label", label, "span"), textLine(muted ? "used-card-muted" : "", text));
  return words;
}

function planElement(plan) {
  const box = document.createElement("div");
  box.className = "used-card-plan";
  if (plan.text) {
    const content = document.createElement("div");
    renderMessageContent(content, plan.text);
    syncChatLinks(content);
    box.append(content);
  } else {
    box.append(textLine("used-card-muted", "The plan was not kept with this card."));
  }
  if (plan.cut || plan.path) {
    box.append(textLine("used-card-muted", (plan.cut ? "The plan is cut here. " : "") + (plan.path ? "Plan file: " + plan.path : "")));
  }
  return box;
}
