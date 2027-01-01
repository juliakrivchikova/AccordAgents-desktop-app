import type { ChatCodexApprovalOption } from "../../../shared/types";
import { CODEX_MCP_REQUEST_METHOD } from "../../../shared/codexApproval";
import { APP_MCP_SERVER } from "../cliToolActivity";
import { MAX_DISPLAY_ITEMS, MAX_DISPLAY_PATH, MAX_DISPLAY_TEXT } from "./constants";
import { displayString, redactApprovalText } from "./display";
import { optionalNullableString, record, requiredRecord, requiredString } from "./fields";
import { commonV2Fields, prepared } from "./preparedApproval";
import type { PreparedCodexApproval } from "./types";

/**
 * Codex asks to run a tool of an MCP server with the same request a server
 * asks the User something with (`mcpServer/elicitation/request`): a form with
 * no fields, marked by Codex as the approval of a tool call. The rest that
 * method carries (a server's own form, a link it wants opened, a plain
 * confirmation, a plugin suggestion) is not a permission and is refused.
 */
export function isCodexMcpToolApproval(params: unknown): boolean {
  const request = record(params);
  return request?.mode === "form" &&
    record(request._meta)?.codex_approval_kind === "mcp_tool_call" &&
    Object.keys(record(record(request.requestedSchema)?.properties) ?? {}).length === 0;
}

/** The turn is Codex's own guess and may be missing; there is no item id. */
export function validateMcpToolApprovalParams(params: Record<string, unknown>): void {
  requiredString(params.threadId, "threadId");
  optionalNullableString(params.turnId, "turnId");
  requiredString(params.serverName, "serverName");
  requiredString(params.message, "message");
  if (!isCodexMcpToolApproval(params)) throw new Error("The request does not ask to run an MCP tool.");
}

/** Its choices, words and answers are Codex's CLI's own (its
 *  mcp_server_elicitation.rs, 0.177.4). */
export function prepareMcpToolApproval(requestId: string | number, value: unknown): PreparedCodexApproval {
  const params = requiredRecord(value, `${CODEX_MCP_REQUEST_METHOD} params`);
  validateMcpToolApprovalParams(params);
  const meta = record(params._meta) ?? {};
  const remembers = (scope: string): boolean => Array.isArray(meta.persist) ? meta.persist.includes(scope) : meta.persist === scope;
  const choice = (option: ChatCodexApprovalOption, scope?: string): { option: ChatCodexApprovalOption; response: unknown } =>
    ({ option, response: { action: "accept", content: null, _meta: scope ? { persist: scope } : null } });
  const responses = [
    choice({ id: "accept", label: "Allow", detail: "Run the tool and continue", outcome: "approve" }),
    ...(remembers("session")
      ? [choice({ id: "acceptForSession", label: "Allow for this session", detail: "Run the tool and remember this choice for this session", outcome: "approve" }, "session")]
      : []),
    // Codex saves it with the server's entry in its config.toml. The app's own
    // server has none (the app gives it as Codex starts), so there Codex would
    // only remember it for the session.
    ...(remembers("always") && params.serverName !== APP_MCP_SERVER
      ? [choice({ id: "acceptAlways", label: "Always allow", detail: "Run the tool and remember this choice for future tool calls", outcome: "approve" }, "always")]
      : []),
    { option: { id: "cancel", label: "Cancel", detail: "Cancel this tool call", outcome: "cancel" } satisfies ChatCodexApprovalOption, response: mcpToolCallCancelled("user") }
  ];
  return prepared({
    kind: "codexApproval",
    method: CODEX_MCP_REQUEST_METHOD,
    requestId,
    ...commonV2Fields(params),
    action: "mcpToolCall",
    title: displayString(params.message, MAX_DISPLAY_TEXT),
    // A ChatGPT connector's tools come from one server of Codex's own.
    mcpServer: displayString(meta.connector_name, MAX_DISPLAY_PATH) ?? displayString(params.serverName, MAX_DISPLAY_PATH),
    mcpToolName: displayString(meta.tool_name, MAX_DISPLAY_PATH),
    mcpArguments: toolArguments(meta),
    options: responses.map((item) => item.option)
  }, responses);
}

/** Codex tells its model who cancelled the call; its turn goes on. */
export function mcpToolCallCancelled(by: "user" | "interrupted"): unknown {
  return { action: "cancel", content: null, _meta: { codex_approval_cancellation_reason: by } };
}

/** `name: value`, a line each, as the CLI's prompt lists them; a value's own
 *  further lines are indented, so none of them reads as another argument. */
function toolArguments(meta: Record<string, unknown>): string | undefined {
  const listed = (Array.isArray(meta.tool_params_display) ? meta.tool_params_display : []).flatMap((item): Array<[string, unknown]> => {
    const param = record(item);
    const names = [param?.display_name, param?.name].filter((name): name is string => typeof name === "string" && Boolean(name.trim()));
    // Either of its names may tell a secret.
    return names.length > 0 ? [[names[0], names.reduce((value, name) => maskSecret(name, value), param?.value)]] : [];
  });
  // A list that names nothing is no list, as for the CLI.
  const shown = listed.length > 0 ? listed : Object.entries(record(meta.tool_params) ?? {}).sort(([left], [right]) => left.localeCompare(right));
  if (shown.length === 0) return undefined;
  const kept = shown.slice(0, MAX_DISPLAY_ITEMS);
  // One long text must not push the others off the card.
  const valueChars = Math.floor(MAX_DISPLAY_TEXT / kept.length);
  const lines = kept.map(([name, value]) => {
    const safe = maskSecret(name, value);
    const text = (typeof safe === "string" ? safe : JSON.stringify(safe, maskSecret) ?? "").slice(0, MAX_ARGUMENT_READ);
    return cut(redactApprovalText(`${cut(name.replace(/\s+/g, " ").trim(), MAX_ARGUMENT_NAME)}: ${text}`), valueChars + MAX_ARGUMENT_NAME)
      .replace(/\r\n?|\n/g, "\n  ");
  });
  return [...lines, ...(shown.length > kept.length ? ["…"] : [])].join("\n");
}

const MAX_ARGUMENT_NAME = 80;
/** How much of a value is looked at: a file's content may be megabytes. */
const MAX_ARGUMENT_READ = 20_000;

const SECRET_NAME = /(?:^|[\s_-])(?:(?:auth)?token|passwords?|passwd|passphrase|secrets?|credentials?|authorization|cookie|(?:api|access|private|secret)[\s_-]?key)$/i;

/** A secret's value is masked whole: redactApprovalText, made for commands,
 *  knows it only up to its first space and only under some names. */
function maskSecret(name: string, value: unknown): unknown {
  return value !== null && value !== undefined && value !== "" && SECRET_NAME.test(name.replace(/([a-z\d])([A-Z])/g, "$1_$2").trim()) ? "••••" : value;
}

function cut(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}
