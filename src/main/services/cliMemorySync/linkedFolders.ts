import { realpath, stat } from "node:fs/promises";
import { sqlString as quote } from "../storage/database/sqlText";
import type { Database } from "../cliMemorySync";

/**
 * The `memory` folders that are links and that the User allowed in Settings →
 * Memory: each link with the real folder it led to when she allowed it, so a
 * link an agent points elsewhere is not allowed any more. Kept in this
 * device's own database, not in the settings: those travel to the cloud
 * machines (MachineSnapshot), where the User allowed nothing.
 */
export class AllowedMemoryLinks {
  private loaded?: Promise<Map<string, string>>;

  constructor(private readonly database: () => Database) {}

  /** The real folder a link was allowed with; undefined when it was not. */
  async targetOf(link: string): Promise<string | undefined> {
    return (await this.load()).get(link);
  }

  async set(link: string, target: string | undefined): Promise<void> {
    const allowed = await this.load();
    if (target === undefined) {
      await this.database().runSql(`delete from cli_memory_allowed_links where link_path = ${quote(link)};`);
      allowed.delete(link);
      return;
    }
    await this.database().runSql(`insert or replace into cli_memory_allowed_links(link_path, target_path) values (${quote(link)}, ${quote(target)});`);
    allowed.set(link, target);
  }

  private load(): Promise<Map<string, string>> {
    this.loaded ??= this.read().catch((error: unknown) => {
      this.loaded = undefined;
      throw error;
    });
    return this.loaded;
  }

  private async read(): Promise<Map<string, string>> {
    await this.database().runSql(`
      create table if not exists cli_memory_allowed_links (
        link_path text primary key,
        target_path text not null
      );
    `);
    const rows = await this.database().queryJson<{ link: string; target: string }>("select link_path as link, target_path as target from cli_memory_allowed_links;");
    return new Map(rows.map((row) => [row.link, row.target]));
  }
}

/** The real folder a link leads to, every link on the way resolved;
 *  undefined when it leads nowhere or to a file. */
export async function linkedFolderTarget(link: string): Promise<string | undefined> {
  const target = await realpath(link).catch(() => undefined);
  if (target === undefined) return undefined;
  return (await stat(target).catch(() => undefined))?.isDirectory() ? target : undefined;
}
