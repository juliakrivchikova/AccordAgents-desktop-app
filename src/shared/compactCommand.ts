import { withoutFencedCode } from "./codeFence";

/** The User's `/compact` as she typed it, outside fenced code: bare
 *  `/compact [instructions]`, or `@handle /compact [instructions]` naming the
 *  member to compact. One reading for the desktop's sendMessage, the
 *  server's turns and the phone, which addresses `@handle /compact` to that
 *  member as the desktop compacts it from any composer. */
export function compactCommandText(content: string): { handle?: string; instructions?: string } | undefined {
  const match = withoutFencedCode(content).trim().match(/^(?:@([A-Za-z0-9_-]{1,32})\s+)?\/compact(?:\s+([\s\S]+))?$/i);
  if (!match) return undefined;
  return { ...(match[1] ? { handle: match[1] } : {}), ...(match[2] ? { instructions: match[2] } : {}) };
}
