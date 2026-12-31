#!/usr/bin/env node
// Draws the mockups over a running isolated copy of the app (README.md, "How they are drawn").
// CDP=<port> OUT=<folder> node docs/design/comments-and-decisions/screens.cjs [scene...]
const fs = require("fs");
const path = require("path");
const cdp = require("../../../scripts/cdp.cjs");
const { ready, icon, button, iconButton } = require("./kit.cjs");

const PORT = Number(process.env.CDP || 9471);
const OUT = process.env.OUT || path.join(__dirname, "shots");
const CSS = fs.readFileSync(path.join(__dirname, "mock.css"), "utf8");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const js = JSON.stringify;

let app;
/** The app's main window, or its task board (a window of its own with the same title). */
async function attach(board) {
  const pick = async () => (await cdp.getJson("/json", { port: PORT })).find((t) => t.type === "page" && t.url.endsWith("#tasks") === board);
  let page = await pick();
  if (!page) { await app.evaluate("window.consensus.openTasksBoard({})"); await sleep(3000); page = await pick(); }
  app = await cdp.attach({ port: PORT, id: page.id });
}
const ev = async (code) => {
  if (process.env.TRACE) console.log("ev", code.length, code.slice(0, 90).replace(/\s+/g, " "));
  const { result, exceptionDetails } = await app.evaluate(code, {}, { timeoutMs: 4000 });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
};
const shot = async (name, clip) => {
  const { data } = await app.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { scale: 1, ...clip } } : {}) }, { timeoutMs: 20000 });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
};
const mouse = async (x, y, click = true) => {
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  if (!click) return;
  await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
};
const click = async (selector, text = "", last = false) => {
  const at = await ev(`(() => { const all = [...document.querySelectorAll(${js(selector)})].filter((e) => e.textContent.includes(${js(text)}) && e.getBoundingClientRect().width && !e.closest("[inert],[aria-hidden=true]")); const e = ${last ? "all.pop()" : "all[0]"}; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (!at) throw new Error(`nothing to click: ${selector} "${text}"`);
  await mouse(...at);
};

/** A fresh page with the chat open, then this file's styles. */
async function openChat() {
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await ev(`localStorage.setItem("accordagents.sidebarCollapsed", "true"); localStorage.setItem("accordagents.artifactsPanelWidth.v1", "620"); localStorage.setItem("accordagents.chatRightPanelWidth.v1", "620"); localStorage.removeItem("accordagents.chatRightPanel.v1"); 1`);
  await app.send("Page.reload", {});
  await sleep(3500);
  await click("button", "Экспорт чата в файл");
  await sleep(1800);
  await ev(`(() => { const s = document.createElement("style"); s.textContent = ${js(CSS)}; document.head.append(s); return 1; })()`);
}
const openFile = async (mode) => {
  if (await ev(`!document.querySelector("button.file-changes-row")`)) await click("button.file-changes-toggle", "2 files changed");
  await sleep(300);
  await click("button.file-changes-row", "chatExport.ts");
  await sleep(1800);
  // The demo project stands in a temporary folder: its path reads as a real one.
  await ev(`(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (n.data.includes("/private/tmp/")) n.data = n.data.replace(/^.*\\/home\\//, "~/"); return 1; })()`);
  if (mode) { await click(`[data-testid="file-panel-toolbar"] button[aria-label="${mode}"]`); await sleep(1300); }
};
const away = () => mouse(700, 880, false);

// Pieces -------------------------------------------------------------------

const GLYPH = {
  main: `<span class="chat-provider-icon is-bare" data-variant="bare" data-provider-kind="claude-code">%CLAUDE%</span>`,
  server: `<span class="chat-provider-icon is-bare" data-variant="bare" data-provider-kind="codex-cli">%CODEX%</span>`
};
/** The app's own provider marks, copied from the page. */
async function glyphs() {
  const [claude, codex] = await ev(`[...["claude-code", "codex-cli"]].map((k) => document.querySelector('.chat-provider-icon[data-provider-kind="' + k + '"]')?.innerHTML ?? "")`);
  GLYPH.main = GLYPH.main.replace("%CLAUDE%", claude); GLYPH.server = GLYPH.server.replace("%CODEX%", codex);
}
const NAME = { main: "Main session", server: "Экспорт на сервере" };

const writeBox = (text, to = "main") => `<div class="cad-write"><p>${text}<i class="cad-caret"></i></p><div class="cad-actions">
  <button type="button" class="cad-to">To ${GLYPH[to]} ${NAME[to]} ${icon("CaretDown", 12)}</button><span class="grow"></span>
  ${button("Cancel", { variant: "ghost" })}${button("Send now")}${button("Add comment", { variant: "primary" })}</div></div>`;
const pending = (text) => `<div class="cad-comment">${icon("ChatText", 14)}<p>${text}</p><span class="cad-state">Not sent</span>${iconButton("PencilSimple", "Edit")}${iconButton("Trash", "Delete")}</div>`;
/** Sent and not done yet: it leaves its text when the agent has done it. */
const waiting = (text, to = "main") => `<div class="cad-comment is-sent">${icon("ChatText", 14)}<p>${text}</p><span class="cad-state">Sent to ${GLYPH[to]} ${NAME[to]}</span></div>`;
const LOCK = () => `<button type="button" class="cad-lock" aria-label="Unlock">${icon("Lock", 12, { weight: "fill" })}</button>`;
/** What can be done with selected text, and what each does: a tooltip on each, and once for all in the hint. */
const TEXT_ACTIONS = [["ChatText", "Comment", "Ask the agent about this text or say what to change"], ["Lock", "Lock", "Agents can't change this text without your permission"]];
const textMenu = (hovered) => `<span class="cad-text-menu">${TEXT_ACTIONS.map(([mark, name, about]) => `<button type="button" class="${hovered === name ? "is-hovered" : ""}">${icon(mark, 14)}${name}${hovered === name ? `<span class="cad-tip">${about}</span>` : ""}</button>`).join("")}</span>`;
const firstHint = () => `<div class="cad-hint"><strong>Select any text to comment on it or lock it</strong>${TEXT_ACTIONS.map(([mark, name, about]) => `<div>${icon(mark, 16)}<p><b>${name}</b>${about}</p></div>`).join("")}${button("Got it")}</div>`;
/** The agent asks for a change in locked text: a decision like any other, with the new wording in it. */
const lockAsk = () => `<div class="cad-decision chat-choice-card is-open"><div class="cad-decision-head"><h3>Change locked text?</h3></div>
  <p class="cad-ask">Картинки лежат рядом с файлом, поэтому он откроется и без сети.</p>
  <p class="cad-wording">…важнее всего, чтобы файл открывался без AccordAgents <ins>и без интернета</ins>.</p>
  <div class="chat-choice-options">${[["Allow this change", "Confirmed with Touch ID. The lock stays."], ["Keep as it is"]].map(([title, about], i) => `<label class="chat-choice-option"><span class="chat-choice-num">${i + 1}.</span><span class="chat-choice-option-body"><span class="chat-choice-option-title"><strong>${title}</strong></span>${about ? `<span class="chat-choice-option-description">${about}</span>` : ""}</span></label>`).join("")}
  <label class="chat-choice-option custom-answer-option"><span class="chat-choice-num chat-choice-custom-icon">${icon("PencilLine", 16)}</span><span class="chat-choice-option-body"><span class="chat-choice-option-title"><strong>Write your own answer</strong></span></span></label></div>${sendNow(true)}</div>`;
/** macOS's own window: the app gives it only the words after "is trying to". */
const touchId = (what) => `<div class="cad-system"><div class="cad-touch"><img src="data:image/png;base64,${fs.readFileSync(process.env.ICON || path.join(OUT, "icon.png")).toString("base64")}" alt=""><strong>AccordAgents</strong>
  <p>AccordAgents is trying to ${what}.</p><p>Touch ID or enter your password to allow this.</p>${icon("Fingerprint", 44)}<button type="button">Use Password…</button><button type="button">Cancel</button></div></div>`;
/** Locked text written over around the app: what was agreed is back, and what stood there instead. */
const restored = (when, wording) => `<div class="cad-restored">${icon("ShieldWarning", 18)}<div><div class="cad-restored-head"><strong>Locked text was changed outside the app</strong><time>${when}</time></div>
  <p>The text you locked is back. AccordAgents can't tell which program changed it.</p><p class="cad-undone">Undone change</p><p class="cad-wording">${wording}</p></div>${button("OK", { size: "xs" })}</div>`;
const restoredMark = () => `<span class="cad-mark is-danger">Locked text restored</span>`;
const batch = (label, groups) => `<div class="cad-batch"><div class="cad-batch-head">${icon("ChatText", 16)}<strong>${label}</strong>${button("Send all", { variant: "primary" })}${iconButton(groups ? "CaretDown" : "CaretUp", groups ? "Fold" : "Show")}</div>${groups ? `<div class="cad-batch-list">${groups}</div>` : ""}</div>`;
const setBatch = (label, groups) => ev(`(() => { const w = document.querySelector(".chat-awaiting-dock-wrap"); w.classList.remove("is-empty"); const d = document.createElement("div"); d.className = "chat-awaiting-dock"; d.style.maxHeight = "none"; d.innerHTML = ${js(batch(label, groups))}; w.append(d); return 1; })()`);

const group = (to) => `<div class="cad-group">${GLYPH[to]} ${NAME[to]}</div>`;
const item = (kind, where, what, hovered) => `<div class="cad-item ${hovered ? "is-hovered" : ""}">${icon(kind, 14)}<span class="where">${where}</span><span class="what">${what}</span><span class="tools">${iconButton("PencilSimple", "Edit")}${iconButton("Trash", "Delete")}</span></div>`;
/** Her message once the batch is sent: each answer and comment with its place. */
const placed = (all) => `<div class="cad-sent">${all.map(([where, what]) => `<div><small>${where}</small><p>${what}</p></div>`).join("")}</div>`;
const sentMessage = () => placed([
  [QUESTION.format.ask, QUESTION.format.options[0][0]],
  [QUESTION.phone.ask, QUESTION.phone.options[0][0]],
  ["Экспорт чата: решения, “в несколько раз больше места”", "Поясни на примере этого чата: насколько больше?"],
  ["chatExport.ts, lines 23-26", "Добавим дату в имя, иначе второй экспорт перезапишет первый"],
  ["chatExport.ts, removed line 29", "Зачем убрали проверку? Незаконченные ответы попадут в файл"]
]);

/** The attached artifact: a row of the task's own links. */
const artifactLink = () => `<li class="task-link"><button type="button" class="message-link">Экспорт чата: решения</button>${icon("ArrowUpRight", 11, { className: "task-link-arrow" })}<span class="task-link-url">Artifact, version 1</span></li>`;
/** "Attach artifact" beside the task's own "Add link", in the page. */
const attachButton = () => `const link = document.querySelector('[data-testid="task-add-link"]'), row = document.createElement("div");
      row.className = "cad-adds"; link.before(row); row.append(link);
      link.insertAdjacentHTML("afterend", ${js(`<button type="button" class="task-add cad-attach">${icon("Plus", 12)}Attach artifact</button>`)});`;
const attachMenu = () => `<div class="cad-menu">${[["Экспорт чата: решения", "2 decisions needed", true], ["Отзывы о черновике", "", false], ["План проверки", "", false]].map(([name, about, hovered]) => `<button type="button" class="${hovered ? "is-hovered" : ""}">${icon("FileText", 16)}<span>${name}</span>${about ? `<small>${about}</small>` : ""}</button>`).join("")}</div>`;

// Scenes -------------------------------------------------------------------

/** The picture inside the demo document: the chat's own menu with the new line in it. */
let menuPicture;
async function drawMenuPicture() {
  const drawn = path.join(OUT, "menu.png");
  if (fs.existsSync(drawn)) { menuPicture = `data:image/png;base64,${fs.readFileSync(drawn, "base64")}`; return; }
  await openChat();
  await click('[data-testid="chat-title-menu"]'); await sleep(600);
  const box = await ev(`(() => {
    const menu = document.querySelector('[data-testid="chat-title-menu-content"]'), items = [...menu.querySelectorAll(".composer-menu-item")];
    items[1].disabled = false; items[1].querySelector(".composer-menu-item-detail").remove();
    const added = items[1].cloneNode(true); added.querySelector(".composer-menu-item-label").textContent = "Export to file"; added.style.background = "var(--ui-row-hover)";
    items[1].after(added);
    document.querySelector(".chat-timeline").style.visibility = "hidden";
    const r = menu.getBoundingClientRect(); return [r.right, r.bottom];
  })()`);
  await sleep(200);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 172, y: 6, width: box[0] - 172 + 28, height: box[1] + 12, scale: 1 } });
  menuPicture = `data:image/png;base64,${data}`;
  fs.writeFileSync(drawn, Buffer.from(data, "base64")); // for phone.mjs
}

// The document's questions
const QUESTION = {
  format: { ask: "В каком формате сохранять чат?", options: [
    ["Markdown и папка с картинками", "Читается в GitHub и в любом редакторе, картинки лежат рядом."],
    ["Один HTML-файл", "Выглядит как чат, картинки внутри. В репозитории его не прочитать."],
    ["PDF", "Удобно отправить, но код и ссылки из него не скопировать."]] },
  phone: { ask: "Добавить экспорт на телефон?", options: [
    ["Только на компьютере", "На телефоне файл некуда положить рядом с проектом."],
    ["И на телефоне", "Файл уходит через «Поделиться»."]] },
  steps: { ask: "Сохранять шаги участников?", options: [
    ["Без шагов", "Файл короткий и читается как переписка."],
    ["Свёрнутыми под каждым ответом", "Видно, что участник делал. Файл в несколько раз больше."],
    ["Спрашивать при каждом экспорте", "Одна галочка в окне сохранения."]] }
};
/** Always on the card, off until something is picked: a card never grows under the hand. */
const sendNow = (off) => `<div class="cad-actions"><span class="grow"></span>${button("Send now", { disabled: off })}</div>`;
/** An open decision: the app's question card. The first option is the recommended one. */
const decision = (key, picked) => `<div class="cad-decision chat-choice-card ${picked === undefined ? "is-open" : ""}">
  <div class="cad-decision-head"><h3>${QUESTION[key].ask}</h3>${picked === undefined ? "" : `<span class="cad-state">Not sent</span>`}</div>
  <div class="chat-choice-options">${QUESTION[key].options.map(([title, about], i) => `<label class="chat-choice-option ${picked === i ? "selected" : ""}"><span class="chat-choice-num">${i + 1}.</span><span class="chat-choice-option-body"><span class="chat-choice-option-title"><strong>${title}</strong>${i === 0 ? `<small class="chat-choice-recommended-chip">Recommended</small>` : ""}</span><span class="chat-choice-option-description">${about}</span></span></label>`).join("")}
  <label class="chat-choice-option custom-answer-option"><span class="chat-choice-num chat-choice-custom-icon">${icon("PencilLine", 16)}</span><span class="chat-choice-option-body"><span class="chat-choice-option-title"><strong>Write your own answer</strong></span></span></label></div>
  ${sendNow(picked === undefined)}</div>`;
/** A decision that is made: one line where its card stood. */
const decided = (key, picked, when) => `<button type="button" class="cad-decided">${icon("Check", 16)}<span><small>${QUESTION[key].ask}</small><strong>${QUESTION[key].options[picked][0]}</strong></span><time>${when}</time>${icon("CaretDown", 14)}</button>`;
const strip = (count, changes) => `<div class="cad-strip"><span>${count} ${count === 1 ? "decision" : "decisions"} needed</span>${changes ? `<span class="cad-changes">${changes} changes in v3</span>` : ""}<span class="grow"></span>${changes ? button("Hide changes", { size: "xs", variant: "ghost" }) : ""}${button("Next", { size: "xs", variant: "ghost", before: icon("ArrowDown", 14) })}</div>`;
const mark = (count) => `<span class="cad-mark">${count} ${count === 1 ? "decision" : "decisions"} needed</span>`;

/** Opens the artifact and draws a copy of it with cards where its text asks. */
async function openArtifact({ cards, count, changes = 0, extra = "" }) {
  await click("button.chat-artifact-note-card"); await sleep(1500); await away();
  await ev(`(() => {
    const live = document.querySelector(".artifact-detail"), copy = live.cloneNode(true);
    live.after(copy); live.style.setProperty("display", "none", "important");
    const slot = (name) => [...copy.querySelectorAll("p")].find((p) => p.textContent.trim() === name);
    const put = (name, html) => { const box = document.createElement("div"); box.className = "cad-slot in-text"; box.innerHTML = html; slot(name).replaceWith(box); };
    const cards = ${js(cards)};
    for (const [name, html] of Object.entries(cards)) put(name, html);
    if (${count}) copy.insertAdjacentHTML("beforebegin", ${js(count ? strip(count, changes) : "")});
    return 1;
  })()`);
  if (extra) await ev(extra);
  await ev(`(() => { const card = [...document.querySelectorAll(".chat-artifact-note-card")].pop(); if (${count}) card.insertAdjacentHTML("beforeend", ${js(count ? mark(count) : "")}); return 1; })()`);
}
const markNote = (count) => ev(`document.querySelector(".chat-artifact-note-card").insertAdjacentHTML("beforeend", ${js(mark(count))})`);
/** For code run over the drawn document: a paragraph by its first words, and a phrase of it wrapped. */
const DOC = `const copy = [...document.querySelectorAll(".artifact-detail")].pop();
  const para = (start) => [...copy.querySelectorAll("p")].find((p) => p.textContent.startsWith(start));
  const phrase = (start, text, html) => { const p = para(start); p.innerHTML = p.innerHTML.replace(text, html); return p; };
  const under = (p, html) => p.insertAdjacentHTML("afterend", '<div class="cad-slot in-text">' + html + "</div>");`;
/** The document after the first round: two decisions made, the paragraph she asked about rewritten. */
const secondVersion = (more = "") => ({
  cards: { "DECISION-1": decided("format", 0, "16:58"), "PICTURE-1": picture(), "DECISION-2": decided("phone", 0, "16:58"), "DECISION-3": decision("steps") },
  extra: `(() => { ${DOC} para("Сообщения и ответы").textContent = "Сообщения и ответы попадают всегда. Шаги участников (команды, чтение файлов) занимают больше самих ответов: в этом чате 3,1 МБ из 3,9 МБ."; ${more} return 1; })()`
});
/** Her locks: a phrase, and a section's heading with its paragraph. A lock is on text only: a decision under it stands outside. */
const marks = () => `
  phrase("Чат сохраняется", "одним действием", ${js(`<span class="cad-locked-text">одним действием${LOCK()}</span>`)});
  const head = [...copy.querySelectorAll(".markdown-heading")].find((h) => h.textContent === "Формат файла"), locked = document.createElement("div");
  locked.className = "cad-locked"; head.before(locked); locked.append(head);
  locked.append(locked.nextElementSibling);
  locked.insertAdjacentHTML("beforeend", ${js(LOCK())});`;
const LOCK_ASK = "<p>Хочу дополнить закреплённый текст про формат, спросил об этом под ним.</p>";
const REPLIES = [
  "<p>Оба решения записал в документ. Туда же добавил пример по твоему вопросу: шаги в этом чате занимают 3,1 МБ из 3,9 МБ.</p><p>В имени файла теперь есть дата. Проверку незаконченных ответов вернул, её убрали по ошибке.</p>",
  "<p>Пункт стоит последним в меню чата. Незаконченные ответы в файл не попадают, дописал это в документ.</p>"
];
/** The chat after her messages: each with the version and the reply it led to; `open` holds the questions left in each version (a message without one is still being worked on). */
const timeline = (messages, open, more = "") => ev(`(() => {
  const live = document.querySelector(".chat-timeline"), copy = live.cloneNode(true);
  live.after(copy); live.style.setProperty("display", "none", "important");
  const inner = copy.querySelector(".virtual-timeline-inner"), rows = [...inner.children];
  inner.style.cssText = "display: flex; flex-direction: column; justify-content: flex-end; min-height: 100%; height: auto;";
  const flow = (e) => { e.style.cssText = "position: static; transform: none; width: 100%;"; return e; };
  const [mine, member, note, reply] = rows.map(flow);
  note.querySelector(".cad-mark")?.remove(); mine.remove(); member.remove();
  const open = ${js(open)}, marks = ${js(open.map((count) => (count ? mark(count) : "")))}, replies = ${js([REPLIES[0], REPLIES[1] + more])}, times = ["17:02", "17:09"];
  ${js(messages)}.forEach((message, i) => {
    const sent = flow(mine.cloneNode(true)); sent.querySelector(".message-content").innerHTML = message; inner.append(sent);
    if (open[i] === undefined) return;
    const next = flow(note.cloneNode(true)); next.querySelector(".chat-artifact-note-title").innerHTML = "Revised<span> · v" + (i + 2) + "</span>"; next.querySelector("time").textContent = times[i];
    next.querySelector(".chat-artifact-note-card").insertAdjacentHTML("beforeend", marks[i]);
    const answer = flow(reply.cloneNode(true)), card = answer.querySelector(".file-changes-card"); answer.querySelector(".markdown-text").innerHTML = replies[i];
    if (i) card.remove(); else card.outerHTML = card.outerHTML.replace("2 files changed", "1 file changed").replace("+16", "+3").replace("−7", "−1");
    inner.append(next, answer);
  });
  copy.scrollTop = copy.scrollHeight; return 1;
})()`);
const SOURCE = ["# Отзывы о черновике", "Черновик посмотрели двое коллег. Оба нашли экспорт в меню чата без подсказки.", "![Меню чата](Меню чата.png)", "Оба попросили дату в имени файла. Подробности в записи встречи, ниже."].join("\n\n");
const picture = () => `<img class="cad-picture" src="${menuPicture}">`;

const scenes = {
  /** 1. A comment on lines of a file open in the panel. */
  async "01-file-comment"() {
    await openChat(); await openFile("Edit"); await glyphs(); await markNote(3); await away();
    await ev(`document.querySelector(".file-panel-content .cm-scroller, .cm-scroller").scrollTop = 250`); await sleep(500);
    await ev(`(() => {
      const live = document.querySelector(".cm-editor"), copy = live.cloneNode(true), top = live.querySelector(".cm-scroller").scrollTop;
      live.after(copy); live.style.setProperty("display", "none", "important");
      const scroller = copy.querySelector(".cm-scroller"); scroller.scrollTop = top;
      copy.querySelectorAll(".cm-activeLine, .cm-activeLineGutter").forEach((e) => e.classList.remove("cm-activeLine", "cm-activeLineGutter"));
      copy.querySelectorAll(".cm-gutterElement").forEach((e) => { e.style.flexShrink = "0"; });
      copy.querySelectorAll(".cm-cursorLayer, .cm-selectionLayer").forEach((e) => e.remove());
      const numbers = [...copy.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].filter((e) => e.offsetHeight && e.style.visibility !== "hidden");
      const lines = [...copy.querySelectorAll(".cm-line")];
      const at = (n) => numbers.find((e) => e.textContent.trim() === String(n));
      const lineAt = (n) => { const y = at(n).getBoundingClientRect().top; return lines.find((l) => Math.abs(l.getBoundingClientRect().top - y) < 6); };
      for (const n of [23, 24, 25, 26]) { at(n).style.background = "var(--ui-select-bg)"; lineAt(n).style.background = "var(--ui-select-bg)"; }
      const last = lineAt(26), bottom = last.getBoundingClientRect().bottom;
      const box = document.createElement("div"); box.className = "cad-slot in-code"; box.innerHTML = ${js(writeBox("Добавим дату в имя, иначе второй экспорт перезапишет первый"))};
      const plus = document.createElement("button"); plus.className = "cad-plus"; plus.innerHTML = ${js(icon("Plus", 12))};
      const anchor = at(26); anchor.style.position = "relative"; plus.style.right = "2px"; plus.style.top = "0px"; anchor.append(plus);
      last.after(box);
      const height = box.offsetHeight;
      for (const gutter of copy.querySelectorAll(".cm-gutter")) {
        const next = [...gutter.children].find((e) => e.offsetHeight && e.getBoundingClientRect().top >= bottom - 2);
        const space = document.createElement("div"); space.style.cssText = "flex: none; height: " + height + "px"; gutter.insertBefore(space, next ?? null);
      }
      return height;
    })()`);
  },
  /** 2. Comments in a reply's changes: on a removed line, waiting to be sent; "+" on the hovered line. */
  async "02-diff-comments"() {
    await openChat(); await glyphs();
    await click(".file-changes-card button", "Review", true); await sleep(1800); await markNote(3); await away();
    await setBatch("2 comments");
    await ev(`(() => {
      const lines = [...document.querySelectorAll(".file-review-file .file-patch-line")];
      const removed = lines.find((l) => l.dataset.kind === "del" && l.querySelector(".file-patch-number").textContent === "29");
      const box = document.createElement("div"); box.className = "cad-slot in-diff"; box.innerHTML = ${js(pending("Зачем убрали проверку? Незаконченные ответы попадут в файл"))};
      removed.after(box);
      const hovered = lines.find((l) => l.dataset.kind === "add" && l.textContent.includes("PART_BYTES"));
      hovered.style.position = "relative"; hovered.style.background = "color-mix(in srgb, var(--ui-success) 14%, transparent)";
      const plus = document.createElement("button"); plus.className = "cad-plus"; plus.innerHTML = ${js(icon("Plus", 12))}; plus.style.left = "10px"; hovered.append(plus);
      return 1;
    })()`);
  },
  /** 3. An artifact that asks: cards under the text they are about, a picture in the text, the mark on its timeline entry. */
  async "03-artifact-decisions"() {
    await drawMenuPicture(); await openChat(); await glyphs();
    await openArtifact({ count: 3, cards: { "DECISION-1": decision("format"), "PICTURE-1": picture(), "DECISION-2": decision("phone"), "DECISION-3": decision("steps") } });
  },
  /** 4. A comment on the document's text, two answers picked, and the batch open above the composer. */
  async "04-batch"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    // An answer that is not sent yet decides nothing: the count falls when it is.
    await openArtifact({ count: 3, cards: { "DECISION-1": decision("format", 0), "PICTURE-1": picture(), "DECISION-2": decision("phone", 0), "DECISION-3": decision("steps") }, extra: `(() => {
      ${DOC}
      under(phrase("Сообщения и ответы", "в несколько раз больше места", '<span class="cad-on">в несколько раз больше места</span>'), ${js(pending("Поясни на примере этого чата: насколько больше?"))});
      const scroller = [copy, ...copy.querySelectorAll("*")].find((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY));
      scroller.scrollTop = scroller.scrollHeight; return 1; })()` });
    await setBatch("4 comments, 2 answers", [
      group("main"),
      item("Question", QUESTION.format.ask, QUESTION.format.options[0][0]),
      item("Question", QUESTION.phone.ask, QUESTION.phone.options[0][0]),
      item("ChatText", "“в несколько раз больше места”", "Поясни на примере этого чата: насколько больше?", true),
      item("ChatText", "chatExport.ts, lines 23-26", "Добавим дату в имя, иначе второй экспорт перезапишет первый"),
      item("ChatText", "chatExport.ts, removed line 29", "Зачем убрали проверку? Незаконченные ответы попадут в файл"),
      group("server"),
      item("ChatText", "hubChatExport.ts, line 8", "Отдавай чат частями: длинный не поместится в память")
    ].join(""));
  },
  /** 5. After Send all: her message, the reply, the new version; answers stand in the document, one question is left. */
  async "05-after-sending"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    await openArtifact({ ...secondVersion(), count: 1 });
    await timeline([sentMessage()], [1]);
  },
  /** 6. What can be done with any text of an artifact: the menu of a selection, a locked phrase and a locked section, a comment on its way. */
  async "06-locks"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    const second = secondVersion(`${marks()}
      under(phrase("Меню чата уже", "встаёт в него", '<span class="cad-on">встаёт в него</span>'), ${js(waiting("Где именно в меню?"))});
      phrase("Сообщения и ответы", "Сообщения и ответы", ${js(`<span class="cad-selected">Сообщения и ответы${textMenu()}</span>`)});
      copy.querySelector(".cad-picture").closest(".cad-slot").remove();`);
    await openArtifact({ ...second, count: 1 });
    await timeline([sentMessage(), placed([["Экспорт чата: решения, “встаёт в него”", "Где именно в меню?"]])], [1]);
  },
  /** 15. The menu of a selection under the pointer: what each does, in the app's own tooltip. */
  async "15-tooltips"() {
    if (!menuPicture) await drawMenuPicture();
    const seen = [];
    for (const hovered of ["Comment", "Lock"]) {
      await openChat(); await glyphs();
      const second = secondVersion(`${marks()}
        phrase("Сообщения и ответы", "Сообщения и ответы", ${js(`<span class="cad-selected">Сообщения и ответы${textMenu(hovered)}</span>`)});
        copy.querySelector(".cad-picture").closest(".cad-slot").remove();`);
      await openArtifact({ ...second, count: 1 }); await sleep(300);
      const [x, y] = await ev(`(() => { const r = document.querySelector(".cad-text-menu").getBoundingClientRect(); return [r.x, r.y]; })()`);
      const { data } = await app.send("Page.captureScreenshot", { format: "png", clip: { x: x - 20, y: y - 62, width: 560, height: 170, scale: 1 } }, { timeoutMs: 20000 });
      seen.push(data);
    }
    // One picture of both states.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 600, height: 400, deviceScaleFactor: 2, mobile: false });
    await ev(`(() => { document.body.insertAdjacentHTML("beforeend", ${js(`<div class="cad-both">${seen.map((data) => `<img src="data:image/png;base64,${data}">`).join("")}</div>`)}); return 1; })()`);
  },
  /** 16. The hint of the first artifact she opens, once: over the panel's bottom, gone with Got it or the first selection. */
  async "16-first-hint"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    await openArtifact({ cards: { "DECISION-1": decision("format"), "PICTURE-1": picture(), "DECISION-2": decision("phone"), "DECISION-3": decision("steps") }, count: 3 });
    await ev(`(() => { const r = [...document.querySelectorAll(".artifact-detail")].pop().getBoundingClientRect(); document.body.insertAdjacentHTML("beforeend", ${js(firstHint())}); document.querySelector(".cad-hint").style.right = innerWidth - r.right + 16 + "px"; return 1; })()`);
  },
  /** 7. Removing a lock: macOS asks for the finger, as for letting a change through. Setting one takes no finger. */
  async "07-unlock-finger"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    const second = secondVersion(`${marks()}
      copy.querySelector(".cad-locked > .cad-lock").classList.add("is-pressed");
      copy.querySelector(".cad-picture").closest(".cad-slot").remove();`);
    await openArtifact({ ...second, count: 1 });
    await timeline([sentMessage()], [1]);
    await ev(`document.body.insertAdjacentHTML("beforeend", ${js(touchId("remove a lock in “Экспорт чата: решения”"))})`);
  },
  /** 8. The next version, its changes marked in the text; the locked text is as it was. */
  async "08-what-changed"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    const third = secondVersion(`${marks()}
      phrase("Меню чата уже", "без новой кнопки", "<del>без новой кнопки</del> <ins>последней строкой, под «Fork to new chat»</ins>");
      phrase("Сообщения и ответы", "Сообщения и ответы", "Сообщения и <ins>законченные</ins> ответы");
      copy.querySelector(".cad-picture").closest(".cad-slot").remove();`);
    await openArtifact({ ...third, count: 1, changes: 2 });
    await timeline([sentMessage(), placed([["Экспорт чата: решения, “встаёт в него”", "Где именно в меню?"], ["Экспорт чата: решения, “Сообщения и ответы”", "И незаконченные тоже?"]])], [0, 1]);
  },
  /** 9. The agent asks to change locked text: a decision card under it, with the new wording. */
  async "09-lock-ask"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    const third = secondVersion(`${marks()}
      copy.querySelector(".cad-locked").insertAdjacentHTML("afterend", ${js(`<div class="cad-slot in-text">${lockAsk()}</div>`)});
      phrase("Меню чата уже", "без новой кнопки", "последней строкой, под «Fork to new chat»");
      phrase("Сообщения и ответы", "Сообщения и ответы", "Сообщения и законченные ответы");
      copy.querySelector(".cad-picture").closest(".cad-slot").remove();`);
    await openArtifact({ ...third, count: 2 });
    await timeline([sentMessage(), placed([["Экспорт чата: решения, “встаёт в него”", "Где именно в меню?"], ["Экспорт чата: решения, “Сообщения и ответы”", "И незаконченные тоже?"]])], [0, 2], LOCK_ASK);
  },
  /** 10. Locked text changed around the app, in its database: put back, and said so in the artifact and on its entry in the chat. */
  async "10-lock-restored"() {
    if (!menuPicture) await drawMenuPicture();
    await openChat(); await glyphs();
    const second = secondVersion(`${marks()}
      copy.querySelector(".cad-locked").insertAdjacentHTML("afterend", ${js(`<div class="cad-slot in-text">${restored("17:05", "Поэтому важнее всего, чтобы файл открывался <del>без AccordAgents</del> <ins>в AccordAgents</ins>.")}</div>`)});
      copy.querySelector(".cad-picture").closest(".cad-slot").remove();`);
    await openArtifact({ ...second, count: 1 });
    await timeline([sentMessage()], [1]);
    await ev(`(() => { const card = [...document.querySelectorAll(".chat-artifact-note-card")].filter((e) => e.offsetParent).pop(); card.querySelector(".cad-mark").insertAdjacentHTML("beforebegin", ${js(restoredMark())}); return 1; })()`);
  },
  /** 11. A picture in the text and files listed under it: as it is read, and as it is written. */
  async "11-attachments"() {
    if (!menuPicture) await drawMenuPicture();
    const title = `(() => { const t = document.querySelector('[data-testid="artifact-actions-menu"] span'); t.textContent = "Отзывы о черновике"; return 1; })()`;
    const files = (editing) => `<section class="cad-files"><h5>Attachments</h5>${[["FileMd", "Пример экспорта.md", "12 KB"], ["FilePdf", "Встреча 29 декабря.pdf", "240 KB"], ["FileCsv", "Размеры файлов.csv", "2 KB"]].map(([kind, name, size]) => `<div class="cad-file">${icon(kind, 16)}<span>${name}</span><small>${size}</small>${editing ? iconButton("X", "Remove") : iconButton("DownloadSimple", "Download")}</div>`).join("")}<button type="button" class="task-add">${icon("Plus", 12)}Add files</button></section>`;
    const panel = async () => { const [x, y, width] = await ev(`(() => { const r = document.querySelector(".artifacts-panel").getBoundingClientRect(); return [r.x, r.y, r.width]; })()`); const { data } = await app.send("Page.captureScreenshot", { format: "png", clip: { x, y, width, height: 776, scale: 1 } }); return `data:image/png;base64,${data}`; };
    await openChat(); await openArtifact({ count: 0, cards: {} }); await ev(title);
    await ev(`(() => { const copy = [...document.querySelectorAll(".artifact-detail")].pop(); copy.querySelector(".markdown-text").innerHTML = ${js(`<h4 class="markdown-heading markdown-heading-1">Отзывы о черновике</h4><p>Черновик посмотрели двое коллег. Оба нашли экспорт в меню чата без подсказки.</p><div class="cad-slot in-text">${picture()}</div><p>Оба попросили дату в имени файла. Подробности в записи встречи, ниже.</p>${files(false)}`)}; return 1; })()`);
    const reading = await panel();
    await openChat(); await click("button.chat-artifact-note-card"); await sleep(1200); await ev(title);
    await click(".artifact-content-fabs button"); await sleep(700); await away();
    await ev(`(() => {
      const live = document.querySelector(".artifact-detail"), copy = live.cloneNode(true); live.after(copy); live.style.setProperty("display", "none", "important");
      const text = copy.querySelector("textarea");
      text.value = ${js(SOURCE)};
      text.style.cssText = "flex: none; height: 330px;";
      text.insertAdjacentHTML("afterend", ${js(`<div class="cad-files-slot">${files(true)}</div>`)});
      const fabs = copy.querySelector(".artifact-edit-fabs");
      fabs.insertAdjacentHTML("afterbegin", ${js(iconButton("Image", "Add picture", { size: "md" }).replace("<button", '<button data-floating="true"'))});
      copy.querySelector(".artifact-edit-surface").style.height = "710px";
      return 1; })()`);
    const writing = await panel();
    await ev(`(() => { const page = document.createElement("div"); page.className = "cad-page"; page.innerHTML = '<figure><figcaption>Reading</figcaption><img src="${reading}"></figure><figure><figcaption>Editing</figcaption><img src="${writing}"></figure>'; document.body.append(page); return 1; })()`);
    await sleep(400);
  },
  /** 12. Attaching: the chat's documents, one press. */
  async "12-task-attach"() {
    await openChat();
    await ev(`document.querySelector('[data-testid="chat-members-button"]').getAttribute("aria-pressed") === "true" || document.querySelector('[data-testid="chat-members-button"]').click()`); await sleep(900);
    await click(".chat-task-row"); await sleep(1100); await away();
    await ev(`(() => {
      ${attachButton()}
      const add = document.querySelector(".cad-attach"), r = add.getBoundingClientRect();
      add.style.color = "var(--ui-text)";
      document.querySelector(".chat-artifact-note-card").insertAdjacentHTML("beforeend", ${js(mark(2))});
      document.body.insertAdjacentHTML("beforeend", ${js(attachMenu())});
      const menu = document.querySelector(".cad-menu"); menu.style.left = r.x + "px"; menu.style.top = r.bottom + 6 + "px";
      return 1;
    })()`);
  },
  /** 13. A task the artifact is attached to. Its open questions are the task's ordinary cards, so all of this is the
   *  app's own screen (the demo task is really blocked with them); only the artifact's row in the links is drawn. */
  async "13-task-board"() {
    await attach(true);
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false });
    await app.send("Page.reload", {}); await sleep(2800);
    await ev(`(() => { const s = document.createElement("style"); s.textContent = ${js(CSS)}; document.head.append(s); return 1; })()`);
    await click(".tasks-board-card", "Экспорт чата в файл"); await sleep(1300); await mouse(700, 700, false);
    await ev(`(() => {
      const links = document.querySelector('.tasks-board-drawer-body [data-testid="task-links"]');
      links.querySelector(".task-section-head").insertAdjacentHTML("afterend", ${js(`<ul class="task-links">${artifactLink()}</ul>`)});
      ${attachButton()}
      return 1;
    })()`);
  }
};

(async () => {
  await ready;
  fs.mkdirSync(OUT, { recursive: true });
  await attach(false);
  const wanted = process.argv.slice(2);
  for (const [name, draw] of Object.entries(scenes)) {
    if (wanted.length && !wanted.some((w) => name.startsWith(w))) continue;
    // An answer of the page gets lost now and then: the scene is drawn once more.
    try { await draw(); } catch (error) { if (!/timeout/.test(error.message)) throw error; await attach(false); await draw(); }
    await sleep(400); await shot(name); console.log(name);
    if (name.includes("board")) await attach(false);
  }
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
