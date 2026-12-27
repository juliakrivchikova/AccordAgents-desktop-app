// Comparison helpers: an exported history against a captured request `input`.
import crypto from "node:crypto";

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : canonical(value)).digest("hex");
}

function describe(item) {
  if (!item) return "(none)";
  return `${item.type}${item.role ? `:${item.role}` : ""}${item.name ? `:${item.name}` : ""}`;
}

// Is `exported` exactly the first exported.length items of `input`?
export function prefixMatch(exported, input) {
  for (let index = 0; index < exported.length; index += 1) {
    if (canonical(exported[index]) !== canonical(input[index])) {
      const a = exported[index] ?? {};
      const b = input[index] ?? {};
      const differingKeys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => canonical(a[key]) !== canonical(b[key]));
      return { match: false, at: index, exported: describe(exported[index]), request: describe(input[index]), differingKeys };
    }
  }
  return {
    match: true,
    exportedCount: exported.length,
    requestCount: input.length,
    appendedInRequest: input.slice(exported.length).map(describe),
    exportedSha256: sha256(exported),
    requestPrefixSha256: sha256(input.slice(0, exported.length))
  };
}

export function markerCounts(value, markers) {
  const text = JSON.stringify(value);
  return Object.fromEntries(markers.map((marker) => [marker, text.split(marker).length - 1]));
}

export function typeSummary(items) {
  return items.map(describe);
}

// What Codex adds to an injected item when it stores it: its own `id` and
// `internal_chat_message_metadata_passthrough` (turn id). Everything else must be untouched.
export function withoutCodexAdded(items) {
  return items.map((item) => {
    const { id: _id, internal_chat_message_metadata_passthrough: _meta, ...rest } = item;
    return rest;
  });
}

// What Codex 0.177.4 changes between the stored history and the request for a
// Responses Lite model (codex-rs/core/src/client_common.rs normalize_image_detail):
// `detail` on input images is dropped.
export function asSent(items) {
  return JSON.parse(JSON.stringify(items), (key, value) => {
    if (value && typeof value === "object" && value.type === "input_image" && "detail" in value) {
      const { detail: _detail, ...rest } = value;
      return rest;
    }
    return value;
  });
}
