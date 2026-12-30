import assert from "node:assert/strict";
import test from "node:test";
import { normalizeAppLanguage, resolveAppLanguage, resolveSystemLocale, setActiveLocale, t, tc } from "./i18n";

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
      assert.equal(t(name), name);
      assert.equal(tc("field", ` ${name} `), ` ${name} `);
      assert.equal(t(`{value} · {${name}}`, { value: name }), `${name} · {${name}}`);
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
    assert.equal(t("Show 3 more"), "展开其余 3 项");
    assert.equal(t("Ready · 2.1.0 · Checking"), "已就绪 · 2.1.0 · 检查中");
    assert.equal(t("Read 2 files, ran 1 shell command"), "读取了 2 个文件，运行了 1 条命令");
    assert.equal(t("Weekdays at 09:00 (Asia/Shanghai)"), "工作日 09:00（Asia/Shanghai）");
    assert.equal(t("an unknown sentence"), "an unknown sentence");
    setActiveLocale("zh-TW");
    assert.equal(t("Settings"), "設定");
    assert.equal(t("Projects"), "專案");
    assert.equal(t("Waiting for @coder"), "等待 @coder");
    assert.equal(t("Waiting for Your answer"), "等待 你的回覆");
  } finally {
    setActiveLocale("en");
  }
});
