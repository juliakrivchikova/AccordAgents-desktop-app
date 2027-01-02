import { sessionsCompactDuration } from "./mainSessionView";
import { decisionsNeeded } from "./artifacts";
import { openTaskCards, type TaskCard } from "./taskCards";
import { boardNameText, type TaskBoard, type TaskField, type TaskFieldValue, type TaskLive, type TaskMember, type TaskSummary } from "./tasks";
import { type AppText, appSentence } from "./i18n/appText";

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
  /** The status word(s): coloured by the tone, unless a state follows. */
  label: string;
  /** In the side panel, after the column (label, then grey): what its
   *  assignee's session does on it, coloured by the tone. */
  state?: string;
  /** What follows it, grey: how long, since when, or what the agent does now. */
  detail?: string;
  /** On the board, waiting for an answer: the question, and how many more. */
  question?: string;
  /** Waiting for answers, its assignee does what the ones given unblocked. */
  working?: true;
}

/** The side panel lists a chat's tasks: each line says the task's column
 *  (the panel has no columns), then its assignee's session state as a field
 *  of its own (the User, 2026-12-03: "Running is the assignee's status,
 *  another field: In progress | Running, In progress | 2 background
 *  tasks"); the board's card says the session state alone (its column is
 *  where it stands). */
export type TaskStatusPlace = "panel" | "board";

const DAY_MS = 86_400_000;

const HOUR_MS = 3_600_000;

/** How long, as the side panel's rows say it ("5m", "2h"), then in days ("3d"):
 *  whole hours and days (mockup v5: "2h", "6d"). */
export function taskAge(ms: number): AppText {
  if (ms >= DAY_MS) return appSentence(`${Math.floor(ms / DAY_MS)}d`);
  return ms >= HOUR_MS ? appSentence(`${Math.floor(ms / HOUR_MS)}h`) : sessionsCompactDuration(ms);
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** A day as closed tasks say it: "Today", "Yesterday", a weekday within the
 *  week ("Fri"), else the date ("Nov 22"); the year when it is not this one. */
export function taskDayLabel(iso: string, nowMs: number): AppText {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const now = new Date(nowMs);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return appSentence(at.toLocaleDateString("en-US", { weekday: "short" }));
  return appSentence(at.toLocaleDateString("en-US", at.getFullYear() === now.getFullYear()
    ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" }));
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
function sinceLabel(iso: string, nowMs: number, since: "since" | "Since" = "since"): AppText {
  const day = taskDayLabel(iso, nowMs);
  if (day === "Today") return appSentence(`${since} ${new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`);
  return day ? appSentence(`${since} ${day === "Yesterday" ? "yesterday" : day}`) : "";
}

function elapsed(iso: string | undefined, nowMs: number): AppText | undefined {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? taskAge(Math.max(0, nowMs - at)) : undefined;
}

/** "1 background task", "2 background tasks" (Claude Code's own words). */
export function taskBackgroundLabel(count: number): AppText {
  return appSentence(count === 1 ? "1 background task" : `${count} background tasks`);
}

/** Puts the app's own words of a status in a language. A column's name, a
 *  step, a question and a member's reason beside them are not the app's. */
export type SayTaskText = (text: AppText) => string;
const inEnglish: SayTaskText = (text) => text;

/** Why the app moved a task (src/hub/taskTurnEnds.ts, taskChats.ts); a reason a member wrote is its own words. */
const APP_COLUMN_NOTE = /^(Stopped by you|Interrupted|CLI error|Chat archived|Waits for answer|Usage limit( until .+| · resets in .+)?|Assignee @\S+ removed from the chat)$/;

export function taskNoteText(note: string, say: SayTaskText): string {
  return APP_COLUMN_NOTE.test(note) ? say(appSentence(note)) : note;
}

/** A task's status line. `live` is how its assignee is doing (the chat as
 *  this window has it when the chat is open, else as the server has it). */
export function taskStatus(
  task: Pick<TaskSummary, "labels" | "assignee" | "columnAt" | "progress"> & Partial<Pick<TaskSummary, "column" | "columnNote" | "cards">>,
  live: TaskLive | undefined,
  nowMs: number,
  place: TaskStatusPlace,
  say: SayTaskText = inEnglish
): TaskStatusView {
  const kind = task.labels.columnKind;
  const column = boardNameText(task.labels.column ?? "", say);
  const note = task.columnNote && taskNoteText(task.columnNote, say);
  if (kind === "done") return { tone: "quiet", label: column, detail: say(taskDayLabel(task.columnAt, nowMs)) };
  const cards = cardsStatus(task, live, nowMs, say);
  if (cards) return place === "board" ? cards : inPanel(column, cards, say);
  const session = task.assignee ? sessionState(live, nowMs, task.progress?.current, "Assignee removed", say) : undefined;
  if (place === "panel") {
    // Blocked: why, as its member said, under a state with no detail of its own ("Waits for @main").
    if (session) return { tone: session.tone, label: column, state: session.label, ...withDetail(session.detail ?? (kind === "blocked" ? note : undefined)) };
    // Why it stands there: moved by the app, its assignee unable to ("Stopped
    // by you", "Usage limit until 15:00", "CLI error", "Interrupted"), or the
    // blocked reason its member gave (taskReasons).
    if (task.assignee && note) return { tone: "quiet", label: column, detail: note };
    return { tone: "quiet", label: column, ...withDetail(kind === "backlog" || !task.assignee ? undefined : say(sinceLabel(task.columnAt, nowMs))) };
  }
  // Only background tasks of its CLI run on it, no turn (the User,
  // 2026-12-02), in any column: a task parked in the project's own "Auto
  // review" column with a watcher in the background says so.
  if (session?.tone === "background" && live?.backgroundTasks) {
    return { tone: "background", label: say("Background"), detail: say(live.backgroundTasks === 1 ? "1 task" : appSentence(`${live.backgroundTasks} tasks`)) };
  }
  if (session) return { tone: session.tone, label: session.label, ...withDetail(session.detail) };
  if (kind === "backlog") return { tone: "quiet", label: say("Not started") };
  // Also why it has no assignee ("Chat archived").
  if (note) return { tone: "quiet", label: note, ...withDetail(say(elapsed(task.columnAt, nowMs) ?? "")) };
  if (!task.assignee) return { tone: "quiet", label: say("No assignee") };
  // Paused: how long it has waited there (mockup v5, "Paused 6d").
  if (kind === "paused") {
    const paused = elapsed(task.columnAt, nowMs);
    return { tone: "quiet", label: say(paused ? appSentence(`Paused ${paused}`) : "Paused") };
  }
  return { tone: "quiet", label: say(sinceLabel(task.columnAt, nowMs, "Since")) || column };
}

/** A task held by cards (taskCards): what it waits on her for, whatever its
 *  assignee does meanwhile; once all are answered, that the assignee has not
 *  gone on with it yet. */
function cardsStatus(task: Partial<Pick<TaskSummary, "cards">>, live: TaskLive | undefined, nowMs: number, say: SayTaskText): TaskStatusView | undefined {
  if (!task.cards?.length || live?.state === "archived" || live?.state === "removed") return undefined;
  const open = openTaskCards(task);
  const paper = task.cards[0]!.paper;
  if (!open.length) return live?.state === "running" ? undefined : { tone: "quiet", label: say("Answered"), detail: say("not taken yet"), ...(paper ? { question: paper.name } : {}) };
  return { tone: "wait", label: say("Waits for answer"), ...withDetail(say(elapsed(open[0]!.askedAt, nowMs) ?? "")), question: waitsText(open, say), ...(live?.state === "running" ? { working: true } : {}) };
}

/** What holds a task, as its board card says it: the first question, in its author's words
 *  (the app asks itself after a failure), or the paper it stands in with how many of it wait,
 *  as the task's own row says it, or the version she is asked to sign; and how many more wait, a paper being one. */
function waitsText(open: readonly TaskCard[], say: SayTaskText): string {
  const { kind, question, paper } = open[0]!;
  const waits = new Set(open.map((card) => card.paper?.artifactId ?? card.id)).size;
  const more = waits > 1 ? ` (+${waits - 1} more)` : "";
  if (paper?.sign) return `${paper.name} v${paper.sign.version}${more}`;
  if (paper) return `${paper.name}: ${say(decisionsNeeded(open.filter((card) => card.paper?.artifactId === paper.artifactId && !card.paper.sign).length))}${more}`;
  return kind === "failure" ? say(appSentence(`${question}${more}`)) : `${question}${more}`;
}

function inPanel(column: string, { tone, label, detail, working }: TaskStatusView, say: SayTaskText): TaskStatusView {
  return { tone, label: column, state: label, ...withDetail([detail, working && say("Running")].filter(Boolean).join(" · ")) };
}

/** What an assignee's (or a member's) session does on a task, from its live
 *  state: none while it does nothing there. */
function sessionState(live: TaskLive | undefined, nowMs: number, current: string | undefined, removed: AppText, say: SayTaskText, waitsTone: TaskStatusTone = "quiet"): Omit<TaskStatusView, "state"> | undefined {
  if (live?.state === "archived") return { tone: "quiet", label: say("Chat archived") };
  if (live?.state === "removed") return { tone: "quiet", label: say(removed) };
  if (live?.state === "waiting") return { tone: "wait", label: say("Waits for answer"), ...withDetail(say(elapsed(live.since, nowMs) ?? "")) };
  // Its background work went away without finishing (a quit, a crash, a
  // kill): she sees it in any column, nothing is woken (the User, 2026-12-02).
  if (live?.state === "background-stopped") return { tone: "stopped", label: say("Background stopped"), ...withDetail(say(elapsed(live.since, nowMs) ?? "")) };
  if (live?.state === "running") {
    // Its turn and, beside it, its CLI's background tasks ("Running · step ·
    // 2 background tasks").
    const background = live.backgroundTasks ? say(taskBackgroundLabel(live.backgroundTasks)) : undefined;
    return { tone: "run", label: say("Running"), ...withDetail([live.step ?? current, background].filter(Boolean).join(" · ")) };
  }
  // Its turn ended waiting on members it asked (it moves the task to Blocked).
  if (live?.waitsFor?.length) return { tone: waitsTone, label: say(appSentence(`Waits for ${live.waitsFor.map((handle) => `@${handle}`).join(", ")}`)) };
  if (live?.state === "background" && live.backgroundTasks) return { tone: "background", label: say(taskBackgroundLabel(live.backgroundTasks)) };
  return undefined;
}

/**
 * A member's row in a task split among members (mockup v7, 13, 14 and 16):
 * its part's column, then its session's state on it, as a task's line in
 * the side panel. Waiting on someone and a part in a blocked column take the
 * waiting colour (the User, 2026-12-03: "if something is blocked or waits,
 * we have a special colour for that").
 */
export function taskMemberStatus(member: Pick<TaskMember, "columnName" | "columnKind" | "progress" | "columnNote"> & Partial<Pick<TaskMember, "participantId">>, live: TaskLive | undefined, nowMs: number,
  taskCards?: TaskSummary["cards"], say: SayTaskText = inEnglish): TaskStatusView {
  const column = boardNameText(member.columnName ?? "", say);
  if (member.columnKind === "done") return { tone: "quiet", label: column || say("Done") };
  const cards = cardsStatus({ cards: taskCards?.filter((card) => card.toId === member.participantId) }, live, nowMs, say);
  if (cards) return inPanel(column, cards, say);
  const session = sessionState(live, nowMs, member.progress?.current, "Removed from the chat", say, "wait");
  // A blocked part says why, as its member said (taskReasons).
  const reason = member.columnKind === "blocked" ? member.columnNote : undefined;
  if (session) return { tone: session.tone, label: column, state: session.label, ...withDetail(session.detail ?? reason) };
  return { tone: member.columnKind === "blocked" ? "wait" : "quiet", label: column, ...withDetail(reason) };
}

/** What holds the lead of a split task itself: the cards that hold none of its members. Nothing when none does. */
export function leadWaits(task: Pick<TaskSummary, "cards" | "members">, say: SayTaskText = inEnglish, nowMs = Date.now()): TaskStatusView | undefined {
  const cards = openTaskCards(task).filter((card) => !task.members?.some(({ participantId }) => participantId === card.toId));
  return cards.length ? cardsStatus({ cards }, undefined, nowMs, say) : undefined;
}

/** "3 members" on a split task's card and row. */
export function taskMembersLabel(count: number): string {
  return `${count} ${count === 1 ? "member" : "members"}`;
}

function withDetail(detail: string | undefined): { detail?: string } {
  const text = detail?.trim();
  return text ? { detail: text } : {};
}

/** What needs her first: a wait for her answer, background work that stopped. */
export const TASK_TONE_ORDER: Record<TaskStatusTone, number> = { wait: 0, stopped: 0, run: 1, background: 2, quiet: 3 };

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
  const tones = new Map(open.map((task) => [task.id, TASK_TONE_ORDER[tone(task)]]));
  open.sort((left, right) =>
    (tones.get(left.id) ?? 3) - (tones.get(right.id) ?? 3)
    || (place.get(left.column) ?? 99) - (place.get(right.column) ?? 99)
    || right.updatedAt.localeCompare(left.updatedAt));
  closed.sort((left, right) => right.columnAt.localeCompare(left.columnAt));
  return { open, closed };
}
