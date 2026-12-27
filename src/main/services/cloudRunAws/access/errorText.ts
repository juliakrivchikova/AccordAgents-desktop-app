export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The first line of a failure, as one sentence of reasonable length. */
export function plainReason(reason: string): string {
  const line = reason.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
  const short = line.length > 200 ? `${line.slice(0, 197)}…` : line;
  return !short || /[.!?…]$/.test(short) ? short : `${short}.`;
}
