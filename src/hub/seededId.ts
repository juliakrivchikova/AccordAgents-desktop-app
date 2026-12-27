import { createHash } from "node:crypto";

/** An id made of its seed, a UUID: what the server writes again after its
 *  first writing was cut short (a notice, a chat it starts) keeps its id, so
 *  it is never there twice. */
export function seededId(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
