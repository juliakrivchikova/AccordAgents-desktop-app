import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChatParticipant } from "../../shared/types";
import {
  isUnknownMemoryAction,
  MEMORY_SKILLS_KNOWN_MAX,
  type MemoryResult,
  type MemoryShownNote,
  type MemorySkillNote,
  type MemorySkillsValue
} from "../../shared/memory";
import { hasConfiguredHostPlatform, userDataPath } from "../platform";
import type { MemoryServerAccess, MemoryToolActor } from "./memoryTools";

/**
 * A member's skills that come from members' memory (the User, 2026-12-08):
 * every runbook with a description it sees; and the app's own skills for
 * members only, on how to keep them and how papers work (the User,
 * 2027-01-01). Kept by the app in a folder of its own data per member of a chat,
 * never in the User's project or a CLI's own folders, rebuilt from the
 * User's server as each turn starts, and deleted with the chat. Each CLI
 * takes the folder its own way for its session only: Claude Code and Grok as
 * a plugin (`--plugin-dir`), Codex as an extra skills root
 * (`skills/extraRoots/set`), Antigravity as a folder of its workspace
 * (`--add-dir`, skills in `.agents/skills`).
 */

/** The plugin's name, so Claude Code and Grok list `accordagents:<skill>`. */
const PLUGIN_NAME = "accordagents";
/** Skills shipped with the app that only its members need (`delivery: member`
 *  in their front matter): how to keep members' memory, and how papers work. */
const MEMBER_APP_SKILLS = ["memory", "papers"] as const;
/** Written once the folder holds what the server gave: the member's list of
 *  notes then leaves its runbooks out. */
const SYNCED_MARK = ".synced";
/** How long a turn waits for the runbooks before it starts with the ones the
 *  folder has. */
export const MEMBER_SKILLS_TIMEOUT_MS = 4_000;
/** How long turns stop waiting for them after the server did not answer in
 *  that time (its late answer still fills the folder, for the next turn). */
const MEMBER_SKILLS_SLOW_MS = 60_000;

/** How many times each member's folder changed in this run of the app: a
 *  live Claude Code or Grok process that read it before loads it again
 *  before its next turn (WarmAgents.loadPlugins); Codex and Antigravity see
 *  a change by themselves. */
const generations = new Map<string, number>();

/** The member's folder as its CLI has to read it now (MemberSkills.sync). */
export function memberSkillsGeneration(launchDir: string): number {
  return generations.get(launchDir) ?? 0;
}

/** Members whose CLI process refused the folder (a Codex older than its extra
 *  skill roots, 2026-05): their runbooks stay lines of the notes list. */
const refused = new Set<string>();

/** Whether the member's CLI took the folder as it launched. */
export function memberSkillsTaken(launchDir: string, taken: boolean): void {
  if (taken) refused.delete(launchDir);
  else refused.add(launchDir);
}

/** Every member's folder of a chat (deleted with the chat). */
export function memberSkillsChatRoot(conversationId: string): string {
  // As chatUserDataPath, without the chat's modules (the CLIs' launch code reads these paths).
  const root = hasConfiguredHostPlatform() ? userDataPath() : path.join(tmpdir(), `accordagents-tests-${process.pid}`);
  return path.join(root, "member-skills", conversationId);
}

/** The folder a member's CLI is given: a plugin for Claude Code and Grok, a
 *  workspace folder for Antigravity; Codex takes its `skills` folder. */
export function memberSkillsLaunchDir(conversationId: string, participantId: string): string {
  return path.join(memberSkillsChatRoot(conversationId), participantId, PLUGIN_NAME);
}

/** Where the skills themselves are, as the member's CLI looks for them. */
export function memberSkillsFolder(launchDir: string, kind: ChatParticipant["kind"]): string {
  return kind === "gemini-cli" ? path.join(launchDir, ".agents", "skills") : path.join(launchDir, "skills");
}

/** A runbook's skill name: its title's words (a-z, 0-9) and the start of its
 *  id, so two runbooks never share one; at most 64 characters, as the CLIs
 *  take names. */
export function runbookSkillName(note: Pick<MemorySkillNote, "id" | "title">): string {
  const id = note.id.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 8);
  const words = note.title.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const head = `runbook-${words}`.slice(0, 64 - id.length - 1).replace(/-+$/g, "");
  return `${head}-${id}`;
}

/** Any member can write a runbook, and Claude Code runs a skill's
 *  `` !`command` `` and ```` ```! ```` blocks as the skill loads, on the
 *  machine of the member that calls it, unasked in a bypass session. It
 *  fills `$ARGUMENTS` and the like in first, with nothing when the skill is
 *  called without arguments, so `` !$ARGUMENTS`command` `` runs too. A space
 *  keeps every `!` apart from a backtick and from a `$` placeholder next to
 *  it, so no command forms whatever is filled in. */
function inertSkillShell(text: string): string {
  return text.replace(/!(?=[`$])/g, "! ").replace(/(`|\$[^\s`!]+)!/g, "$1 !");
}

/** A runbook as its member's CLI reads it: the description in the front
 *  matter (JSON's quoting is YAML's too; Claude Code ends the front matter at
 *  the first `---`, even inside a line, so the description escapes its
 *  dashes), then who wrote it and how to change it, all of it inert. */
export function runbookSkillText(note: MemorySkillNote & { body: string }): string {
  const content = [
    `# ${note.title.replace(/\s+/g, " ").trim()}`,
    "",
    `A runbook from members' memory (note ${note.id}, version ${note.version}, by @${note.author}${note.updatedBy !== note.author ? `, last changed by @${note.updatedBy}` : ""}): members wrote it for each other. Follow it; when a step turns out wrong, missing or stale, fix the runbook at once with app_memory_write (noteId ${note.id}). This file is a copy the app writes from memory: an edit here is lost.`,
    "",
    note.body.trim(),
    ""
  ].join("\n");
  return [
    "---",
    `name: ${runbookSkillName(note)}`,
    `description: ${JSON.stringify(note.description).replace(/---/g, "--\\u002d")}`,
    "---",
    "",
    inertSkillShell(content)
  ].join("\n");
}

export class MemberSkills {
  /** Runbook bodies this device has, by note and version: a body travels
   *  once. The most recently given last; at most MEMORY_SKILLS_KNOWN_MAX. */
  private readonly bodies = new Map<string, { version: number; body: string }>();
  /** One sync of a folder at a time: a turn that comes while one runs waits for that one. */
  private readonly running = new Map<string, Promise<boolean>>();
  /** Until when turns do not wait for the server (MEMBER_SKILLS_SLOW_MS). */
  private slowUntil = 0;
  private readonly appSkillTexts = new Map<string, string>();

  constructor(private readonly deps: {
    /** The app's own skills (appSkillsSourceRoot). */
    sourceRoot: () => string | undefined;
    log?: (event: string, payload: Record<string, unknown>) => void;
  }) {}

  /** Whether the member's folder holds what the server gave once: its list
   *  then leaves the runbooks out (they are its skills). */
  async ready(actor: MemoryToolActor): Promise<boolean> {
    const launchDir = memberSkillsLaunchDir(actor.conversationId, actor.participantId);
    return !refused.has(launchDir) && exists(path.join(launchDir, SYNCED_MARK));
  }

  /** The member's folder made as the server has its runbooks now, for its
   *  CLI's kind; true once it holds them and its CLI takes it (on failure it
   *  keeps what it had, so a turn never starts with fewer skills than the
   *  last). The turn waits for it at most `timeoutMs`, and not at all while
   *  the server is slow to answer: an answer that comes later still fills
   *  the folder, which its CLI reads before its next turn. */
  sync(access: MemoryServerAccess | undefined, actor: MemoryToolActor, kind: ChatParticipant["kind"], ownCliMemory: readonly string[] = [],
    timeoutMs = MEMBER_SKILLS_TIMEOUT_MS): Promise<boolean> {
    const launchDir = memberSkillsLaunchDir(actor.conversationId, actor.participantId);
    let work = this.running.get(launchDir);
    if (!work) {
      const started = this.syncNow(access, actor, kind, ownCliMemory, launchDir);
      this.running.set(launchDir, started);
      void started.finally(() => { if (this.running.get(launchDir) === started) this.running.delete(launchDir); });
      work = started;
    }
    const wait = Date.now() < this.slowUntil ? 0 : timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        if (wait > 0) {
          this.slowUntil = Date.now() + MEMBER_SKILLS_SLOW_MS;
          this.deps.log?.("member-skills.late", { conversationId: actor.conversationId, participantId: actor.participantId, waitedMs: wait });
        }
        resolve(false);
      }, wait);
    });
    return Promise.race([work, late]).finally(() => { if (timer) clearTimeout(timer); }).then((synced) => synced && !refused.has(launchDir));
  }

  private async syncNow(access: MemoryServerAccess | undefined, actor: MemoryToolActor, kind: ChatParticipant["kind"], ownCliMemory: readonly string[],
    launchDir: string): Promise<boolean> {
    const folder = memberSkillsFolder(launchDir, kind);
    let changed = false;
    const write = async (written: Promise<boolean>) => { if (await written) changed = true; };
    try {
      // Always there, so its CLI launches with it even before the server answers.
      await mkdir(folder, { recursive: true });
      await write(this.writeManifest(launchDir));
      for (const name of MEMBER_APP_SKILLS) await write(this.writeSkill(folder, name, await this.appSkill(name)));
      if (!access) return false;
      const asked = Date.now();
      const result = await this.ask(access, actor, ownCliMemory);
      // Answered in time again: turns wait for it again.
      if (Date.now() - asked <= MEMBER_SKILLS_TIMEOUT_MS) this.slowUntil = 0;
      if (!result.ok) {
        if (isUnknownMemoryAction(result)) {
          // A server older than this app keeps no descriptions: no runbook is
          // a skill (one from a newer server it replaced neither), and the
          // member's list has them all.
          await write(keepOnly(folder, new Set(MEMBER_APP_SKILLS)));
          await rm(path.join(launchDir, SYNCED_MARK), { force: true });
        } else {
          this.deps.log?.("member-skills.unanswered", { conversationId: actor.conversationId, participantId: actor.participantId, error: result.error.message });
        }
        return false;
      }
      // The skills to keep, with the text to write (none: as the folder has it).
      const wanted = new Map<string, string | undefined>(MEMBER_APP_SKILLS.map((name) => [name, undefined]));
      for (const skill of result.value.skills) {
        if (!skill.description) continue;
        const known = this.remember(skill);
        if (known !== undefined) {
          wanted.set(runbookSkillName(skill), runbookSkillText({ ...skill, body: known }));
        } else {
          // A body the server did not send because this device had it, then
          // lost or replaced it meanwhile: the folder keeps this runbook as
          // it has it, and the next sync asks for its body.
          this.bodies.delete(skill.id);
          wanted.set(runbookSkillName(skill), undefined);
        }
      }
      for (const [name, text] of wanted) await write(this.writeSkill(folder, name, text));
      // Runbooks no longer seen (archived, changed into an article, moved away).
      await write(keepOnly(folder, new Set(wanted.keys())));
      await writeFile(path.join(launchDir, SYNCED_MARK), new Date().toISOString());
      return true;
    } catch (error) {
      this.deps.log?.("member-skills.failed", { conversationId: actor.conversationId, participantId: actor.participantId, error: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      if (changed) generations.set(launchDir, memberSkillsGeneration(launchDir) + 1);
    }
  }

  /** The runbook's body at the version given, kept as the most recently
   *  given; undefined when this device does not have it. */
  private remember(skill: MemorySkillNote): string | undefined {
    const known = skill.body !== undefined ? { version: skill.version, body: skill.body } : this.bodies.get(skill.id);
    if (!known || known.version !== skill.version) return undefined;
    this.bodies.delete(skill.id);
    this.bodies.set(skill.id, known);
    for (const id of this.bodies.keys()) {
      if (this.bodies.size <= MEMORY_SKILLS_KNOWN_MAX) break;
      this.bodies.delete(id);
    }
    return known.body;
  }

  /** The server's answer, however long it takes (the hub client's own limit
   *  ends a request that never gets one): the turn stopped waiting for it in sync. */
  private async ask(access: MemoryServerAccess, actor: MemoryToolActor, ownCliMemory: readonly string[]): Promise<MemoryResult<MemorySkillsValue>> {
    const known: MemoryShownNote[] = [...this.bodies].map(([id, { version }]) => ({ id, version }));
    return access.memory<MemorySkillsValue>({
      action: "skills", conversationId: actor.conversationId, participantId: actor.participantId,
      ...(known.length ? { known } : {}), ...(ownCliMemory.length ? { ownCliMemory: [...ownCliMemory] } : {})
    }).catch((error: unknown) => ({
      ok: false as const, error: { code: "server_unavailable" as const, message: error instanceof Error ? error.message : String(error) }
    }));
  }

  /** Claude Code names a plugin's skills by the plugin's name. */
  private writeManifest(launchDir: string): Promise<boolean> {
    return writeIfChanged(path.join(launchDir, ".claude-plugin", "plugin.json"), `${JSON.stringify({
      name: PLUGIN_NAME,
      description: "Skills of AccordAgents' members: how papers work, runbooks members keep for each other, and how to keep them."
    }, null, 2)}\n`);
  }

  private async writeSkill(folder: string, name: string, text: string | undefined): Promise<boolean> {
    return text ? writeIfChanged(path.join(folder, name, "SKILL.md"), text) : false;
  }

  /** A skill as the app ships it, its front matter's `visibility` and
   *  `delivery` (an app skill's) left out; read again until it was read once. */
  private async appSkill(name: string): Promise<string | undefined> {
    const kept = this.appSkillTexts.get(name);
    if (kept !== undefined) return kept;
    const root = this.deps.sourceRoot();
    if (!root) return undefined;
    const file = await readFile(path.join(root, name, "SKILL.md"), "utf8").catch(() => undefined);
    const text = file?.replace(/^visibility:.*\n/m, "").replace(/^delivery:.*\n/m, "");
    if (text !== undefined) this.appSkillTexts.set(name, text);
    return text;
  }
}

/** The skills folder without the skills not named; whether one was there. */
async function keepOnly(folder: string, names: ReadonlySet<string>): Promise<boolean> {
  let removed = false;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || names.has(entry.name)) continue;
    await rm(path.join(folder, entry.name), { recursive: true, force: true });
    removed = true;
  }
  return removed;
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** Written whole or not at all (a CLI reading it meanwhile sees the old or
 *  the new text), and only when it changed: a CLI watching the folder is not
 *  told of a change that is none. Whether it changed. */
async function writeIfChanged(file: string, text: string): Promise<boolean> {
  if (await readFile(file, "utf8").then((current) => current === text, () => false)) return false;
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, text);
  await rename(temporary, file);
  return true;
}
