import { lineIcon } from "../activity/activityData.js";
import { answerControlCard, controlCardAnswering, isCardLocked } from "./cardAnswers.js";
import { blurWithin } from "./choiceCard.js";
import { applyDockAfterTap, applyDockKeepingReader } from "../shell/home.js";

/**
 * A member's CLI asking with its own question tool (Claude Code's
 * AskUserQuestion, Codex's request_user_input, Grok's ask_user_question),
 * laid out as the desktop's question card (src/shared/userQuestions.ts):
 * every question with its options (one, or several where it takes several),
 * "Write your own answer" where it takes her words, a note under what was
 * picked, then one Cancel and one Submit for the whole card. Picking only
 * selects; Submit answers.
 */

const OTHER_ID = "__other__";
const ANSWER_MAX_CHARS = 20000;

// What was picked and typed and not sent yet, by card: the same card is
// drawn in the chat and on Activity, and drawn again when it changes.
const questionDrafts = new Map();

function questionDraft(card) {
  const asked = JSON.stringify(card.questions.map(function (question) {
    return [question.id, question.options.map(function (option) { return option.label; })];
  }));
  let draft = questionDrafts.get(card.id);
  if (!draft || draft.asked !== asked) {
    draft = { asked: asked, answers: {} };
    questionDrafts.set(card.id, draft);
  }
  for (const question of card.questions) {
    if (!draft.answers[question.id]) draft.answers[question.id] = { selected: [], otherOn: false, other: "", note: "" };
  }
  return draft;
}

/** The answers the draft makes: only questions answered, an empty set when
 *  none is. */
export function questionAnswersOf(card, draft) {
  const answers = {};
  for (const question of card.questions) {
    const entry = draft.answers[question.id];
    if (!entry) continue;
    // Cut to what the member's device takes (USER_QUESTION_ANSWER_MAX_CHARS).
    const other = entry.otherOn ? entry.other.trim().slice(0, ANSWER_MAX_CHARS) : "";
    const note = entry.note.trim().slice(0, ANSWER_MAX_CHARS);
    const selected = question.options.map(function (option) { return option.label; })
      .filter(function (label) { return entry.selected.includes(label); });
    if (selected.length === 0 && !other) continue;
    answers[question.id] = { selected: selected, ...(other ? { other: other } : {}), ...(note ? { note: note } : {}) };
  }
  return answers;
}

export function questionCardBody(wrap, card, sent) {
  const draft = questionDraft(card);
  const updates = [];
  for (const question of card.questions) {
    updates.push(questionSection(wrap, question, draft.answers[question.id], sent, changed));
  }
  const actions = document.createElement("div");
  actions.className = "control-card-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "control-card-cancel";
  cancel.dataset.optionId = "cancel";
  cancel.textContent = "Cancel";
  cancel.disabled = sent;
  cancel.addEventListener("click", function () {
    blurWithin(wrap);
    if (controlCardAnswering.has(card.id) || isCardLocked(card.id)) return;
    void answerControlCard(card, { cancel: true });
  });
  const submit = document.createElement("button");
  submit.type = "button";
  submit.className = "control-card-submit";
  submit.textContent = "Submit";
  submit.addEventListener("click", function () {
    const answers = questionAnswersOf(card, draft);
    if (Object.keys(answers).length === 0) return;
    blurWithin(wrap);
    void answerControlCard(card, { questionAnswers: answers });
  });
  actions.append(cancel, submit);
  wrap.append(actions);

  function changed() {
    for (const update of updates) update();
    submit.disabled = sent || Object.keys(questionAnswersOf(card, draft)).length === 0;
  }
  changed();
}

function questionSection(wrap, question, entry, sent, changed) {
  const section = document.createElement("section");
  section.className = "control-card-question";
  if (question.header) {
    const chip = document.createElement("small");
    chip.className = "control-card-question-header";
    chip.textContent = question.header;
    section.append(chip);
  }
  const text = document.createElement("p");
  text.className = "control-card-summary control-card-question-text";
  text.textContent = question.question;
  section.append(text);

  const list = document.createElement("div");
  list.className = "control-card-choices";
  list.setAttribute("role", question.multiSelect ? "group" : "radiogroup");
  list.setAttribute("aria-label", question.question);
  const rows = [];
  function row(id, marker, label, description) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "control-card-choice";
    button.setAttribute("role", question.multiSelect ? "checkbox" : "radio");
    button.dataset.optionId = id;
    button.disabled = sent;
    const num = document.createElement("span");
    num.className = "control-card-choice-num";
    num.setAttribute("aria-hidden", "true");
    num.append(marker);
    const body = document.createElement("span");
    body.className = "control-card-choice-body";
    const title = document.createElement("span");
    title.className = "control-card-choice-title";
    const strong = document.createElement("strong");
    strong.textContent = label;
    title.append(strong);
    body.append(title);
    if (description) {
      const detail = document.createElement("span");
      detail.className = "control-card-choice-description";
      detail.textContent = description;
      body.append(detail);
    }
    button.append(num, body);
    button.addEventListener("click", function () {
      pick(id);
      changed();
    });
    rows.push(button);
    list.append(button);
  }
  question.options.forEach(function (option, index) {
    row(option.label, String(index + 1) + ".", option.label, option.description);
  });
  if (question.allowsOther && question.options.length > 0) {
    row(OTHER_ID, lineIcon(["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"], 15), "Write your own answer", "");
  }
  section.append(list);

  function pick(id) {
    if (id === OTHER_ID) {
      entry.otherOn = question.multiSelect ? !entry.otherOn : true;
      if (!question.multiSelect) entry.selected = [];
      return;
    }
    if (question.multiSelect) {
      entry.selected = entry.selected.includes(id) ? entry.selected.filter(function (label) { return label !== id; }) : entry.selected.concat([id]);
    } else {
      entry.selected = [id];
      entry.otherOn = false;
    }
  }

  // A question without options takes her words only: its field is always open.
  if (question.options.length === 0) entry.otherOn = true;
  const other = field(section, question.secret ? "input" : "textarea", "Your answer",
    question.secret ? "Hidden as you type" : "Your own answer", entry.other, sent, function (value) {
      entry.other = value;
      changed();
    });
  if (question.secret) other.field.type = "password";
  const note = field(section, "textarea", "Add a note (optional)", "Constraints, caveats or a question", entry.note, sent, function (value) {
    entry.note = value;
    changed();
  });
  wrap.append(section);

  return function update() {
    for (const button of rows) {
      const id = button.dataset.optionId;
      const on = id === OTHER_ID ? entry.otherOn : entry.selected.includes(id);
      button.setAttribute("aria-checked", on ? "true" : "false");
      button.classList.toggle("is-selected", on);
    }
    other.panel.hidden = !entry.otherOn;
    note.panel.hidden = entry.selected.length === 0 && !entry.otherOn;
    if (document.activeElement !== other.field && other.field.value !== entry.other) other.field.value = entry.other;
    if (document.activeElement !== note.field && note.field.value !== entry.note) note.field.value = entry.note;
  };
}

function field(section, tag, label, placeholder, value, sent, onInput) {
  const panel = document.createElement("label");
  panel.className = "control-card-text";
  const caption = document.createElement("span");
  caption.className = "control-card-text-caption";
  const strong = document.createElement("strong");
  strong.textContent = label;
  caption.append(strong);
  const input = document.createElement(tag);
  if (tag === "textarea") input.rows = 2;
  input.placeholder = placeholder;
  input.value = value;
  input.disabled = sent;
  input.addEventListener("focus", applyDockKeepingReader);
  input.addEventListener("blur", applyDockAfterTap);
  input.addEventListener("input", function () { onInput(input.value); });
  panel.append(caption, input);
  section.append(panel);
  return { panel: panel, field: input };
}
