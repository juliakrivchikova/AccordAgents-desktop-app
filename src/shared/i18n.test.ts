import assert from "node:assert/strict";
import test from "node:test";
import { normalizeAppLanguage, resolveAppLanguage, resolveSystemLocale, setActiveLocale, t, tc, tMessage, tOwn, appSentence } from "./i18n";
import { zhCNDictionary } from "./i18n/zhCN";
import { zhTWDictionary } from "./i18n/zhTW";
import { decisionsNeeded } from "./artifacts";
import { commentWhere } from "./chatComments";
import { lockedChangeCard } from "./lockedChange";
import { ALLOW_LOCKED_CHANGE } from "./lockedChangeWords";
import { ownStepText } from "./sessionsActivity";
import { taskFailureCard } from "./taskCards";
import { paperQuestionSet } from "./taskPapers";
import { sessionsViewNames, sessionsViewReplyText } from "./sessionsViewText";

test("system languages resolve to Simplified, Traditional or English", () => {
  assert.equal(resolveSystemLocale(["zh-Hans-CN"]), "zh-CN");
  assert.equal(resolveSystemLocale(["zh-TW"]), "zh-TW");
  assert.equal(resolveSystemLocale(["zh-Hant-HK", "en-US"]), "zh-TW");
  assert.equal(resolveSystemLocale(["zh_HK"]), "zh-TW");
  assert.equal(resolveSystemLocale(["fr-FR", "zh-CN"]), "zh-CN");
  assert.equal(resolveSystemLocale(["fr-FR", "de"]), "en");
  assert.equal(resolveSystemLocale(["en-GB", "zh-CN"]), "en");
  assert.equal(resolveAppLanguage("system", ["zh-TW"]), "zh-TW");
  assert.equal(resolveAppLanguage("en", ["zh-TW"]), "en");
  assert.equal(normalizeAppLanguage("zh-Hant"), "zh-TW");
  assert.equal(normalizeAppLanguage("bogus"), "system");
});

test("inherited properties are neither translations nor interpolation values", () => {
  try {
    setActiveLocale("zh-CN");
    for (const name of ["__proto__", "constructor", "toString"]) {
      assert.equal(tMessage(name), name);
      assert.equal(t(appSentence(name)), name);
      assert.equal(t(appSentence(`{value} · {${name}}`), { value: name }), `${name} · {${name}}`);
    }
  } finally {
    setActiveLocale("en");
  }
});

test("t translates exact keys, contexts, patterns and leaves English as written", () => {
  try {
    setActiveLocale("en");
    assert.equal(t("Settings"), "Settings");
    assert.equal(t("It has not been active for {days} days. While it is kept, this computer keeps every chat change for it until it comes back. Removing it takes it out of AccordAgents; a cloud instance is not deleted.", { days: 12 }).startsWith("It has not been active for 12 days."), true);
    setActiveLocale("zh-CN");
    assert.equal(t("Settings"), "设置");
    assert.equal(tc("font", "System"), "系统字体");
    assert.equal(t(appSentence("Show 3 more")), "展开其余 3 项");
    assert.equal(t(appSentence("Ready · 2.1.0 · Checking")), "已就绪 · 2.1.0 · 检查中");
    assert.equal(t(appSentence("Read 2 files, ran 1 shell command")), "读取了 2 个文件，运行了 1 条命令");
    assert.equal(t(appSentence("Weekdays at 09:00 (Asia/Shanghai)")), "工作日 09:00（Asia/Shanghai）");
    assert.equal(t(appSentence("an unknown sentence")), "an unknown sentence");
    setActiveLocale("zh-TW");
    assert.equal(t("Settings"), "設定");
    assert.equal(t("Projects"), "專案");
    assert.equal(t(appSentence("Waiting for @coder")), "等待 @coder");
  } finally {
    setActiveLocale("en");
  }
});

test("somebody else's text stays word for word, whatever words of the app it has", () => {
  // @ts-expect-error a plain text is no AppText: t() takes the app's own words only.
  const translate = (text: string): string => t(text);
  assert.equal(translate("Settings"), "Settings");
  const foreign = ["Ran mkdir folder", "Create the output folder", "Waiting for the folder", "Clear cache", "Read 2 files in Settings", "Foo is not ready.", "New chat in folder", "Copy @drew's notes"];
  try {
    for (const locale of ["zh-CN", "zh-TW"] as const) {
      setActiveLocale(locale);
      for (const text of foreign) assert.equal(tMessage(text), text);
      assert.equal(tOwn("Settings", "This Mac"), "Settings", "a machine she named Settings");
      assert.ok(t("Cannot open: {reason}", { reason: "Settings" }).endsWith("Settings"), "a value is put in as it came");
      assert.ok(t(appSentence("Waiting for @settings")).endsWith("@settings"));
    }
  } finally {
    setActiveLocale("en");
  }
});

test("among a turn's rows and a stopped reply only the app's own words are translated", () => {
  const names = sessionsViewNames("main", [["drew", "Settings"]]);
  try {
    for (const locale of ["zh-CN", "zh-TW"] as const) {
      setActiveLocale(locale);
      const starting = ownStepText({ kind: "status", text: "Starting Claude Code" });
      assert.ok(starting && t(starting) !== starting);
      assert.equal(ownStepText({ kind: "status", text: "Starting the tests" }), undefined);
      assert.equal(ownStepText({ kind: "shell", text: "Starting Codex" }), undefined);
      const stopped = (text: string, who: string): string => sessionsViewReplyText(text, who, names, tMessage);
      assert.equal(stopped("Stopped by user.\n\n@main stopped by user.", "main"), `Stopped by user.\n\n${t("Stopped by user.")}`, "its own words before the stop stay");
      assert.match(stopped("@drew stopped by user.", "drew"), /^[“「]Settings[”」]\P{ASCII}+$/u, "a member's title stays as she gave it");
      assert.equal(tMessage("npm ERR!\nstep 3 stopped by user."), "npm ERR!\nstep 3 stopped by user.", "a CLI's own line is no stop of a member");
    }
  } finally {
    setActiveLocale("en");
  }
});

test("the app's own question about locked text is translated around the paper's words", () => {
  const content = "Settings open the menu.";
  const lock = (why?: string) => ({
    id: "l1", setAt: "2026-12-31T10:00:00.000Z", passage: { from: 0, to: content.length, quote: content, before: "", after: "" },
    asked: { id: "a1", by: "drew", to: "Settings close the menu.", at: "2026-12-31T10:00:00.000Z", ...(why ? { why } : {}) }
  });
  try {
    for (const locale of ["zh-CN", "zh-TW"] as const) {
      setActiveLocale(locale);
      for (const why of [undefined, "Settings:\nNew: Settings"]) {
        const question = paperQuestionSet(lockedChangeCard(lock(why)), "Settings", content).questions[0]!.question;
        const lines = [question, question.replace(/\s+/g, " ")].map((text) => t(appSentence(text)));
        assert.match(lines[0]!, /[“「]Settings[”」]/u, "the paper keeps its name");
        assert.ok(lines[0]!.endsWith(why ?? "Settings close the menu."), "the wording and the reason come as they were written");
        for (const line of lines) assert.ok(!/Change locked text|Now:/.test(line), line);
      }
      for (const text of [decisionsNeeded(1), decisionsNeeded(2), ALLOW_LOCKED_CHANGE, appSentence(commentWhere([{ kind: "removed", old: 3, text: "" }, { kind: "removed", old: 5, text: "" }])), appSentence(commentWhere([{ new: 7, text: "" }]))] as const) {
        assert.match(t(text), /\p{Script=Han}/u, text);
      }
    }
  } finally {
    setActiveLocale("en");
  }
});

test("the app's own card after a failure is translated, its reason too", () => {
  try {
    setActiveLocale("zh-CN");
    const [asked] = taskFailureCard("main", "Usage limit until 15:00").questions;
    assert.match(t(appSentence(asked!.question)), /^@main 已停止：[^A-Za-z]*15:00[^A-Za-z]*。$/u);
    assert.match(t(appSentence(asked!.options[0]!.label)), /^\p{Script=Han}+$/u);
  } finally {
    setActiveLocale("en");
  }
});

test("both translations of a sentence keep its values", () => {
  const values = (text: string): string => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join(" ");
  for (const dictionary of [zhCNDictionary, zhTWDictionary]) {
    for (const [source, translation] of Object.entries(dictionary)) assert.equal(values(translation), values(source), source);
  }
});
