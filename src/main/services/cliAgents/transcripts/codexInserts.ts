import type { SessionInsertKind, SessionSnapshotItem, SessionSnapshotPart } from "../../../../shared/types";
import { asRecord } from "../runs/records";
import type { JsonRecord } from "./codexRollout";
import { movedMark } from "./uncarried";

/**
 * Codex's own inserts (decisions-for-review.md items 22 and 26): items only
 * Codex's backend reads. Left out, or as text when the User chose so: what
 * Codex's record keeps of them, marked where it is less than its model got
 * (a web search's results are never kept; a subagent's message is often
 * encrypted past its header). A tool search goes as the names of the tools
 * it loaded, as Claude Code's loaded tools do.
 */
export interface CodexInsert {
  kind: SessionInsertKind;
  /** Counted once per item; a tool search's call is not, its output counts the tools by name. */
  counted: boolean;
  names?: string[];
  /** As text it goes word for word. */
  exact: boolean;
  items: SessionSnapshotItem[];
}

const NOT_WORD_FOR_WORD = movedMark("Codex");
const WEB_SEARCH_TOOL = "web_search";
const TOOL_SEARCH_TOOL = "tool_search";
const INSERT_TYPES = new Set(["agent_message", "tool_search_call", "tool_search_output", "web_search_call"]);

export function isCodexInsert(type: string): boolean {
  return INSERT_TYPES.has(type);
}

/** The insert an item is, with its text; undefined when its record is not in the form known here. */
export function codexInsertOf(item: JsonRecord, index: number): CodexInsert | undefined {
  switch (item.type) {
    case "web_search_call":
      return webSearch(item, index);
    case "tool_search_call":
      return toolSearchCall(item);
    case "tool_search_output":
      return toolSearchOutput(item);
    case "agent_message":
      return agentMessage(item);
    default:
      return undefined;
  }
}

function text(value: string): SessionSnapshotPart {
  return { type: "text", text: value };
}

/** What the model asked the web for: a search, a page opened, a word looked for in it. */
function webSearch(item: JsonRecord, index: number): CodexInsert {
  const id = typeof item.id === "string" && item.id ? item.id : `web_search_${index}`;
  const action = asRecord(item.action);
  return {
    kind: "web-search",
    counted: true,
    exact: false,
    items: [
      { type: "tool_call", id, name: WEB_SEARCH_TOOL, arguments: JSON.stringify(action ?? {}) },
      { type: "tool_result", callId: id, content: [text(`${NOT_WORD_FOR_WORD} ${webSearchWords(action)} Codex did not keep what it returned.`)] }
    ]
  };
}

function webSearchWords(action: JsonRecord | undefined): string {
  const queries = Array.isArray(action?.queries) ? action.queries.filter((query): query is string => typeof query === "string" && query.length > 0) : [];
  const query = typeof action?.query === "string" && action.query ? action.query : undefined;
  const url = typeof action?.url === "string" && action.url ? action.url : undefined;
  switch (action?.type) {
    case "search":
      return queries.length > 1 ? `Searched the web for: ${queries.join("; ")}.` : query ? `Searched the web for: ${query}.` : "Searched the web.";
    case "open_page":
      return url ? `Opened ${url}.` : "Opened a page.";
    case "find_in_page":
      return `Looked for ${typeof action.pattern === "string" ? JSON.stringify(action.pattern) : "a word"} in ${url ?? "a page"}.`;
    default:
      return "Searched the web.";
  }
}

function toolSearchCall(item: JsonRecord): CodexInsert | undefined {
  const id = typeof item.call_id === "string" && item.call_id ? item.call_id : undefined;
  if (!id) return undefined;
  const written = typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {});
  return { kind: "loaded-tool", counted: false, exact: true, items: [{ type: "tool_call", id, name: TOOL_SEARCH_TOOL, arguments: written }] };
}

/** The tools a tool search loaded, by name: no other provider loads Codex's tools. */
function toolSearchOutput(item: JsonRecord): CodexInsert | undefined {
  const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : undefined;
  if (!callId) return undefined;
  const names = (Array.isArray(item.tools) ? item.tools : []).flatMap((value) => {
    const tool = asRecord(value);
    if (!tool || typeof tool.name !== "string") return [];
    const inner = Array.isArray(tool.tools) ? tool.tools.flatMap((child) => {
      const name = asRecord(child)?.name;
      return typeof name === "string" ? [`${tool.name as string}.${name}`] : [];
    }) : [];
    return tool.type === "namespace" ? inner : [tool.name];
  });
  const listed = names.length > 0 ? `Tools it loaded (names only): ${names.join(", ")}.` : "It loaded no tools.";
  return { kind: "loaded-tool", counted: true, names, exact: true, items: [{ type: "tool_result", callId, content: [text(listed)] }] };
}

/** A message between Codex's agents, as its record keeps it: the part Codex encrypted is not here. */
function agentMessage(item: JsonRecord): CodexInsert | undefined {
  if (!Array.isArray(item.content)) return undefined;
  const words: string[] = [];
  let encrypted = false;
  for (const value of item.content) {
    const part = asRecord(value);
    if (part?.type === "input_text" && typeof part.text === "string") words.push(part.text);
    else if (part?.type === "encrypted_content") encrypted = true;
    else return undefined;
  }
  const from = typeof item.author === "string" ? item.author : "a Codex agent";
  const to = typeof item.recipient === "string" ? item.recipient : "another";
  const head = `[A message between Codex's agents, from ${from} to ${to}]`;
  const tail = encrypted ? `\n${NOT_WORD_FOR_WORD} Codex encrypted the rest of this message; it is not here.` : "";
  return { kind: "agent-message", counted: true, exact: !encrypted, items: [{ type: "message", role: "user", parts: [text(`${head}\n${words.join("\n")}${tail}`)] }] };
}
