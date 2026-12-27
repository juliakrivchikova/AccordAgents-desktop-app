import { MEMORY_PROJECT_MAX_CHARS, memoryProjectName, memoryProjectsNamed, type MemoryError } from "../shared/memory";

/** At most this many of the User's projects are named when a member names
 *  one she does not have. */
const PROJECTS_LISTED = 40;

/**
 * One of the User's projects a member names (`project`): the folders of her
 * chats on this server, by a folder's name (any case) or its path. Its path,
 * or what to tell the member; `purpose` says what the name is for ("the
 * note concerns", "to search"), and `none` what there is not when she has
 * no project at all.
 */
export async function projectNamed(query: <T>(sql: string) => Promise<T[]>, asked: unknown, purpose: string, none: string): Promise<string | MemoryError> {
  if (typeof asked !== "string" || !asked.trim() || asked.length > MEMORY_PROJECT_MAX_CHARS || asked.includes("\u0000")) {
    return { code: "invalid_request", message: "project is the folder name or path of one of the User's projects." };
  }
  const rows = await query<{ path: string }>(`select distinct repo_path as path from conversations
    where kind = 'chat' and repo_path is not null and trim(repo_path) <> '';`);
  const projects = [...new Map(rows.filter((row) => typeof row.path === "string").map((row) => [row.path.trim().replace(/[\\/]+$/, ""), row.path])).values()]
    .sort((left, right) => memoryProjectName(left).localeCompare(memoryProjectName(right)) || left.localeCompare(right));
  const named = memoryProjectsNamed(asked, projects);
  if (named.length === 1) return named[0]!;
  const listed = (list: string[]) => `${list.slice(0, PROJECTS_LISTED).map((path) => `${memoryProjectName(path)} (${path})`).join(", ")}${list.length > PROJECTS_LISTED ? ` and ${list.length - PROJECTS_LISTED} more` : ""}`;
  if (named.length > 1) {
    return { code: "invalid_request", message: `Several of the User's projects are called "${memoryProjectName(asked)}": ${listed(named)}. Name the one ${purpose} by its path.` };
  }
  return {
    code: "invalid_request",
    message: projects.length
      ? `The User has no project "${asked.trim().slice(0, 200)}" (a folder of her chats). Her projects: ${listed(projects)}. Name the one ${purpose} by its folder name or path.`
      : `The User has no chats in a project folder yet, so there is no project ${none}.`
  };
}

/**
 * What a search names with `project`: undefined when it names none (the
 * searching chat's own project, as before); `{}` for the chats and notes
 * with no project (`project` ""); else one of the User's projects (the
 * User, 2026-12-20: any member searches and reads any project's chats and
 * notes when it names the project).
 */
export async function searchedProject(query: <T>(sql: string) => Promise<T[]>, asked: unknown): Promise<{ path?: string } | undefined | MemoryError> {
  if (asked === undefined) return undefined;
  if (typeof asked === "string" && !asked.trim()) return {};
  const path = await projectNamed(query, asked, "to search", "to search");

  return typeof path === "string" ? { path } : path;
}
