import { sessionsCompactDuration } from "./mainSessionView";
import type { TaskBoard, TaskField, TaskFieldValue, TaskLive, TaskSummary } from "./tasks";

/**
 * How a task reads in a list (the chat's side panel, the board's cards):
 * its status in words and the colour they take (mockups v5, the User's
 * concept 2026-12-01 and 2026-12-02): purple only while its agent's turn
 * works on it now, yellow while it waits for her answer, amber when its
 * background work stopped without finishing, the neutral "background" while
 * only its CLI's background tasks run, the rest grey. The column says where
 * the work stands; nothing here contradicts it.
 */
export type TaskStatusTone = "run" | "wait" | "stopped" | "background" | "quiet";

export interface TaskStatusView {
  tone: TaskStatusTone;
  /** The status word(s): coloured by the tone. */
  label: string;
  /** What follows it, grey: how long, since when, or what the agent does now. */
  detail?: string;
}

/** The side panel lists a chat's tasks: a running one says its column (the
 *  panel has no columns); the board's card says "Running" (its column is
 *  where it stands). */
export type TaskStatusPlace = "panel" | "board";

const DAY_MS = 86_400_000;

const HOUR_MS = 3_600_000;

/** How long, as the side panel's rows say it ("5m", "2h"), then in days ("3d"):
 *  whole hours and days (mockup v5: "2h", "6d"). */
export function taskAge(ms: number): string {
  if (ms >= DAY_MS) return `${Math.floor(ms / DAY_MS)}d`;
  return ms >= HOUR_MS ? `${Math.floor(ms / HOUR_MS)}h` : sessionsCompactDuration(ms);
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** A day as closed tasks say it: "Today", "Yesterday", a weekday within the
 *  week ("Fri"), else the date ("Nov 22"); the year when it is not this one. */
export function taskDayLabel(iso: string, nowMs: number): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const now = new Date(nowMs);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return at.toLocaleDateString("en-US", { weekday: "short" });
  return at.toLocaleDateString("en-US", at.getFullYear() === now.getFullYear()
    ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** A field's value on a card's chip: story points with their unit, "1 pt",
 *  "8 pts" (mockup v5, 03), any other field as it is. */
export function taskFieldChipText(field: Pick<TaskField, "name">, value: TaskFieldValue): string {
  const text = String(value).trim();
  const points = /^(story\s+)?points?$/i.test(field.name.trim());
  if (!points || !/^\d+(\.\d+)?$/.test(text)) return text;
  return `${text} ${Number(text) === 1 ? "pt" : "pts"}`;
}

/** What a task's link points at, short, after its label (mockup v5, 02 and
 *  04): a GitHub repository and branch ("AccordAgents · nora/fix"), or the
 *  repository of a pull request or issue; "Jira" or "Linear" for an issue
 *  there; a Sentry issue's id; else its host and path. */
export function taskLinkPlace(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol === "mailto:") return parsed.pathname;
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const parts = parsed.pathname.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  if (host === "github.com" && parts.length >= 2) {
    const repo = parts[1]!;
    if (parts[2] === "tree" && parts.length > 3) return `${repo} · ${parts.slice(3).join("/")}`;
    if (parts[2] === "commit" && parts[3]) return `${repo} · ${parts[3].slice(0, 7)}`;
    return repo;
  }
  if (host.endsWith(".atlassian.net") && parts[0] === "browse") return "Jira";
  if (host === "linear.app" && parts[1] === "issue") return "Linear";
  if (host.endsWith("sentry.io") && parts[0] === "issues" && parts[1]) return parts[1];
  if (host.endsWith("sentry.io") && parts[0] === "organizations" && parts[2] === "issues" && parts[3]) return parts[3];
  return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
}

/** "since 14:05" today, else "since yesterday", "since Fri", "since Nov 22". */
function sinceLabel(iso: string, nowMs: number): string {
  const day = taskDayLabel(iso, nowMs);
  if (day === "Today") return `since ${new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  return day ? `since ${day === "Yesterday" ? "yesterday" : day}` : "";
}

function elapsed(iso: string | undefined, nowMs: number): string | undefined {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? taskAge(Math.max(0, nowMs - at)) : undefined;
}

/** "1 background task", "2 background tasks" (Claude Code's own words). */
export function taskBackgroundLabel(count: number): string {
  return count === 1 ? "1 background task" : `${count} background tasks`;
}

/** A task's status line. `live` is how its assignee is doing (the chat as
 *  this window has it when the chat is open, else as the server has it). */
export function taskStatus(
  task: Pick<TaskSummary, "labels" | "assignee" | "columnAt" | "progress"> & Partial<Pick<TaskSummary, "column" | "columnNote">>,
  live: TaskLive | undefined,
  nowMs: number,
  place: TaskStatusPlace
): TaskStatusView {
  const kind = task.labels.columnKind;
  const column = task.labels.column ?? "";
  if (kind === "done") return { tone: "quiet", label: column, detail: taskDayLabel(task.columnAt, nowMs) };
  if (task.assignee && live?.state === "archived") return { tone: "quiet", label: "Chat archived" };
  if (task.assignee && live?.state === "removed") return { tone: "quiet", label: "Assignee removed" };
  if (task.assignee && live?.state === "waiting") return { tone: "wait", label: "Waits for your answer", ...withDetail(elapsed(live.since, nowMs)) };
  // Its background work went away without finishing (a quit, a crash, a
  // kill): she sees it in any column, nothing is woken (the User, 2026-12-02).
  if (task.assignee && live?.state === "background-stopped") {
    return { tone: "stopped", label: "Background stopped", ...withDetail(elapsed(live.since, nowMs)) };
  }
  if (task.assignee && live?.state === "running") {
    // Its turn and, beside it, its CLI's background tasks ("Running · step ·
    // 2 background tasks").
    const background = live.backgroundTasks ? taskBackgroundLabel(live.backgroundTasks) : undefined;
    const detail = [live.step ?? task.progress?.current, background].filter(Boolean).join(" · ");
    return { tone: "run", label: place === "panel" ? column : "Running", ...withDetail(detail) };
  }
  // Its turn ended waiting on members it asked (it moves the task to Blocked).
  if (task.assignee && live?.waitsFor?.length) {
    const waits = `Waits for ${live.waitsFor.map((handle) => `@${handle}`).join(", ")}`;
    return place === "panel" ? { tone: "quiet", label: column, detail: waits } : { tone: "quiet", label: waits };
  }
  // Only background tasks of its CLI run on it, no turn (the User,
  // 2026-12-02), in any column: a task parked in the project's own "Auto
  // review" column with a watcher in the background says so.
  if (task.assignee && live?.state === "background" && live.backgroundTasks) {
    return { tone: "background", label: "Background", detail: live.backgroundTasks === 1 ? "1 task" : `${live.backgroundTasks} tasks` };
  }
  if (kind === "backlog") return { tone: "quiet", label: place === "panel" ? column : "Not started" };
  if (!task.assignee) return { tone: "quiet", label: place === "panel" ? column : "No assignee" };
  // Moved by the app, its assignee unable to: why ("Stopped by you",
  // "Usage limit until 15:00", "CLI error", "Interrupted"), since when.
  if (task.columnNote) {
    const age = elapsed(task.columnAt, nowMs);
    return place === "panel" ? { tone: "quiet", label: column, detail: task.columnNote } : { tone: "quiet", label: task.columnNote, ...withDetail(age) };
  }
  // Paused: how long it has waited there (mockup v5, "Paused 6d").
  if (kind === "paused" && place === "board") {
    const paused = elapsed(task.columnAt, nowMs);
    return { tone: "quiet", label: paused ? `Paused ${paused}` : "Paused" };
  }
  const since = sinceLabel(task.columnAt, nowMs);
  return place === "panel"
    ? { tone: "quiet", label: column, ...withDetail(since) }
    : { tone: "quiet", label: since ? since[0].toUpperCase() + since.slice(1) : column };
}

function withDetail(detail: string | undefined): { detail?: string } {
  const text = detail?.trim();
  return text ? { detail: text } : {};
}

/** What needs her first: a wait for her answer, background work that stopped. */
const TONE_ORDER: Record<TaskStatusTone, number> = { wait: 0, stopped: 0, run: 1, background: 2, quiet: 3 };

/** A chat's tasks as its side panel lists them: the open ones (waiting for
 *  her first, then those at work, then by the board's column order, the
 *  latest changed first) and the closed ones (done columns), newest first. */
export function chatTaskGroups<T extends Pick<TaskSummary, "id" | "column" | "updatedAt" | "columnAt" | "labels">>(
  tasks: readonly T[],
  board: Pick<TaskBoard, "columns">,
  tone: (task: T) => TaskStatusTone
): { open: T[]; closed: T[] } {
  const place = new Map(board.columns.map((column, index) => [column.id, index]));
  const open = tasks.filter((task) => task.labels.columnKind !== "done");
  const closed = tasks.filter((task) => task.labels.columnKind === "done");
  const tones = new Map(open.map((task) => [task.id, TONE_ORDER[tone(task)]]));
  open.sort((left, right) =>
    (tones.get(left.id) ?? 3) - (tones.get(right.id) ?? 3)
    || (place.get(left.column) ?? 99) - (place.get(right.column) ?? 99)
    || right.updatedAt.localeCompare(left.updatedAt));
  closed.sort((left, right) => right.columnAt.localeCompare(left.columnAt));
  return { open, closed };
}

/** A task's comments on its card and row: "1 comment", "3 comments". */
export function commentsLabel(count: number): string {
  return `${count} ${count === 1 ? "comment" : "comments"}`;
}
