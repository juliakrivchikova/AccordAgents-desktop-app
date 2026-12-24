import { appendSessionsMentions, sessionsMemberChip, sessionsMentionPiecesOf } from "../sessions/sessionsCards.js";
import { sessionsStateState } from "../sessions/sessionsState.js";
import { artifactLinkElement } from "../chat/artifactView.js";
import { chatLinkElement, syncChatLinks } from "../chat/chatLinks.js";

// One test per kind of list item, used both to start a list and to end a
// paragraph: a line that ends a paragraph always starts another block, so the
// parse always moves on (as the desktop's markdownBlocks.ts). `s` lets an
// item hold a line separator.
const UNORDERED_ITEM_RE = /^\s*[-*]\s+(.+)$/s;
const ORDERED_ITEM_RE = /^\s*\d+[.)]\s+(.+)$/s;
// "# Title" to "### Title", as the desktop's HEADING_RE.
const HEADING_RE = /^(#{1,3})\s+(.+)$/s;
// A quoted line, "> text", as the desktop's QUOTE_LINE_RE.
const QUOTE_LINE_RE = /^ {0,3}> ?(.*)$/s;
// Quotes nested deeper stay as written, as on the desktop (MAX_QUOTE_DEPTH):
// each level reads its text again, so thousands of ">" would run out of stack.
const MAX_QUOTE_DEPTH = 16;

export function renderMessageContent(container, markdown) {
  container.textContent = "";
  container.classList.add("markdown-text");
  appendMarkdownBlocks(container, markdown);
}

function appendMarkdownBlocks(container, markdown, depth) {
  const quotes = (depth || 0) < MAX_QUOTE_DEPTH;
  // A lone carriage return ends a line too, as in CommonMark.
  const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    // A quote: its lines without their ">", drawn as blocks of their own
    // inside it (a list or code in a quote stays one).
    if (quotes && QUOTE_LINE_RE.test(line)) {
      const quoted = [];
      while (index < lines.length) {
        const match = lines[index].match(QUOTE_LINE_RE);
        if (match) {
          quoted.push(match[1]);
        } else if (continuesQuotedParagraph(quoted, lines, index)) {
          // A line without ">" goes on the quote's paragraph, as CommonMark's
          // lazy continuation (the desktop's continuesQuotedParagraph).
          quoted.push(lines[index]);
        } else {
          break;
        }
        index += 1;
      }
      const quote = document.createElement("blockquote");
      quote.className = "markdown-quote";
      appendMarkdownBlocks(quote, quoted.join("\n"), (depth || 0) + 1);
      container.append(quote);
      continue;
    }
    if (line.trim().startsWith("```")) {
      const language = line.trim().slice(3).trim();
      const codeLines = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      if (language) {
        code.dataset.language = language;
      }
      code.textContent = codeLines.join("\n");
      pre.append(code);
      container.append(pre);
      continue;
    }
    // A heading, drawn as the desktop draws one: every level an h4 (it never
    // competes with the page's own headings), its depth in aria-level.
    const heading = line.trim().match(HEADING_RE);
    if (heading) {
      const level = heading[1].length;
      const element = document.createElement("h4");
      element.className = "markdown-heading markdown-heading-" + level;
      element.setAttribute("aria-level", String(level + 3));
      appendInlineMarkdown(element, heading[2].trim());
      container.append(element);
      index += 1;
      continue;
    }
    // A table: a row of cells, a row of dashes under it, then its rows.
    if (isMarkdownTableStart(lines, index)) {
      const headers = parseMarkdownTableRow(lines[index]);
      const rows = [];
      index += 2;
      while (index < lines.length && isMarkdownTableRow(lines[index])) {
        rows.push(normalizeMarkdownTableRow(parseMarkdownTableRow(lines[index]), headers.length));
        index += 1;
      }
      container.append(markdownTable(headers, rows));
      continue;
    }
    const unordered = line.match(UNORDERED_ITEM_RE);
    if (unordered) {
      const list = document.createElement("ul");
      while (index < lines.length) {
        const item = lines[index].match(UNORDERED_ITEM_RE);
        if (!item) {
          break;
        }
        const li = document.createElement("li");
        appendInlineMarkdown(li, item[1]);
        list.append(li);
        index += 1;
      }
      container.append(list);
      continue;
    }
    const ordered = line.match(ORDERED_ITEM_RE);
    if (ordered) {
      const list = document.createElement("ol");
      while (index < lines.length) {
        const item = lines[index].match(ORDERED_ITEM_RE);
        if (!item) {
          break;
        }
        const li = document.createElement("li");
        appendInlineMarkdown(li, item[1]);
        list.append(li);
        index += 1;
      }
      container.append(list);
      continue;
    }
    // No other block starts here, so this line opens a paragraph that runs
    // until a blank line or the start of another block.
    const paragraphLines = [line];
    index += 1;
    while (index < lines.length && !endsParagraph(lines, index, quotes)) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    const paragraph = document.createElement("p");
    appendInlineMarkdown(paragraph, paragraphLines.join("\n"));
    container.append(paragraph);
  }
}

/** A blank line, or a line that starts a code block, quote, heading, table
 *  or list (the desktop's endsParagraph). */
function endsParagraph(lines, index, quotes) {
  const line = lines[index];
  const trimmed = line.trim();
  return !trimmed || trimmed.startsWith("```") || (quotes && QUOTE_LINE_RE.test(line)) || HEADING_RE.test(trimmed) ||
    isMarkdownTableStart(lines, index) || UNORDERED_ITEM_RE.test(line) || ORDERED_ITEM_RE.test(line);
}

/** Whether a line without ">" still belongs to the quote above it: the
 *  quote's last line is text (not a heading, a table row or code) and this
 *  line starts no block of its own. */
function continuesQuotedParagraph(quoted, lines, index) {
  const innermost = function (entry) { return entry.replace(/^(?: {0,3}> ?)+/, ""); };
  const last = innermost(quoted[quoted.length - 1] || "");
  if (!last.trim() || !lines[index].trim() || last.trim().startsWith("```")) return false;
  // Inside a quoted code block a line without ">" ends the quote.
  if (quoted.filter(function (entry) { return innermost(entry).trim().startsWith("```"); }).length % 2 === 1) return false;
  return !HEADING_RE.test(last.trim()) && !isMarkdownTableRow(last) && !endsParagraph(lines, index, true);
}

function markdownTable(headers, rows) {
  const wrap = document.createElement("div");
  wrap.className = "markdown-table-wrap";
  const table = document.createElement("table");
  table.className = "markdown-table";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  headers.forEach(function (header) {
    const cell = document.createElement("th");
    cell.scope = "col";
    appendInlineMarkdown(cell, tableCellText(header));
    headRow.append(cell);
  });
  head.append(headRow);
  const body = document.createElement("tbody");
  rows.forEach(function (row) {
    const tr = document.createElement("tr");
    headers.forEach(function (_, cellIndex) {
      const cell = document.createElement("td");
      appendInlineMarkdown(cell, tableCellText(row[cellIndex] || ""));
      tr.append(cell);
    });
    body.append(tr);
  });
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

/** A table cell's text with its "<br>" as a line break: a cell has no other
 *  way to hold one (GitHub draws it so). Inside code it stays as written. */
function tableCellText(text) {
  return text.split(/(`[^`]*`)/).map(function (part, index) {
    return index % 2 === 1 ? part : part.replace(/<br\s*\/?>/gi, "\n");
  }).join("");
}

function isMarkdownTableStart(lines, index) {
  if (index + 1 >= lines.length || !isMarkdownTableRow(lines[index])) {
    return false;
  }
  const headers = parseMarkdownTableRow(lines[index]);
  if (headers.length < 2) {
    return false;
  }
  const separator = parseMarkdownTableRow(lines[index + 1]);
  return separator.length === headers.length && separator.every(function (cell) { return /^:?-{3,}:?$/.test(cell.replace(/\s+/g, "")); });
}

function isMarkdownTableRow(line) {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && parseMarkdownTableRow(line).length > 1;
}

/** A row's cells: between its "|", an escaped "\|" kept in the cell. */
function parseMarkdownTableRow(line) {
  const trimmed = line.trim();
  const content = trimmed.startsWith("|") && trimmed.endsWith("|") ? trimmed.slice(1, -1) : trimmed;
  const cells = [];
  let current = "";
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (character === "\\" && content[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (character === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  cells.push(current.trim());
  return cells;
}

/** A row cut or padded to the header's number of cells. */
function normalizeMarkdownTableRow(row, columnCount) {
  if (row.length >= columnCount) {
    return row.slice(0, columnCount);
  }
  return row.concat(Array.from({ length: columnCount - row.length }, function () { return ""; }));
}

/** Inline markdown, one line at a time with a break between them, as the
 *  desktop reads it (renderInlineWithBreaks): bold, code or a link never
 *  runs across a line break. */
function appendInlineMarkdown(parent, text) {
  String(text || "").split("\n").forEach(function (line, index) {
    if (index > 0) {
      parent.append(document.createElement("br"));
    }
    appendInlineLine(parent, line);
  });
}

function appendInlineLine(parent, source) {
  const pattern = /(`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*([^*]+)\*|\[([^\]\n]+)\]\((?:#artifact:|artifact:\/\/)([A-Za-z0-9][\w-]*)\)|#artifact:([A-Za-z0-9][\w-]*)|\[((?:[^[\]\n]|\[[^[\]\n]*\]|\](?!\()){1,300})\]\(#chat:([A-Za-z0-9][\w-]*)\))/g;
  const last = parent.lastChild;
  let cursor = 0;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    appendPlainText(parent, source.slice(cursor, match.index));
    if (match[2] !== undefined) {
      // In the sessions view a member's handle in code is its chip, between
      // the code around it; the rest of the code stays as written (the
      // desktop's rule, sessionsMentionPieces).
      const pieces = sessionsMentionPiecesOf(match[2], sessionsStateState.sessionsMentionScope);
      if (!pieces.some(function (piece) { return piece.handle !== undefined; })) {
        const code = document.createElement("code");
        code.textContent = match[2];
        parent.append(code);
      } else {
        pieces.forEach(function (piece) {
          if (piece.handle !== undefined) {
            parent.append(sessionsMemberChip(piece.handle, sessionsStateState.sessionsMentionScope));
          } else if (piece.text.trim()) {
            const code = document.createElement("code");
            code.textContent = piece.text;
            parent.append(code);
          } else {
            parent.append(document.createTextNode(piece.text));
          }
        });
      }
    } else if (match[3] !== undefined) {
      const strong = document.createElement("strong");
      appendTextWithChats(strong, match[3]);
      parent.append(strong);
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const anchor = document.createElement("a");
      anchor.href = match[5];
      anchor.target = "_blank";
      anchor.rel = "noreferrer";
      appendPlainText(anchor, match[4]);
      parent.append(anchor);
    } else if (match[6] !== undefined) {
      const em = document.createElement("em");
      appendTextWithChats(em, match[6]);
      parent.append(em);
    } else if (match[10] !== undefined) {
      parent.append(chatLinkElement(match[11], match[10]));
    } else {
      parent.append(artifactLinkElement(match[8] || match[9], match[7]));
    }
    cursor = pattern.lastIndex;
  }
  appendPlainText(parent, source.slice(cursor));
  keepMarksWithChips(parent, last);
}

/** Bold or italic text, whose own tokens are not read, but for its references
 *  to other chats. */
function appendTextWithChats(parent, text) {
  const shared = text.indexOf("](#chat:") >= 0 ? self.AccordMobileShared : undefined;
  if (!shared || typeof shared.chatReferencePieces !== "function") {
    appendPlainText(parent, text);
  } else {
    shared.chatReferencePieces(text).forEach(function (piece) {
      if (piece.conversationId) parent.append(chatLinkElement(piece.conversationId, piece.text));
      else appendPlainText(parent, piece.text);
    });
  }
  keepMarksWithChips(parent);
}

/** A member's mention or a reference to a chat. */
function isChip(node) {
  return Boolean(node && node.classList) && (node.classList.contains("sessions-member-chip") || node.classList.contains("chat-link"));
}

/** The line of the chip at this end of a node ("firstChild", "lastChild"):
 *  the node itself, or the one at the end of bold text. */
function chipLineAt(node, end) {
  const line = /^(STRONG|EM)$/.test(node.tagName) ? node[end] : node;
  return line && line.className === "chat-chip-line" && isChip(line[end]) ? line : null;
}

/** The marks around a chip between these two nodes (the shared chipEdges). */
function marksBetween(before, after) {
  const shared = self.AccordMobileShared;
  const textOf = function (node) { return node && node.nodeType === 3 ? node.data : ""; };
  return shared && typeof shared.chipEdges === "function" ? shared.chipEdges(textOf(before), textOf(after)) : ["", ""];
}

/** Each chip after `last` in `parent` on one line with the marks around it
 *  (the desktop's renderAroundChips). */
function keepMarksWithChips(parent, last) {
  for (let node = last ? last.nextSibling : parent.firstChild; node; node = node.nextSibling) {
    if (isChip(node)) {
      const line = document.createElement("span");
      line.className = "chat-chip-line";
      node.before(line);
      line.append(node);
      node = line;
    }
    const opened = chipLineAt(node, "firstChild");
    const opening = opened ? marksBetween(node.previousSibling, null)[0] : "";
    const closed = chipLineAt(node, "lastChild");
    const closing = closed ? marksBetween(null, node.nextSibling)[1] : "";
    if (opening) {
      node.previousSibling.data = node.previousSibling.data.slice(0, -opening.length);
      opened.prepend(opening);
    }
    if (closing) {
      node.nextSibling.data = node.nextSibling.data.slice(closing.length);
      closed.append(closing);
    }
  }
}

/** What a member's message shows. The desktop hides the control blocks it
 *  turns into its own controls — the `User choice:` block that becomes the
 *  card below the message — and the phone shows the same message, so it
 *  applies the same rule, from the same shared module rather than a copy of
 *  its own. */
export function displayedMessageText(content, author) {
  const text = typeof content === "string" ? content : "";
  const shared = self.AccordMobileShared;
  // The desktop applies this to a member's message only: what the User typed
  // is her own words, even when a line of it happens to start "User choice:".
  // The page elements she picked for it are its chips (media/attachments.js).
  if (author !== undefined && author !== "agent") {
    return author === "you" && shared && typeof shared.splitPickedElements === "function" ? shared.splitPickedElements(text).text : text;
  }
  return shared && typeof shared.stripChatControlBlocks === "function"
    ? shared.stripChatControlBlocks(text)
    : text;
}

export function renderMessageContentIfChanged(container, markdown, author) {
  // Compared before the rule runs: reconciling every row on every redraw
  // must not re-strip every message of a long chat to find nothing changed.
  const raw = String(markdown || "");
  // The sessions view draws mentions as its members' chips: a change of
  // who they are (a task's title) draws the text again.
  const rawKey = sessionsStateState.sessionsMentionScope ? raw + "\u0000" + sessionsStateState.sessionsMentionScope.key : raw;
  if (container.dataset.markdownRaw === rawKey) {
    return;
  }
  let source = displayedMessageText(raw, author);
  // A message that is nothing but the block it asked its question with: the
  // card carries the question, and an empty bubble with a timestamp says
  // nothing about what happened. Only when a question was in fact asked —
  // a message that was nothing but "Participant requests: none." asked
  // nothing, and said so wrongly.
  if (!source.trim() && /^\s*user choice\s*:/im.test(raw)) {
    source = "Asked you a question.";
  }
  container.dataset.markdownRaw = rawKey;
  const sourceKey = sessionsStateState.sessionsMentionScope ? source + "\u0000" + sessionsStateState.sessionsMentionScope.key : source;
  if (container.dataset.markdownSource === sourceKey) {
    return;
  }
  renderMessageContent(container, source);
  syncChatLinks(container);
  container.dataset.markdownSource = sourceKey;
}

function appendPlainText(parent, text) {
  const parts = String(text || "").split("\n");
  const scope = sessionsStateState.sessionsMentionScope;
  parts.forEach(function (part, index) {
    if (index > 0) {
      parent.append(document.createElement("br"));
    }
    if (part && scope && part.indexOf("@") >= 0) {
      appendSessionsMentions(parent, part, scope);
    } else if (part) {
      parent.append(document.createTextNode(part));
    }
  });
}
