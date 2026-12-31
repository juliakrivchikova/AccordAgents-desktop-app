// Draws the phone screens over the built phone app (README.md, "How they are drawn").
// CHROME_BIN=<chrome> OUT=<folder> MENU=<picture> node docs/design/comments-and-decisions/phone.mjs
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { eventually, member, minutesAgo, withPhone } from "../../../scripts/phone-suite.mjs";
import { startPhoneBrowser } from "../../../scripts/phone-browser.mjs";
import { ledByMain, mine, reply, MAIN } from "../../../scripts/phone-sessions-chat.mjs";

const { ready, icon } = createRequire(import.meta.url)("./kit.cjs");
await ready;
const here = path.dirname(new URL(import.meta.url).pathname);
const OUT = process.env.OUT ?? path.join(here, "shots");
const TEXT = (await readFile(path.join(here, "artifact.md"), "utf8")).trim();
const menu = process.env.MENU ? `data:image/png;base64,${(await readFile(process.env.MENU)).toString("base64")}` : "";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
await mkdir(OUT, { recursive: true });

const amber = "color: var(--ui-warning)";
const mark = (count) => `<span class="text-caption font-medium" style="${amber}; margin-top: 6px; display: block">${count} ${count === 1 ? "decision" : "decisions"} needed</span>`;
const radio = (on) => `<span class="flex h-[1lh] shrink-0 items-center text-row"><span class="grid size-4.5 place-items-center border rounded-full ${on ? "border-5 border-ui-primary bg-ui-primary-fg" : "border-ui-text-3 bg-ui-bg"}"></span></span>`;
const option = (title, note, { on = false, recommended = false } = {}) => `<button type="button" class="flex min-h-11 w-full gap-2.5 rounded-ui-8 px-2 py-2.5 text-start ${on ? "bg-ui-select" : ""}">${radio(on)}<span class="min-w-0 flex-1"><span class="text-row">${title}</span>${recommended ? `<span class="ms-2 text-caption font-medium text-ui-link">Recommended</span>` : ""}${note ? `<span class="mt-0.5 block text-note text-ui-text-2">${note}</span>` : ""}</span></button>`;
const decision = (ask, options, picked) => `<section class="rounded-ui-12 border bg-ui-bg" style="margin: 14px 0; padding: 12px 12px 6px; border-color: ${picked === undefined ? "color-mix(in srgb, var(--ui-warning) 40%, transparent)" : "var(--ui-border)"}">
  <h3 class="text-row font-medium" style="margin: 0 0 6px">${ask}</h3><div class="-mx-1.5 grid gap-0.5">${options.map(([title, note], i) => option(title, note, { on: picked === i, recommended: i === 0 })).join("")}${option("Write your own answer")}</div></section>`;
const decided = (ask, answer) => `<section class="rounded-ui-12 border border-ui-border" style="display: flex; gap: 10px; margin: 14px 0; padding: 10px 12px"><span style="color: var(--ui-success); padding-top: 2px">${icon("Check", 18)}</span><span class="min-w-0 flex-1"><span class="block text-caption text-quiet">${ask}</span><span class="block text-row">${answer}</span></span></section>`;
const FORMAT = ["В каком формате сохранять чат?", [["Markdown и папка с картинками", "Читается в GitHub и в любом редакторе, картинки лежат рядом."], ["Один HTML-файл", "Выглядит как чат, картинки внутри. В репозитории его не прочитать."], ["PDF", "Удобно отправить, но код и ссылки из него не скопировать."]]];
const PHONE = ["Добавить экспорт на телефон?", [["Только на компьютере", "На телефоне файл некуда положить рядом с проектом."], ["И на телефоне", "Файл уходит через «Поделиться»."]]];
const STEPS = ["Сохранять шаги участников?", [["Без шагов", "Файл короткий и читается как переписка."], ["Свёрнутыми под каждым ответом", "Видно, что участник делал. Файл в несколько раз больше."], ["Спрашивать при каждом экспорте", "Одна галочка в окне сохранения."]]];
const picture = menu && `<img src="${menu}" class="rounded-ui-8 border border-ui-border" style="display: block; width: 100%; margin: 14px 0">`;

const shots = [];
await withPhone({ width: 390, height: 844, async seed(hub) {
  await hub.createChat("conv-export", ledByMain("Экспорт чата в файл", [], [
    mine("u-1", 40, "Хочу сохранять чат в файл, чтобы делиться им с коллегами. Сделай черновик и подготовь, что мне нужно решить")
  ]));
} }, async ({ phone, hub, page }) => {
  const { results } = await hub.ops([{ opId: hub.nextOpId(), kind: "artifact.create", conversationId: "conv-export", actor: "main", request: { conversationId: "conv-export", name: "Экспорт чата: решения", content: TEXT } }]);
  const artifactId = results[0].artifact.result.value.summary.id;
  await hub.addMessages("conv-export", [
    { id: "n-1", role: "system", content: `@main created artifact [Экспорт чата: решения](#artifact:${artifactId}) · v1`, status: "done", createdAt: minutesAgo(20), metadata: { appMessageSource: "app_artifact_note", artifactEventId: "e-1" } },
    reply("m-1", 19, MAIN, "Черновик экспорта готов: чат на 12 000 сообщений сохраняется за 4 секунды. Всё, что нужно решить, собрано в документе, к каждому решению есть рекомендация.")
  ]);
  await page.cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await page.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await phone.openChat("Экспорт чата в файл");
  await sleep(1500);
  // The app's policy takes no style written in HTML, only one set by script.
  const keep = async () => { await page.run(() => { for (const e of document.querySelectorAll("[style]")) if (!e.style.length) e.style.cssText = e.getAttribute("style"); }); await sleep(250); const { data } = await page.cdp.send("Page.captureScreenshot", { format: "png" }); shots.push(data); };
  await page.run((see, html) => {
    const row = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Экспорт чата: решения"));
    row.querySelector("span.min-w-0.flex-1").insertAdjacentHTML("beforeend", html);
  }, mark(3));
  await keep();
  await page.tap(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Экспорт чата: решения")));
  await eventually(() => page.run(() => { if (!document.body.innerText.includes("DECISION-1")) throw new Error("not open yet"); }));
  await sleep(900);
  if (process.env.TRACE) console.log(await page.run(() => { const p = [...document.querySelectorAll("p")].find((e) => e.textContent === "DECISION-1"); const out = []; for (let e = p; e && e !== document.body; e = e.parentElement) out.push(`${e.tagName}.${e.className} ${e.offsetHeight}/${e.scrollHeight}`); return out.join("\n"); }));
  /** Cards in place of the text's marks, the strip under the header, and what is to be sent at the bottom. */
  const draw = (put, count, footer, to) => page.run((see, cards, needed, bar, target) => {
    const all = (name) => [...document.querySelectorAll("p")].find((p) => p.textContent.trim() === name);
    for (const [name, html] of Object.entries(cards)) {
      const old = all(name) ?? document.querySelector(`[data-slot-of="${name}"]`);
      const box = document.createElement("div"); box.dataset.slotOf = name; box.innerHTML = html; old.replaceWith(box);
    }
    const first = document.querySelector('[data-slot-of="DECISION-1"]');
    let body = first; while (body && !/auto|scroll/.test(getComputedStyle(body).overflowY)) body = body.parentElement;
    document.querySelectorAll(".cad-phone").forEach((e) => e.remove());
    body.insertAdjacentHTML("beforebegin", `<div class="cad-phone text-note font-medium border-b border-ui-border-subtle" style="display: flex; align-items: center; justify-content: space-between; min-height: 44px; padding: 0 6px 0 16px; color: var(--ui-warning)"><span>${needed}</span></div>`);
    if (bar) body.insertAdjacentHTML("afterend", bar);
    for (const e of document.querySelectorAll("[style]")) if (!e.style.length) e.style.cssText = e.getAttribute("style");
    const at = document.querySelector(`[data-slot-of="${target}"]`);
    body.scrollTop = target === "DECISION-1" ? 0 : at.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 120;
  }, put, `${count} ${count === 1 ? "decision" : "decisions"} needed`, footer, to);
  const bar = (label, off = false) => `<div class="cad-phone border-t border-ui-border bg-ui-bg" style="padding: 10px 16px 28px"><button type="button" class="rounded-ui-8 bg-ui-primary text-ui-primary-fg font-medium text-answer" ${off ? "disabled" : ""} style="width: 100%; min-height: 48px; opacity: ${off ? 0.5 : 1}">${label}</button></div>`;
  const cards = { "DECISION-1": decision(...FORMAT, 0), "PICTURE-1": picture, "DECISION-2": decision(...PHONE), "DECISION-3": decision(...STEPS) };
  await draw(cards, 3, bar("Send 1 answer"), "DECISION-1"); await sleep(400); await keep();
  await draw({ "DECISION-1": decided(FORMAT[0], FORMAT[1][0][0]), "PICTURE-1": picture, "DECISION-2": decided(PHONE[0], PHONE[1][0][0]), "DECISION-3": decision(...STEPS) }, 1, bar("Send", true), "DECISION-2"); await sleep(400); await keep();
});

// The three side by side, one picture.
const { browser, page } = await startPhoneBrowser({ width: 1330, height: 920 });
await page.startAt("about:blank");
await page.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1330, height: 920, deviceScaleFactor: 2, mobile: false });
await page.run((see, pictures) => {
  document.body.style.cssText = "margin: 0; display: flex; justify-content: center; gap: 36px; padding: 38px 0; background: #0b0b0c";
  for (const data of pictures) { const img = new Image(390, 844); img.src = `data:image/png;base64,${data}`; img.style.cssText = "border-radius: 28px; border: 1px solid #2e2e33"; document.body.append(img); }
}, shots);
await sleep(700);
await page.picture(path.join(OUT, "14-phone.png"));
await browser.stop();
console.log("14-phone");
process.exit(0);
