// parseMarkdownInline matches its patterns where it stands (sticky regular
// expressions) and finds the next token without searching the rest of the
// line at every step. Its output must stay exactly what it was: the old
// parser is kept here as the oracle and both read realistic message lines.
import assert from "node:assert/strict";
import test from "node:test";

import { parseFileLinkTarget, parseMarkdownInline, type MarkdownInlineNode, type MarkdownInlineOptions } from "./markdownInline";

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
  bareExternal: /^https?:\/\/[^\s<>]+/i,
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
    const lowerText = text.toLowerCase();
    const candidates = [
      text.indexOf("**", index + 1), text.indexOf("`", index + 1), text.indexOf("[", index + 1), text.indexOf("#msg:", index + 1),
      text.indexOf("#artifact:", index + 1), text.indexOf("@", index + 1), lowerText.indexOf("http://", index + 1), lowerText.indexOf("https://", index + 1),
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
    const trim = ".,;:!?\"'>".includes(last)
      || (last === ")" && count(url, ")") > count(url, "("))
      || (last === "]" && count(url, "]") > count(url, "["))
      || (last === "}" && count(url, "}") > count(url, "{"));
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
  "https://x.y/(a)", "https://x.y/{a}}", "/goal", " /goal ", "/goals", "İstanbul ", "ǅ", "\n", "\t", "**[link](https://a.b)**"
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
    "2 * 3 * 4": "2 * 3 * 4",
    "a*b*c": "a*b*c",
    "*.ts, *.js": "*.ts, *.js",
    "* one star": "* one star"
  };
  for (const [line, expected] of Object.entries(cases)) assert.equal(drawn(line), expected, line);
  assert.deepEqual(parseMarkdownInline("*own*"), [{ type: "text", text: "*own*" }]);
});

test("a bare address and a link to a file stay as written where that is asked for, a link with words does not", () => {
  const read = (line: string) => parseMarkdownInline(line, { keepsAddresses: true });
  const asWritten = "See [chat.ts](/src/@app/chat.ts:12), https://example.com/@ana.";
  assert.deepEqual(read(asWritten), [{ type: "text", text: asWritten }]);
  assert.deepEqual(read("[`chat.ts`](/chat.ts)"), [{ type: "text", text: "[" }, { type: "code", text: "chat.ts" }, { type: "text", text: "](/chat.ts)" }]);
  assert.deepEqual(read("[docs](https://example.com)"), [{ type: "externalLink", url: "https://example.com", label: "docs" }]);
  assert.deepEqual(read("https://a.com/[x][1](https://b.com)"), [{ type: "text", text: "https://a.com/[x]" }, { type: "externalLink", url: "https://b.com", label: "1" }]);
});
