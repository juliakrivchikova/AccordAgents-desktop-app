// Line-based unified diff between two artifact versions, for the main process
// (service/tool responses) and the renderer.

import { commonRuns } from "./commonRuns";

const DEFAULT_CONTEXT_LINES = 3;

interface DiffOp {
  kind: "same" | "del" | "add";
  line: string;
}

export function unifiedLineDiff(
  before: string,
  after: string,
  options: { context?: number; fromLabel?: string; toLabel?: string } = {}
): string {
  const context = Math.max(0, options.context ?? DEFAULT_CONTEXT_LINES);
  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);
  const header = [
    `--- ${options.fromLabel ?? "before"}`,
    `+++ ${options.toLabel ?? "after"}`
  ];
  if (before === after) {
    return [...header, "(no changes)"].join("\n");
  }
  const ops = diffOps(beforeLines, afterLines);
  const hunks = buildHunks(ops, context);
  return [...header, ...hunks].join("\n");
}

function splitLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  return text.replace(/\r\n/g, "\n").split("\n");
}

function diffOps(before: string[], after: string[]): DiffOp[] {
  const ops: DiffOp[] = [];
  let [i, j] = [0, 0];
  const upTo = (endBefore: number, endAfter: number): void => {
    for (; i < endBefore; i += 1) ops.push({ kind: "del", line: before[i] });
    for (; j < endAfter; j += 1) ops.push({ kind: "add", line: after[j] });
  };
  for (const run of commonRuns(before, after)) {
    upTo(run.before, run.after);
    for (const end = i + run.length; i < end; i += 1, j += 1) ops.push({ kind: "same", line: before[i] });
  }
  upTo(before.length, after.length);
  return ops;
}

function buildHunks(ops: DiffOp[], context: number): string[] {
  const changed = ops.map((op) => op.kind !== "same");
  const include = new Array<boolean>(ops.length).fill(false);
  for (let index = 0; index < ops.length; index += 1) {
    if (!changed[index]) {
      continue;
    }
    const from = Math.max(0, index - context);
    const to = Math.min(ops.length - 1, index + context);
    for (let mark = from; mark <= to; mark += 1) {
      include[mark] = true;
    }
  }
  const lines: string[] = [];
  let index = 0;
  let beforeLine = 1;
  let afterLine = 1;
  while (index < ops.length) {
    if (!include[index]) {
      if (ops[index].kind !== "add") {
        beforeLine += 1;
      }
      if (ops[index].kind !== "del") {
        afterLine += 1;
      }
      index += 1;
      continue;
    }
    const hunkStart = index;
    let end = index;
    while (end < ops.length && include[end]) {
      end += 1;
    }
    const hunkOps = ops.slice(hunkStart, end);
    const beforeCount = hunkOps.filter((op) => op.kind !== "add").length;
    const afterCount = hunkOps.filter((op) => op.kind !== "del").length;
    lines.push(`@@ -${beforeCount === 0 ? beforeLine - 1 : beforeLine},${beforeCount} +${afterCount === 0 ? afterLine - 1 : afterLine},${afterCount} @@`);
    for (const op of hunkOps) {
      if (op.kind === "same") {
        lines.push(` ${op.line}`);
        beforeLine += 1;
        afterLine += 1;
      } else if (op.kind === "del") {
        lines.push(`-${op.line}`);
        beforeLine += 1;
      } else {
        lines.push(`+${op.line}`);
        afterLine += 1;
      }
    }
    index = end;
  }
  return lines;
}
