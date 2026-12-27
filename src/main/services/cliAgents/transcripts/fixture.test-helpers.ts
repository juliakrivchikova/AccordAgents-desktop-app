import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SessionSnapshotPart } from "../../../../shared/types";

/** The step-0 probes: docs/design/provider-switch/probes, its fixture.json the session every adapter is checked with. */
export const PROBES = path.resolve("docs/design/provider-switch/probes");

export type FixturePart = { type: "text" | "image"; text?: string; mimeType?: string; path?: string; sha256?: string };

export interface FixtureItem {
  type: "message" | "reasoning" | "tool_call" | "tool_result";
  role?: "user" | "assistant";
  parts?: FixturePart[];
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  callId?: string;
  isError?: boolean;
  content?: FixturePart[];
}

export async function fixtureItems(): Promise<FixtureItem[]> {
  return (JSON.parse(await readFile(path.join(PROBES, "fixture.json"), "utf8")) as { items: FixtureItem[] }).items;
}

/** A part of the fixture as the snapshot has it: a picture read from its file, checked against its hash. */
export async function fixturePart(part: FixturePart): Promise<SessionSnapshotPart> {
  if (part.type === "text") return { type: "text", text: part.text ?? "" };
  const data = await readFile(path.join(PROBES, part.path ?? ""));
  assert.equal(createHash("sha256").update(data).digest("hex"), part.sha256);
  return { type: "image", mimeType: part.mimeType ?? "", dataBase64: data.toString("base64") };
}
