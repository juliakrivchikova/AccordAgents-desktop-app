import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A missed failure would acknowledge unsaved messages to another device. Only
 * an exceptional backlog over the in-memory limit needs temporary markers. */
export class FailedChatSaves {
  private readonly recent = new Set<string>();
  private directory?: string;
  private spills = 0;
  constructor(private readonly limit = 128) {}

  has(id: string): boolean {
    return this.recent.has(id) || Boolean(this.directory && existsSync(this.file(id)));
  }
  add(id: string): void {
    if (this.has(id)) return;
    this.recent.add(id);
    if (this.recent.size <= this.limit) return;
    const oldest = this.recent.values().next().value!;
    try {
      if (!this.directory) {
        this.directory = mkdtempSync(join(tmpdir(), "accord-save-errors-"));
        process.once("exit", this.cleanup);
      }
      writeFileSync(this.file(oldest), "", { mode: 0o600 });
      this.spills++;
      this.recent.delete(oldest);
    } catch { /* A full disk must never turn a failed save into success. */ }
  }
  delete(id: string): void {
    if (this.recent.delete(id) || !this.directory) return;
    const marker = this.file(id);
    if (existsSync(marker)) {
      rmSync(marker);
      if (--this.spills === 0) this.cleanup();
    }
  }
  private file(id: string): string {
    return join(this.directory!, createHash("sha256").update(id).digest("hex"));
  }
  private cleanup = (): void => {
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
    process.removeListener("exit", this.cleanup);
  };
}
