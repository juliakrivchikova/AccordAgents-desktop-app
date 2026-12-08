import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Windows starts a program with at most 32,767 characters of command line,
 * and a member's instructions alone can pass that (a main session's were
 * 33,672 in 1.11.18, so no Claude Code member started). There they go in a
 * file that Claude Code reads with its own `--append-system-prompt-file`.
 * Elsewhere they stay on the command line unless one argument could pass
 * Linux's 128 KiB for it (MAX_ARG_STRLEN; a cloud machine's members): a
 * long role with the list of memory notes (up to 32 KB) and the notes
 * loaded in full (33 KB with their headings) can.
 */
export function claudeInstructionsGoInFile(instructions: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" || Buffer.byteLength(instructions) > CLAUDE_INSTRUCTIONS_ARGUMENT_MAX_BYTES;
}

/** Under Linux's 128 KiB for one argument, with room to spare. */
const CLAUDE_INSTRUCTIONS_ARGUMENT_MAX_BYTES = 96 * 1024;

export interface ClaudeInstructionsFile {
  path: string;
  /** Deletes the file; safe to call more than once. */
  remove: () => Promise<void>;
}

/** The instructions of one launch, kept until its process has ended: the
 *  CLI may read them again later (a compaction renders its system prompt
 *  from the launch's text). */
export async function writeClaudeInstructionsFile(instructions: string): Promise<ClaudeInstructionsFile> {
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-claude-"));
  const file = path.join(dir, "instructions.md");
  try {
    await writeFile(file, instructions, "utf8");
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { path: file, remove: () => rm(dir, { recursive: true, force: true }) };
}
