import { windowsPathWithSlashes } from "./localFilePath";

export type MarkdownInlineNode =
  | { type: "text"; text: string }
  | { type: "strong"; children: MarkdownInlineNode[] }
  /** Only where `emphasis` asks for it. */
  | { type: "emphasis"; children: MarkdownInlineNode[] }
  | { type: "code"; text: string }
  | { type: "command"; command: "goal" }
  | { type: "mention"; handle: string }
  | { type: "messageLink"; messageId: string; label?: string }
  | { type: "artifactLink"; artifactId: string; label?: string }
  | { type: "chatLink"; conversationId: string; label: string }
  | { type: "fileLink"; path: string; label: string; line?: number; column?: number }
  | { type: "externalLink"; url: string; label: string }
  /** Only where `pictures` asks for it: a file of the paper, by its name as written. */
  | { type: "picture"; name: string; label: string };

export interface FileLinkTarget {
  path: string;
  line?: number;
  column?: number;
}

// The token patterns are sticky: matched where the parse stands (matchAt),
// not on a copy of the rest of the line.
const MESSAGE_ID_RE_SOURCE = "[A-Za-z0-9][A-Za-z0-9_-]*";
const MESSAGE_LINK_RE = new RegExp(`\\[([^\\]\\n]+)\\]\\(#msg:(${MESSAGE_ID_RE_SOURCE})\\)`, "y");
const BARE_MESSAGE_RE = new RegExp(`#msg:(${MESSAGE_ID_RE_SOURCE})`, "y");
// Artifact references: `[label](#artifact:<id>)` or bare `#artifact:<id>`. The id
// is the artifact's stable identity; the renderer shows the artifact's CURRENT
// name, so renames never break or redirect existing references.
const ARTIFACT_LINK_RE = new RegExp(`\\[([^\\]\\n]+)\\]\\(#artifact:(${MESSAGE_ID_RE_SOURCE})\\)`, "y");
const ARTIFACT_URI_LINK_RE = new RegExp(`\\[([^\\]\\n]+)\\]\\(artifact:\\/\\/(${MESSAGE_ID_RE_SOURCE})\\)`, "iy");
const BARE_ARTIFACT_RE = new RegExp(`#artifact:(${MESSAGE_ID_RE_SOURCE})`, "y");
// Another chat: `[label](#chat:<conversationId>)`, never a bare id: "#chat:x"
// alone may be anything (a Matrix room, a part of an address). A label is often
// the chat's title, which may hold brackets of its own, or only a closing one.
// (Bounded, so a long line of brackets is not read to its end from each.)
const CHAT_LINK_RE_SOURCE = `\\[((?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\]|\\](?!\\()){1,300})\\]\\(#chat:(${MESSAGE_ID_RE_SOURCE})\\)`;
const CHAT_LINK_RE = new RegExp(CHAT_LINK_RE_SOURCE, "y");
const CHAT_LINKS_RE = new RegExp(CHAT_LINK_RE_SOURCE, "g");
const CHAT_LINKS_OR_CODE_RE = new RegExp(`${CHAT_LINK_RE_SOURCE}|\`[^\`]+\``, "g");
const MARKDOWN_EXTERNAL_LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s<>)]+)\)/iy;
const MARKDOWN_FILE_LINK_RE = /\[([^\]\n]+)\]\((<[^>\n]+>|[^)\s]+)\)/y;
// `![words](file name)`: a name may hold spaces and brackets that close. What
// stands on the web is a link as before: a paper loads nothing from there.
const PICTURE_RE = /!\[([^\]\n]*)\]\((?!\s*<?(?:[a-z][a-z0-9+.-]*:\/\/|data:|#))(<[^>\n]{1,1000}>|(?:[^()\n]|\([^()\n]*\)){1,1000})\)/iy;
/** The title markdown lets stand after the address. */
const PICTURE_TITLE_RE = /\s+(?:"[^"]*"|'[^']*')$/;
// It ends where a link with words begins.
const BARE_EXTERNAL_URL_RE = /https?:\/\/(?:(?!\[[^\]\n]+\]\((?:https?:\/\/|artifact:\/\/|#(?:msg|artifact|chat):))[^\s<>])+/iy;
// In a plain text it also ends at a link with words of any kind, before its words or after them, and where bold or code ends in a message.
const PLAIN_TEXT_URL_RE = /https?:\/\/(?:(?!\*\*|(?:\[[^\]\n]+)?\]\()[^\s<>`])+/iy;
const URL_START_RE = /https?:\/\//gi;
const FILE_LINE_SUFFIX_RE = /:(\d+)(?::(\d+))?$/;
const FILE_HASH_LINE_RE = /^#L?(\d+)(?:(?:C|:)(\d+))?(?:-L?\d+(?:(?:C|:)\d+)?)?$/i;
const INLINE_CODE_GLOB_RE = /[*?]/;
const INLINE_CODE_FILE_EXTENSIONS = new Set([
  "c",
  "cc",
  "cfg",
  "cjs",
  "cpp",
  "css",
  "cts",
  "dart",
  "ex",
  "exs",
  "go",
  "gradle",
  "h",
  "hpp",
  "html",
  "ini",
  "java",
  "js",
  "json",
  "jsx",
  "kt",
  "lock",
  "lua",
  "mjs",
  "md",
  "mts",
  "php",
  "proto",
  "py",
  "rb",
  "rs",
  "scala",
  "scss",
  "sh",
  "sql",
  "svelte",
  "swift",
  "tf",
  "toml",
  "ts",
  "tsx",
  "txt",
  "vue",
  "xml",
  "yaml",
  "yml"
]);
// Mirrors the backend handle charset in chat.ts (extractMentions), but only at a word
// boundary so email local-parts like `user@example.com` are not treated as mentions.
const MENTION_RE = /@([A-Za-z0-9][A-Za-z0-9_-]{0,31})/y;
const GOAL_COMMAND_RE = /\/goal(?=\s|$)/y;
// Only before what is a mark here, so `C:\new` stays as it is; of `\\*` the first backslash is the sign itself.
const ESCAPE_RE = /\\(?:[*`[\]#>-]|\\(?=\\*[*`[\]#>-]))/y;

export interface MarkdownInlineOptions {
  recognizedCommand?: "goal";
  /** `*words*` are emphasis (a paper, and all the phone reads); without it the stars stay as written. */
  emphasis?: boolean;
  /** A link to a file stays as written (the phone, which cannot open it). */
  keepsFileLinks?: boolean;
  /** `![words](file name)` is a picture (a paper); without it the sign and the link stay. */
  pictures?: boolean;
  /** A backslash before a mark takes its meaning away (a paper): `\*` is a star. */
  escapes?: boolean;
}

/** Where a node is written in its line; the nodes inside it have places of their own in the same line. */
export type PlacedInlineNode = MarkdownInlineNode & { at: number; end: number };

function isWordBoundary(previous: string): boolean {
  return previous === "" || !/[A-Za-z0-9_]/.test(previous);
}

function isCommandBoundary(previous: string): boolean {
  return previous === "" || /\s/.test(previous);
}

export function parseMarkdownInline(text: string, options: MarkdownInlineOptions = {}): MarkdownInlineNode[] {
  return mergeAdjacentTextNodes(inlineNodes(text, options));
}

/** The same with their places: words with a mark taken away in them are several nodes. */
export function placedInline(text: string, options: MarkdownInlineOptions): PlacedInlineNode[] {
  return inlineNodes(text, options, 0) as PlacedInlineNode[];
}

/** `place`: where `text` begins in its line, when places are asked for. */
function inlineNodes(text: string, options: MarkdownInlineOptions, place?: number): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  const nextTokenStart = tokenStartFinder(text, [
    ...(options.recognizedCommand === "goal" ? ["/goal"] : []), ...(options.emphasis ? ["*"] : []), ...(options.pictures ? ["!["] : []), ...(options.escapes ? ["\\"] : []), ...TOKEN_STARTS
  ]);
  let index = 0;
  const add = (node: MarkdownInlineNode, length: number): void => {
    nodes.push(place === undefined ? node : Object.assign(node, { at: place + index, end: place + index + length }));
    index += length;
  };
  const inside = (words: string, before: number): MarkdownInlineNode[] =>
    (place === undefined ? parseMarkdownInline(words, options) : inlineNodes(words, options, place + index + before));

  while (index < text.length) {
    if (options.escapes && text[index] === "\\") {
      // After a number that begins a line, a sign that would make it an item's.
      const isNumber = /[.)]/.test(text[index + 1] ?? "") && /^\s*\d+$/.test(text.slice(text.lastIndexOf("\n", index) + 1, index));
      if (isNumber || matchAt(ESCAPE_RE, text, index)) {
        add({ type: "text", text: text[index + 1]! }, 2);
        continue;
      }
    }

    if (text.startsWith("**", index)) {
      const end = boldEnd(text, index + 2, options);
      if (end > index + 2) {
        add({ type: "strong", children: inside(text.slice(index + 2, end), 2) }, end + 2 - index);
        continue;
      }
    }

    if (options.emphasis && text[index] === "*" && isWordBoundary(index > 0 ? text[index - 1] : "")) {
      const end = emphasisEnd(text, index + 1, options);
      if (end !== -1) {
        add({ type: "emphasis", children: inside(text.slice(index + 1, end), 1) }, end + 1 - index);
        continue;
      }
    }

    if (text[index] === "`") {
      const end = text.indexOf("`", index + 1);
      if (end > index + 1) {
        add({ type: "code", text: text.slice(index + 1, end) }, end + 1 - index);
        continue;
      }
    }

    if (
      text[index] === "/" &&
      options.recognizedCommand === "goal" &&
      isCommandBoundary(index > 0 ? text[index - 1] : "")
    ) {
      const command = matchAt(GOAL_COMMAND_RE, text, index);
      if (command) {
        add({ type: "command", command: "goal" }, command[0].length);
        continue;
      }
    }

    if (options.pictures && text[index] === "!") {
      const picture = matchAt(PICTURE_RE, text, index);
      const name = picture?.[2]!.trim().replace(PICTURE_TITLE_RE, "").replace(/^<(.*)>$/, "$1").trim();
      if (picture && name) {
        add({ type: "picture", name, label: picture[1]!.trim() }, picture[0].length);
        continue;
      }
    }

    if (text[index] === "[") {
      const link = matchAt(MESSAGE_LINK_RE, text, index);
      if (link) {
        add({ type: "messageLink", messageId: link[2], label: link[1] }, link[0].length);
        continue;
      }
      const linkWithWords = linkWithWordsAt(text, index);
      if (linkWithWords) {
        add(linkWithWords.link, linkWithWords.length);
        continue;
      }
      const chatLink = matchAt(CHAT_LINK_RE, text, index);
      if (chatLink) {
        add({ type: "chatLink", conversationId: chatLink[2], label: chatLink[1] }, chatLink[0].length);
        continue;
      }
      const fileLink = matchAt(MARKDOWN_FILE_LINK_RE, text, index);
      if (fileLink) {
        const target = parseFileLinkTarget(fileLink[2]);
        if (target) {
          if (options.keepsFileLinks) {
            nodes.push({ type: "text", text: "[" }, ...parseMarkdownInline(fileLink[1], options), { type: "text", text: `](${fileLink[2]})` });
            index += fileLink[0].length;
          } else add({ type: "fileLink", label: fileLink[1], ...target }, fileLink[0].length);
          continue;
        }
      }
    }

    if (text[index] === "@" && isWordBoundary(index > 0 ? text[index - 1] : "")) {
      const mention = matchAt(MENTION_RE, text, index);
      if (mention) {
        add({ type: "mention", handle: mention[1] }, mention[0].length);
        continue;
      }
    }

    if (text[index] === "#") {
      const bare = matchAt(BARE_MESSAGE_RE, text, index);
      if (bare) {
        add({ type: "messageLink", messageId: bare[1] }, bare[0].length);
        continue;
      }
      const bareArtifact = matchAt(BARE_ARTIFACT_RE, text, index);
      if (bareArtifact) {
        add({ type: "artifactLink", artifactId: bareArtifact[1] }, bareArtifact[0].length);
        continue;
      }
    }

    const bareExternal = matchAt(BARE_EXTERNAL_URL_RE, text, index);
    if (bareExternal) {
      const { url, suffix } = splitBareExternalUrl(bareExternal[0]);
      if (url) add({ type: "externalLink", url, label: url }, url.length);
      if (suffix) add({ type: "text", text: suffix }, suffix.length);
      continue;
    }

    const next = nextTokenStart(index + 1);
    add({ type: "text", text: text.slice(index, next) }, next - index);
  }

  return nodes;
}

/** Where bold that began before `from` ends, -1 for nowhere: not at a star whose meaning a backslash took away. */
function boldEnd(text: string, from: number, { escapes, emphasis }: MarkdownInlineOptions): number {
  let end = text.indexOf("**", from);
  while (escapes && end !== -1 && /(?:^|[^\\])(?:\\\\)*\\$/.test(text.slice(from, end))) end = text.indexOf("**", end + 1);
  // Of three stars the first ends the emphasis inside: `**a *b***`.
  return emphasis && end !== -1 && text[end + 2] === "*" && /\*[^\s*]/.test(text.slice(from, end)) ? end + 1 : end;
}

/** Where emphasis whose words begin at `from` ends, -1 for nowhere. Its stars stand at the words, not beside a space:
 *  `2 * 3 * 4` and `*.ts, *.js` are none. A star in code, or one whose meaning a backslash took away, ends nothing. */
function emphasisEnd(text: string, from: number, options: MarkdownInlineOptions): number {
  if (/^[\s*.]?$/.test(text.charAt(from))) return -1;
  let at = from;
  while (at < text.length) {
    if (text.startsWith("**", at)) {
      const end = boldEnd(text, at + 2, options);
      if (end <= at + 2) return -1;
      at = end + 2;
    } else if (text[at] === "*") {
      return /\s/.test(text[at - 1]!) || /[A-Za-z0-9_]/.test(text.charAt(at + 1)) ? -1 : at;
    } else if (options.escapes && text[at] === "\\") {
      at += 2;
    } else {
      const codeEnd = text[at] === "`" ? text.indexOf("`", at + 1) : -1;
      at = codeEnd > at + 1 ? codeEnd + 1 : at + 1;
    }
  }
  return -1;
}

/** A piece of a plain text (an Accord's subject): words as written, or a link. */
export type LinkedTextPiece = Extract<MarkdownInlineNode, { type: "text" | "artifactLink" | "externalLink" }>;

/** The link with words that stands at `index`, to a document or a web address, and how long it is written. */
function linkWithWordsAt(text: string, index: number): { link: LinkedTextPiece; length: number } | undefined {
  const artifact = matchAt(ARTIFACT_LINK_RE, text, index) ?? matchAt(ARTIFACT_URI_LINK_RE, text, index);
  if (artifact) return { link: { type: "artifactLink", artifactId: artifact[2], label: artifact[1] }, length: artifact[0].length };
  const external = matchAt(MARKDOWN_EXTERNAL_LINK_RE, text, index);
  return external ? { link: { type: "externalLink", url: external[2], label: external[1] }, length: external[0].length } : undefined;
}

/** A plain text cut at the documents and the web addresses it names, as a
 *  message links them; its other markdown is not read and stays as written.
 *  `asWritten`: only the web addresses are links, so all of the text is read
 *  as it goes (what she is asked to allow). */
export function linkedTextPieces(text: string, { asWritten = false }: { asWritten?: boolean } = {}): LinkedTextPiece[] {
  const pieces: LinkedTextPiece[] = [];
  const nextLinkStart = tokenStartFinder(text, ["[", "#artifact:"]);
  let index = 0;
  while (index < text.length) {
    const withWords = asWritten ? undefined : linkWithWordsAt(text, index);
    const artifact = asWritten ? undefined : matchAt(BARE_ARTIFACT_RE, text, index);
    const address = matchAt(PLAIN_TEXT_URL_RE, text, index);
    if (withWords) {
      pieces.push(withWords.link);
      index += withWords.length;
    } else if (artifact) {
      pieces.push({ type: "artifactLink", artifactId: artifact[1] });
      index += artifact[0].length;
    } else if (address) {
      const { url } = splitBareExternalUrl(address[0]);
      pieces.push({ type: "externalLink", url, label: url });
      index += url.length;
    } else {
      const next = nextLinkStart(index + 1);
      pieces.push({ type: "text", text: text.slice(index, next) });
      index = next;
    }
  }
  return mergeAdjacentTextNodes(pieces);
}

/** The same text in words alone: for a line that opens something itself, so there are no links in it. `names`: the papers' names now, by id. */
export function linkedTextWords(text: string, names: Readonly<Record<string, string>> = {}): string {
  return linkedTextPieces(text).map((piece) => (piece.type === "text" ? piece.text : (piece.type === "artifactLink" && names[piece.artifactId]) || (piece.label ?? "paper"))).join("");
}

/** What a line of markdown shows, as text: a link by its label, code and
 *  bold by their text (a checklist item's length, its box's label). */
export function markdownInlinePlainText(text: string, options?: MarkdownInlineOptions): string {
  return parseMarkdownInline(text, options).map(inlineNodeText).join("");
}

export function inlineNodeText(node: MarkdownInlineNode): string {
  switch (node.type) {
    case "text":
    case "code":
      return node.text;
    case "strong":
    case "emphasis":
      return node.children.map(inlineNodeText).join("");
    case "command":
      return `/${node.command}`;
    case "mention":
      return `@${node.handle}`;
    case "messageLink":
      return node.label ?? "↳ message";
    case "artifactLink":
      return node.label ?? "paper";
    case "chatLink":
    case "fileLink":
    case "externalLink":
      return node.label;
    case "picture":
      return node.label || node.name;
  }
}

/** A text with its references to chats as their words, where its markdown is
 *  not drawn (a preview's line): a chat's id says nothing there. */
export function withChatReferenceWords(text: string): string {
  return text.includes("](#chat:") ? text.replace(CHAT_LINKS_RE, "$1") : text;
}

/** A text cut at its references to chats, for one whose other markdown is not
 *  read (the phone's bold text). What is in backticks is an example. */
export function chatReferencePieces(text: string): Array<{ text: string; conversationId?: string }> {
  const pieces: Array<{ text: string; conversationId?: string }> = [];
  let from = 0;
  for (const match of text.matchAll(CHAT_LINKS_OR_CODE_RE)) {
    if (match[2] === undefined) continue;
    if (match.index > from) pieces.push({ text: text.slice(from, match.index) });
    pieces.push({ text: match[1]!, conversationId: match[2] });
    from = match.index + match[0].length;
  }
  if (from < text.length) pieces.push({ text: text.slice(from) });
  return pieces;
}

/** The marks that stay on a chip's line (a member's mention, a chat): the
 *  bracket or quote right before it, and what closes or ends the words right
 *  after it. A line may break beside a chip, and would leave them behind.
 *  A few of them: a long run (a row of dots) may break as any text. */
export function chipEdges(before: string, after: string): [opening: string, closing: string] {
  return [/[([{«“„"']{0,3}$/.exec(before)![0], /^[)\]}»”"'.,;:!?…]{0,3}/.exec(after)![0]];
}

/** The sticky `pattern` matched where the parse stands. */
function matchAt(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

// Where a token can start, but for a web address.
const TOKEN_STARTS = ["**", "`", "[", "#msg:", "#artifact:", "@"];

/**
 * Where the next of the `starts` or a web address begins, from a place that
 * only moves forward: each kind's next start is looked up again only once the
 * parse has passed it, so a long line is not searched to its end at every token.
 */
function tokenStartFinder(text: string, starts: readonly string[]): (from: number) => number {
  const urlFrom = (from: number): number => {
    URL_START_RE.lastIndex = from;
    return URL_START_RE.exec(text)?.index ?? -1;
  };
  const lookUps = [...starts.map((start) => (from: number) => text.indexOf(start, from)), urlFrom];
  // Per kind: the next start found, -1 when there is none, -2 before the first look.
  const found = lookUps.map(() => -2);
  return (from) => {
    let next = text.length;
    lookUps.forEach((lookUp, kind) => {
      if (found[kind] !== -1 && found[kind]! < from) found[kind] = lookUp(from);
      if (found[kind]! > -1 && found[kind]! < next) next = found[kind]!;
    });
    return next;
  };
}

export function parseFileLinkTarget(rawTarget: string): FileLinkTarget | undefined {
  const unwrapped = rawTarget.startsWith("<") && rawTarget.endsWith(">")
    ? rawTarget.slice(1, -1)
    : rawTarget;
  const target = unwrapped.trim();
  if (!target || /[\0\r\n\t]/.test(target) || target.startsWith("#") || /^https?:\/\//i.test(target) || /^mailto:/i.test(target)) {
    return undefined;
  }
  if (/^file:\/\//i.test(target)) {
    const parsedUri = parseFileUriTarget(target);
    return parsedUri && isPathLikeFileTarget(parsedUri.path) ? parsedUri : undefined;
  }
  const parsed = parseTargetWithLineSuffix(windowsPathWithSlashes(target));
  return parsed && isPathLikeFileTarget(parsed.path) ? parsed : undefined;
}

function parseFileUriTarget(target: string): FileLinkTarget | undefined {
  let url: URL;
  try { url = new URL(target); } catch { return undefined; }
  if (url.protocol !== "file:" || (url.hostname && url.hostname.toLowerCase() !== "localhost")) return undefined;
  let decoded: string;
  try { decoded = decodeURIComponent(url.pathname); } catch { return undefined; }
  if (/^\/[A-Za-z]:\//.test(decoded)) decoded = decoded.slice(1);
  if (!decoded || /[\0\r\n\t]/.test(decoded)) return undefined;
  const hashMatch = url.hash ? url.hash.match(FILE_HASH_LINE_RE) : null;
  if (!hashMatch) return parseTargetWithLineSuffix(decoded);
  const line = Number.parseInt(hashMatch[1], 10);
  const column = hashMatch[2] ? Number.parseInt(hashMatch[2], 10) : undefined;
  if (line < 1 || (column !== undefined && column < 1)) return undefined;
  return column !== undefined ? { path: decoded, line, column } : { path: decoded, line };
}

export function parseInlineCodeFileLinkTarget(rawTarget: string): FileLinkTarget | undefined {
  const target = windowsPathWithSlashes(rawTarget.trim());
  if (
    !target ||
    /[\0\r\n\t\s]/.test(target) ||
    target.includes("\\") ||
    INLINE_CODE_GLOB_RE.test(target) ||
    target.startsWith("#") ||
    /^https?:\/\//i.test(target) ||
    /^file:/i.test(target) ||
    /^mailto:/i.test(target)
  ) {
    return undefined;
  }

  const parsed = parseTargetWithLineSuffix(target);
  if (!parsed || !hasSlashPathSignal(parsed.path) || !hasInlineCodeFileExtension(parsed.path)) {
    return undefined;
  }

  return parsed;
}

function parseTargetWithLineSuffix(target: string): FileLinkTarget | undefined {
  let path = target;
  let line: number | undefined;
  let column: number | undefined;
  const suffix = path.match(FILE_LINE_SUFFIX_RE);
  if (suffix) {
    line = Number.parseInt(suffix[1], 10);
    column = suffix[2] ? Number.parseInt(suffix[2], 10) : undefined;
    path = path.slice(0, -suffix[0].length);
    if (line < 1 || (column !== undefined && column < 1)) {
      return undefined;
    }
  }

  if (!path) {
    return undefined;
  }

  const parsed: FileLinkTarget = { path };
  if (line !== undefined) {
    parsed.line = line;
  }
  if (column !== undefined) {
    parsed.column = column;
  }
  return parsed;
}

function isPathLikeFileTarget(target: string): boolean {
  if (!target || target.includes("\\")) {
    return false;
  }
  if (target.startsWith("/") || target.startsWith("./") || target.startsWith("../")) {
    return true;
  }
  if (target.includes("/")) {
    return true;
  }
  return /\.[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(target);
}

function hasSlashPathSignal(target: string): boolean {
  return target.startsWith("/") || target.startsWith("./") || target.startsWith("../") || target.includes("/");
}

function hasInlineCodeFileExtension(target: string): boolean {
  const basename = target.split("/").pop() ?? "";
  const dotIndex = basename.lastIndexOf(".");
  if (dotIndex < 1 || dotIndex === basename.length - 1) {
    return false;
  }
  return INLINE_CODE_FILE_EXTENSIONS.has(basename.slice(dotIndex + 1).toLowerCase());
}

function splitBareExternalUrl(value: string): { url: string; suffix: string } {
  let url = value;
  let suffix = "";
  while (url && shouldTrimBareExternalUrlSuffix(url)) {
    suffix = url[url.length - 1] + suffix;
    url = url.slice(0, -1);
  }
  return { url, suffix };
}

/** What closes or ends the words around an address, never the address itself, in any language: marks, quotes, markdown's stars and backticks. */
const AFTER_URL_RE = /[.,;:!?"'>*`…。，、；：！？\p{Pi}\p{Pf}]/u;
/** A closing one belongs to the address only when it opens there too: `Accord_(music)`. */
const BRACKETS = ["()", "[]", "{}", "（）", "「」", "『』", "【】", "《》", "〈〉"];

function shouldTrimBareExternalUrlSuffix(url: string): boolean {
  const last = url[url.length - 1]!;
  return AFTER_URL_RE.test(last)
    || BRACKETS.some(([open, close]) => last === close && countCharacter(url, close) > countCharacter(url, open!));
}

function countCharacter(value: string, character: string): number {
  let count = 0;
  for (const current of value) {
    if (current === character) {
      count += 1;
    }
  }
  return count;
}

function mergeAdjacentTextNodes<Node extends MarkdownInlineNode>(nodes: Node[]): Node[] {
  return nodes.reduce<Node[]>((merged, node) => {
    const previous = merged[merged.length - 1];
    if (previous?.type === "text" && node.type === "text") {
      previous.text += node.text;
      return merged;
    }
    merged.push(node);
    return merged;
  }, []);
}
