import assert from "node:assert/strict";
import test from "node:test";
import { visible } from "./visible";

const at = String.fromCodePoint;

/** `shown`: where it is not the text itself. */
const TEXTS: Array<{ name: string; text: string; shown?: string }> = [
  { name: "a command of several lines", text: "cat <<'EOF' > a.txt\n\tone\r\ntwo\nEOF" },
  { name: "Arabic and Hebrew letters with their marks", text: "echo \u0645\u064E\u0631\u062D\u0628\u0627 \u05E9\u05B8\u05DC\u05D5\u05DD" },
  { name: "emoji joined into one, with a skin color and a sign", text: `${at(0x1F468)}\u200D${at(0x1F469)}\u200D${at(0x1F467)} ${at(0x1F469, 0x1F3FD)}\u200D${at(0x1F4BB)} ${at(0x1F3F3)}\uFE0F\u200D${at(0x1F308)}` },
  { name: "a sign drawn as emoji", text: "\u2764\uFE0F 1\uFE0F\u20E3" },
  { name: "an order turned around", text: "rm \u202Egpj.exe\u202C \u2066a\u2069 \u200Fb", shown: "rm \\u202Egpj.exe\\u202C \\u2066a\\u2069 \\u200Fb" },
  { name: "characters of no width", text: "git\u200Bhub\u2060.com\uFEFF/a\u00ADb", shown: "git\\u200Bhub\\u2060.com\\uFEFF/a\\u00ADb" },
  { name: "a joiner between letters", text: "ad\u200Dmin", shown: "ad\\u200Dmin" },
  { name: "a joiner after one emoji", text: `${at(0x1F4BB)}\u200Drm`, shown: `${at(0x1F4BB)}\\u200Drm` },
  { name: "a second joiner between two emoji", text: `${at(0x1F468)}\u200D\u200D${at(0x1F469)}`, shown: `${at(0x1F468)}\\u200D\\u200D${at(0x1F469)}` },
  { name: "a line written over and an escape of a terminal", text: "rm -rf ~\rls \u001B[2K\u0000", shown: "rm -rf ~\\u000Dls \\u001B[2K\\u0000" },
  { name: "letters of the tag plane", text: `ls${at(0xE0072, 0xE006D)}`, shown: "ls\\u{E0072}\\u{E006D}" }
];
for (const { name, text, shown = text } of TEXTS) {
  test(`what she allows is shown as it runs: ${name}`, () => assert.equal(visible(text), shown));
}
