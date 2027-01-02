// parseMarkdownInline matches its patterns where it stands (sticky regular
// expressions) and finds the next token without searching the rest of the
// line at every step. Its output must stay what it was, but for where a bare
// address starts and ends (2026-12-30: any language around it): the old
// parser is kept here as the oracle and both read realistic message lines.
import assert from "node:assert/strict";
import test from "node:test";

import { linkedTextPieces, linkedTextWords, parseFileLinkTarget, parseMarkdownInline, type MarkdownInlineNode, type MarkdownInlineOptions } from "./markdownInline";

// ---- The oracle: the parser as it was before (beta 9c8aa25e). ----

const ID = "[A-Za-z0-9][A-Za-z0-9_-]*";
const OLD = {
  messageLink: new RegExp(`^\\[([^\\]\\n]+)\\]\\(#msg:(${ID})\\)`),
  bareMessage: new RegExp(`^#msg:(${ID})`),
  artifactLink: new RegExp(`^\\[([^\\]\\n]+)\\]\\(#artifact:(${ID})\\)`),
  artifactUriLink: new RegExp(`^\\[([^\\]\\n]+)\\]\\(artifact:\\/\\/(${ID})\\)`, "i"),
  bareArtifact: new RegExp(`^#artifact:(${ID})`),
  externalLink: /^\[([^\]\n]+)\]\((https?:\/\/[^\s<>)]+)\)/i,
  fileLink: /^\[([^\]\n]+)\]\((<[^>\n]+>|[^)\s]+)\)/,
  bareExternal: /^https?:\/\/(?:(?!\[[^\]\n]+\]\((?:https?:\/\/|artifact:\/\/|#(?:msg|artifact|chat):))[^\s<>])+/i,
  mention: /^@([A-Za-z0-9][A-Za-z0-9_-]{0,31})/,
  goal: /^\/goal(?=\s|$)/
};

function oracleParse(text: string, options: MarkdownInlineOptions = {}): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  let index = 0;
  while (index < text.length) {
    if (text.startsWith("**", index)) {
      const end = text.indexOf("**", index + 2);
      if (end > index + 2) {
        nodes.push({ type: "strong", children: oracleParse(text.slice(index + 2, end), options) });
        index = end + 2;
        continue;
      }
    }
    if (text[index] === "`") {
      const end = text.indexOf("`", index + 1);
      if (end > index + 1) {
        nodes.push({ type: "code", text: text.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
    }
    if (text[index] === "/" && options.recognizedCommand === "goal" && (index === 0 || /\s/.test(text[index - 1]!))) {
      const command = text.slice(index).match(OLD.goal);
      if (command) {
        nodes.push({ type: "command", command: "goal" });
        index += command[0].length;
        continue;
      }
    }
    if (text[index] === "[") {
      const rest = text.slice(index);
      const link = rest.match(OLD.messageLink);
      if (link) { nodes.push({ type: "messageLink", messageId: link[2]!, label: link[1] }); index += link[0].length; continue; }
      const artifactLink = rest.match(OLD.artifactLink);
      if (artifactLink) { nodes.push({ type: "artifactLink", artifactId: artifactLink[2]!, label: artifactLink[1] }); index += artifactLink[0].length; continue; }
      const artifactUriLink = rest.match(OLD.artifactUriLink);
      if (artifactUriLink) { nodes.push({ type: "artifactLink", artifactId: artifactUriLink[2]!, label: artifactUriLink[1] }); index += artifactUriLink[0].length; continue; }
      const fileLink = rest.match(OLD.fileLink);
      if (fileLink) {
        const target = parseFileLinkTarget(fileLink[2]!);
        if (target) { nodes.push({ type: "fileLink", label: fileLink[1]!, ...target }); index += fileLink[0].length; continue; }
      }
      const externalLink = rest.match(OLD.externalLink);
      if (externalLink) { nodes.push({ type: "externalLink", url: externalLink[2]!, label: externalLink[1]! }); index += externalLink[0].length; continue; }
    }
    if (text[index] === "@" && (index === 0 || !/[A-Za-z0-9_]/.test(text[index - 1]!))) {
      const mention = text.slice(index).match(OLD.mention);
      if (mention) { nodes.push({ type: "mention", handle: mention[1]! }); index += mention[0].length; continue; }
    }
    if (text[index] === "#") {
      const bare = text.slice(index).match(OLD.bareMessage);
      if (bare) { nodes.push({ type: "messageLink", messageId: bare[1]! }); index += bare[0].length; continue; }
      const bareArtifact = text.slice(index).match(OLD.bareArtifact);
      if (bareArtifact) { nodes.push({ type: "artifactLink", artifactId: bareArtifact[1]! }); index += bareArtifact[0].length; continue; }
    }
    const bareExternal = text.slice(index).match(OLD.bareExternal);
    if (bareExternal) {
      const { url, suffix } = oracleSplitUrl(bareExternal[0]);
      if (url) nodes.push({ type: "externalLink", url, label: url });
      if (suffix) nodes.push({ type: "text", text: suffix });
      index += bareExternal[0].length;
      continue;
    }
    const address = text.slice(index + 1).search(/https?:\/\//i);
    const candidates = [
      text.indexOf("**", index + 1), text.indexOf("`", index + 1), text.indexOf("[", index + 1), text.indexOf("#msg:", index + 1),
      text.indexOf("#artifact:", index + 1), text.indexOf("@", index + 1), address < 0 ? -1 : index + 1 + address,
      options.recognizedCommand === "goal" ? text.indexOf("/goal", index + 1) : -1
    ].filter((candidate) => candidate > -1);
    const next = candidates.length ? Math.min(...candidates) : text.length;
    nodes.push({ type: "text", text: text.slice(index, next) });
    index = next;
  }
  return nodes.reduce<MarkdownInlineNode[]>((merged, node) => {
    const previous = merged[merged.length - 1];
    if (previous?.type === "text" && node.type === "text") previous.text += node.text;
    else merged.push(node);
    return merged;
  }, []);
}

function oracleSplitUrl(value: string): { url: string; suffix: string } {
  const count = (text: string, character: string) => [...text].filter((current) => current === character).length;
  let url = value;
  let suffix = "";
  while (url) {
    const last = url[url.length - 1]!;
    const trim = ".,;:!?\"'>*`…«»“”‘’。".includes(last)
      || (last === ")" && count(url, ")") > count(url, "("))
      || (last === "]" && count(url, "]") > count(url, "["))
      || (last === "}" && count(url, "}") > count(url, "{"))
      || (last === "」" && count(url, "」") > count(url, "「"));
    if (!trim) break;
    suffix = last + suffix;
    url = url.slice(0, -1);
  }
  return { url, suffix };
}

// ---- Inputs ----

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** What message lines are made of: words, and every kind of token, whole and broken. */
const PIECES = [
  "the ", "handler ", "reads ", ", ", ". ", "(", ")", "[", "]", "**", "**bold**", "`", "`src/main/chat.ts:12`", "`npm test`", "@codex", "@gemini-2", "user@example.com",
  " @main,", "#msg:abc-1", "#msg:", "#artifact:4c86-a", "[the plan](#artifact:4c86)", "[see](#msg:m_1)", "[doc](artifact://A1)", "[file](src/a.ts:3:2)",
  "[file](<docs/My File.md>)", "[site](https://example.com/a?b=1)", "[x](mailto:a@b.c)", "https://example.com/path).", "HTTPS://EXAMPLE.COM/A", "http://a.b/c,",
  "https://x.y/(a)", "https://x.y/{a}}", "«https://x.y/a»,", "“https://x.y/b”", "「https://x.y/c」。", "/goal", " /goal ", "/goals", "İstanbul ", "ǅ", "\n", "\t", "**[link](https://a.b)**"
];

function randomLine(next: () => number, pieces: number): string {
  let line = "";
  for (let index = 0; index < pieces; index += 1) line += PIECES[Math.floor(next() * PIECES.length)];
  return line;
}

test("message lines parse to the same nodes as before", () => {
  const next = random(17);
  for (let round = 0; round < 4000; round += 1) {
    const line = randomLine(next, Math.floor(next() * 24));
    for (const options of [{}, { recognizedCommand: "goal" as const }]) {
      assert.deepStrictEqual(parseMarkdownInline(line, options), oracleParse(line, options), JSON.stringify(line));
    }
  }
});

test("a long line with many tokens parses to the same nodes as before", () => {
  const next = random(23);
  const line = randomLine(next, 600);
  assert.ok(line.length > 5_000);
  assert.deepStrictEqual(parseMarkdownInline(line, { recognizedCommand: "goal" }), oracleParse(line, { recognizedCommand: "goal" }));
});

test("words between stars are emphasis where it is asked for, a product or a file pattern never", () => {
  const drawn = (line: string): string => parseMarkdownInline(line, { emphasis: true })
    .map((node) => node.type === "emphasis" ? `<em>${node.children.map((child) => "text" in child ? child.text : child.type).join("")}</em>` : "text" in node ? node.text : node.type).join("");
  const cases: Record<string, string> = {
    "an *own* word, *two words*.": "an <em>own</em> word, <em>two words</em>.",
    "*with `code`*": "<em>with code</em>",
    "**bold** and *not bold*": "strong and <em>not bold</em>",
    "*with **bold** in it*, *and **bold***": "<em>with strong in it</em>, <em>and strong</em>",
    "*(as agreed)*, *press `*` now*": "<em>(as agreed)</em>, <em>press * now</em>",
    "2 * 3 * 4": "2 * 3 * 4",
    "a*b*c": "a*b*c",
    "*.ts, *.js": "*.ts, *.js",
    "* one star": "* one star"
  };
  for (const [line, expected] of Object.entries(cases)) assert.equal(drawn(line), expected, line);
  assert.deepEqual(parseMarkdownInline("*own*"), [{ type: "text", text: "*own*" }]);
  const both = { type: "strong", children: [{ type: "text", text: "a " }, { type: "emphasis", children: [{ type: "text", text: "b" }] }] };
  assert.deepEqual(parseMarkdownInline("**a *b***", { emphasis: true }), [both]);
  assert.deepEqual(parseMarkdownInline("*a \\* b* \\*c*", { emphasis: true, escapes: true }), [{ type: "emphasis", children: [{ type: "text", text: "a * b" }] }, { type: "text", text: " *c*" }]);
});

test("a link to a file stays as written where that is asked for, a web address is a link there too", () => {
  const read = (line: string) => parseMarkdownInline(line, { keepsFileLinks: true });
  const link = (url: string, label = url) => ({ type: "externalLink", url, label });
  assert.deepEqual(read("See [chat.ts](/src/@app/chat.ts:12), https://example.com/@ana."),
    [{ type: "text", text: "See [chat.ts](/src/@app/chat.ts:12), " }, link("https://example.com/@ana"), { type: "text", text: "." }]);
  assert.deepEqual(read("[`chat.ts`](/chat.ts)"), [{ type: "text", text: "[" }, { type: "code", text: "chat.ts" }, { type: "text", text: "](/chat.ts)" }]);
  assert.deepEqual(read("[docs](https://example.com)"), [link("https://example.com", "docs")]);
  for (const options of [{}, { keepsFileLinks: true }]) {
    assert.deepEqual(parseMarkdownInline("https://a.com/[x][1](https://b.com)", options), [link("https://a.com/[x]"), link("https://b.com", "1")], "an address ends where a link with words begins");
  }
});

test("quotes of any language around an address, and marks left open, are not part of it", () => {
  const address = { type: "externalLink", url: "https://a.com/41", label: "https://a.com/41" };
  for (const [before, after] of [["«", "»?"], ["“", "”."], ["„", "“"], ["", "…"], ["*", "*"], ["", "**"], ["", "`"], ["「", "」。"], ["（", "），"], ["İ ", ""]]) {
    assert.deepEqual(parseMarkdownInline(`${before}https://a.com/41${after}`).filter(({ type }) => type !== "text"), [address], after);
  }
});

test("a plain text has a message's links to documents and web addresses, and everything else as it was written", () => {
  const drawn = (text: string): string =>
    linkedTextPieces(text).map((piece) => piece.type === "text" ? piece.text : `<${piece.type === "artifactLink" ? piece.artifactId : piece.url}|${piece.label ?? ""}>`).join("");
  const bare = (url: string): string => `<${url}|${url}>`;
  const cases: Record<string, string> = {
    "Merge it? https://a.com/pull/41": `Merge it? ${bare("https://a.com/pull/41")}`,
    "(https://a.com/x_(y)), https://a.com/b, HTTP://c.com.": `(${bare("https://a.com/x_(y)")}), ${bare("https://a.com/b")}, ${bare("HTTP://c.com")}.`,
    "https://a.com https://b.com\nhttps://c.com": `${bare("https://a.com")} ${bare("https://b.com")}\n${bare("https://c.com")}`,
    "[the plan](#artifact:p1) https://a.com #artifact:p2": `<p1|the plan> ${bare("https://a.com")} <p2|>`,
    "https://a.com/[the plan](artifact://p1)": `${bare("https://a.com/")}<p1|the plan>`,
    "[PR 41](https://a.com/41) [https://a.com](mailto:a@b.com)": `<https://a.com/41|PR 41> [${bare("https://a.com")}](mailto:a@b.com)`,
    "**https://a.com**-и `https://b.com`-style": `**${bare("https://a.com")}**-и \`${bare("https://b.com")}\`-style`,
    "**Merge\nhttps://a.com** `https://b.com`, `[the plan](#artifact:p1)`": `**Merge\n${bare("https://a.com")}** \`${bare("https://b.com")}\`, \`<p1|the plan>\``
  };
  for (const [text, expected] of Object.entries(cases)) assert.equal(drawn(text), expected, text);
  const written = "**bold** *own* `code` @ana [c](/chat.ts:12) [m](#msg:m1) #msg:m2 [t](#chat:c1) javascript:alert(1) www.a.com 2 * 3";
  assert.deepEqual(linkedTextPieces(written), [{ type: "text", text: written }]);
  const named = "[PR 41](https://a.com/41), [the plan](#artifact:p1), #artifact:p2, https://a.com";
  assert.equal(linkedTextWords(named), "PR 41, the plan, paper, https://a.com");
  assert.equal(linkedTextWords(named, { p1: "Release plan" }), "PR 41, Release plan, paper, https://a.com", "by the name it has now");
  // What she is asked to allow: no name stands in for where a link goes.
  const asked = linkedTextPieces(`${named} [https://a.com](https://b.com/x)`, { asWritten: true });
  assert.equal(asked.map((piece) => piece.type === "text" ? piece.text : piece.label).join(""), `${named} [https://a.com](https://b.com/x)`);
  assert.deepEqual(asked.flatMap((piece) => piece.type === "externalLink" ? piece.url : []), ["https://a.com/41", "https://a.com", "https://a.com", "https://b.com/x"]);
});
