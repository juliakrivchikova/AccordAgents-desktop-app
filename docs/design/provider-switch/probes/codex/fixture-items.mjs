// The fixture (../fixture.json) as raw Responses items for `thread/inject_items`.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { FIXTURE_DIR } from "./harness.mjs";

export const FIXTURE = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "fixture.json"), "utf8"));
export const FIXTURE_MARKERS = [...new Set(JSON.stringify(FIXTURE).match(/M-[A-Z]+-\d-[A-Z0-9]{4}/g))];

export function imageDataUrl(part) {
  const bytes = fs.readFileSync(path.join(FIXTURE_DIR, part.path));
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  if (digest !== part.sha256) throw new Error(`fixture image sha256 ${digest} does not match ${part.sha256}`);
  return `data:${part.mimeType};base64,${bytes.toString("base64")}`;
}

// reasoning: "plaintext" (another provider's reasoning, no encrypted_content),
// "summary" (the same text as a reasoning summary), or "drop".
export function fixtureResponseItems({ reasoning = "plaintext", errorAsText = false } = {}) {
  const items = [];
  for (const item of FIXTURE.items) {
    switch (item.type) {
      case "message":
        items.push({
          type: "message",
          role: item.role,
          content: item.parts.map((part) => {
            if (part.type === "image") return { type: "input_image", image_url: imageDataUrl(part) };
            return { type: item.role === "assistant" ? "output_text" : "input_text", text: part.text };
          })
        });
        break;
      case "reasoning":
        if (reasoning === "plaintext") items.push({ type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: item.text }], encrypted_content: null });
        if (reasoning === "summary") items.push({ type: "reasoning", summary: [{ type: "summary_text", text: item.text }], encrypted_content: null });
        break;
      case "tool_call":
        items.push({ type: "function_call", name: item.name, arguments: JSON.stringify(item.arguments), call_id: item.id });
        break;
      case "tool_result": {
        const text = item.content.map((part) => part.text).join("\n");
        items.push({ type: "function_call_output", call_id: item.callId, output: item.isError && errorAsText ? `Error: ${text}` : text });
        break;
      }
      default:
        throw new Error(`unknown fixture item ${item.type}`);
    }
  }
  return items;
}
