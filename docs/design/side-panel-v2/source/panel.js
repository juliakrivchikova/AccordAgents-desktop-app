const icon = (name, size = 14, tone = "") =>
  `<svg class="icon ${tone}" width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">${icons[name]}</svg>`;
const mark = (name, size = 14) => `<img width="${size}" height="${size}" alt="${name}" src="${marks[name]}">`;
const ring = value => `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke-width="2.5" role="img" aria-label="Plan usage ${value}%">
  <circle cx="7" cy="7" r="5.25" stroke="var(--ui-border)"/>
  <circle cx="7" cy="7" r="5.25" stroke="var(--ui-text-2)" stroke-linecap="round" transform="rotate(-90 7 7)" stroke-dasharray="${value * Math.PI * .105} 33"/>
</svg>`;
const text = (value, css = "") => `<span class="${css}">${value}</span>`;
const title = value => text(value, "title");
const meta = (value, tone = "muted") => text(value, "small " + tone);
const dot = tone => `<i class="dot ${tone}"></i>`;
const status = (value, tone) => text(dot(tone) + value, "status " + tone);
const spacer = '<span class="space"></span>';
const caret = icon("CaretRight", 12, "caret muted");
const action = (name, label, id = label) =>
  `<button class="action" data-action="${id}" aria-label="${label}">${icon(name)}</button>`;
const row = (content, extra = "", css = "") => `<button class="row ${css}" ${extra}>${content}</button>`;
const card = (heading, ...lines) => `<strong>${heading}</strong>${lines.map(line => `<div>${line}</div>`).join("")}`;
const cards = new Map();
function hint(key, html) {
  cards.set(key, html);
  return `data-hint="${key}"`;
}

function fold(id, label, count, content, { summary = "", tool = "", sub = false } = {}) {
  const button = content ? row(caret + label + (count ? meta(count) : "") + spacer + summary, `data-fold="${id}"`, "heading")
    : row(caret + label, 'data-action="New artifact"', "heading");
  return `<${sub ? "div" : "section"} class="${sub ? "sub" : "section"}">
    <div class="line">${button}${tool}</div><div id="${id}" hidden>${content}</div>
  </${sub ? "div" : "section"}>`;
}

function preview(items, id, footer = "") {
  const more = items.length > 4;
  const toggle = more ? `<button data-fold="${id}" data-total="${items.length}"></button>` : "";
  return items.slice(0, 4).join("") + (more ? `<div id="${id}" hidden>${items.slice(4).join("")}</div>` : "")
    + (more || footer ? `<div class="links">${toggle}${footer}</div>` : "");
}

function tasks() {
  const task = (name, owner, state, tone, time) =>
    `<button class="task" data-action="${name}" ${hint(name, card(name, owner + ", " + state, "Updated " + time + " ago"))}>
      <span class="line">${title(name)}${meta(time)}</span>
      <span class="line">${status(state, tone)}${mark(owner, 12)}${text(owner, "muted")}</span>
    </button>`;
  const done = ["Audit existing panel", "Map cloud PR links", "Check fold persistence", "Review task states"];
  return fold("tasks", "Tasks", 2,
    task("Confirm pull request scope", "Claude", "Waiting for you", "warning", "2m") +
    task("Verify cloud session links", "Antigravity", "In progress", "link", "8m") +
    fold("closed", "Closed", done.length, done.map(name => row(icon("Check") + title(name), `data-action="${name}"`)).join(""), { sub: true }),
    { summary: status("1 waits for you", "warning"), tool: action("Kanban", "Open board") });
}

const members = [
  ["Codex", "GPT-6.3", "High", 36, "Integration checks"],
  ["Claude", "Opus 5.5", "High", 58, "Pull request scope"],
  ["Antigravity", "Gemini Pro", "High", 21, "Cloud worker build"]
];
const past = ["Audit side panel", "Check keyboard navigation", "Compare task layouts", "Map PR links",
  "Review shell spacing", "Verify cloud access", "Trace tool reports", "Update review notes",
  "Measure attachments", "Check CI status", "Review fold state", "Inspect provider marks",
  "First layout pass", "Review terminal shortcuts"];

function agents(quiet) {
  const providers = members.slice(0, quiet ? 2 : 3);
  const rows = providers.map(([name, model, effort, usage, session], index) => {
    const waiting = name === "Claude";
    const tone = waiting ? "warning" : "link";
    const key = name.toLowerCase();
    const label = quiet ? (index ? "Review outline" : "Draft meeting notes") : session;
    const state = quiet ? "Completed" : waiting ? "Waiting for you" : "Running";
    const settings = name + " settings";
    const toggle = row(caret + mark(name) + text(name, "medium") + (quiet ? "" : status("1", tone)) + spacer
      + ring(usage) + meta(model) + meta(effort) + (!index && !quiet ? icon("PushPin:fill", 12, "muted") : ""),
      `data-fold="${key}"`, "provider");
    const trigger = action("GearSix", settings);
    const info = hint(label, card(label, name + ", " + model + ", " + effort, state,
      index === 2 ? "Cloud worker" : "This computer"));
    const sessionRow = row(dot(quiet ? "muted" : tone) + title(label) + meta(quiet ? "12m" : waiting ? "Waiting" : "3m", waiting && !quiet ? tone : "muted"),
      `${info} data-action="${label}"`, "session");
    return `<div class="line reveal">${toggle}${trigger}</div><div id="${key}" hidden>
      <div class="line swap">${sessionRow}${quiet || waiting ? "" : action("Square:fill", "Stop session")}</div></div>`;
  }).join("");
  const history = quiet ? "" : fold("history", "History", past.length, past.map((label, i) =>
    (i === 0 || i === 12 ? text(i ? "Removed from this thread" : "Earlier", "note") : "") +
    row(mark(members[i % 3][0], 12) + title(label), `data-action="${label}"`)).join(""), { sub: true });
  return fold("agents", "Agents", providers.length, rows + history, {
    summary: quiet ? "" : status("2 running", "link") + status("1 waiting", "warning"),
    tool: action("Plus", "Add agent")
  });
}

const repo = "juliakrivchikova/AccordAgents-desktop-app";
const remote = "https://github.com/" + repo;
const pulls = [
  [412, "Refine side panel layout", "Open", "6 checks passed", "feat/side-panel"],
  [410, "Cloud session links", "Draft", "2 checks pending", "cloud-links"],
  [408, "Restore task folds", "Merged", "5 checks passed", "task-folds"],
  [405, "Sync worker snapshots", "Open", "1 check failed", "worker-sync"],
  [402, "Group member reports", "Open", "Checks running", "mcp-groups"],
  [398, "Add per-chat filters", "Closed", "No checks", "filters"],
  [396, "Keep panel width on reopen", "Merged", "4 checks passed", "panel-width"],
  [395, "Deduplicate linked pull requests across tasks", "Open", "4 checks passed", "dedup"],
  [392, "Expand history rows", "Draft", "No checks", "history"],
  [388, "Record cloud edits", "Merged", "6 checks passed", "cloud-edits"],
  [384, "Handle old runtimes", "Merged", "4 checks passed", "runtime"],
  [382, "Align composer actions", "Closed", "No checks", "actions"],
  [380, "Keep approvals visible", "Open", "3 checks passed", "approvals"],
  [376, "Show plan usage", "Merged", "5 checks passed", "plans"],
  [370, "Open remote files", "Draft", "No checks", "remote"],
  [366, "Fix attachment focus", "Merged", "4 checks passed", "focus"]
];
function pullRow([number, name, state, ci, branch], i) {
  const tone = { Open: "success", Closed: "danger", Merged: "link" }[state] || "muted";
  const ciTone = ci?.includes("failed") ? "danger" : ci?.includes("running") ? "link pulse" : "success";
  const end = state === "Open" ? `<span aria-label="${ci}">${dot(ciTone)}</span>` : meta(state);
  const lines = state === "Unavailable" ? ["Unavailable", "Linked in this chat"] : [
    (i % 2 ? "@iuliia" : "@alex") + ", updated " + (i + 2) + "m ago",
    `<code>${branch} -&gt; beta</code>`,
    text(ci, ciTone.replace(" pulse", "")) + spacer + (state === "Draft" ? "Draft" : state === "Closed" ? "Closed" : ciTone === "success" ? "Review approved" : "Review required"),
    i % 2 ? "Linked from a task" : "Linked in this chat"
  ];
  return `<a class="row pr" href="${remote}/pull/${number}" target="_blank" rel="noopener noreferrer"
    ${hint("pr" + i, card("#" + number + " " + name, repo, ...lines))}>
    ${icon("GitPullRequest", 12, tone)}${text("#" + number, "number")}${title(name)}${end}</a>`;
}

function codeSections(grouped, offline) {
  const changes = row(icon("GitDiff", 14, "secondary") + title("6 files changed") + text("+128", "success") + text("-34", "danger"),
    'data-action="Changes" ' + hint("changes", card("Latest reply with changes", "Codex, today at 14:29", "6 files changed")));
  const list = offline ? [[412, "Side panel layout", "Unavailable"]] : pulls;
  const setup = offline ? '<div class="links setup">Connect GitHub to load pull requests<button data-action="Set up">Set up</button></div>' : "";
  const prs = setup + preview(list.map(pullRow), "all-pr",
    `<a href="${remote}/pulls" target="_blank" rel="noopener noreferrer">Open on GitHub ${icon("ArrowSquareOut", 12)}</a>`);
  const tool = action("ArrowClockwise", "Refresh");
  return grouped ? fold("code", "Code", 0, changes + prs, { tool, summary: meta(list.length + (offline ? " pull request" : " pull requests")) })
    : fold("changes", "Changes", 0, changes) + fold("pr", "Pull requests", list.length, prs, { tool });
}

function background() {
  const jobs = [["Run integration tests", "Codex", "3m"], ["Cloud worker build", "Antigravity", "Running"]];
  return fold("background", "Background tasks", jobs.length, jobs.map(([name, owner, elapsed], i) =>
    row(icon("Terminal", 12, "secondary") + title(name) + mark(owner, 12) + meta(elapsed),
      `data-action="${i ? name : "source"}" ` + hint(name, card(name, owner, i ? "Running" : "Started at 14:29")))).join(""));
}

function artifacts(quiet) {
  const tool = action("Plus", "New artifact");
  if (quiet) return fold("artifacts", "Artifacts", 0, "", { tool });
  const doc = (name, version, approved = false) => row(icon("FileText", 14, "secondary") + title(name)
    + (approved ? icon("CheckCircle:fill", 14, "success") : "") + meta(version),
    `data-action="${name}" ` + hint(name, card(name, version + ", updated today at 14:18")));
  const archived = ["Initial audit", "Panel states", "Release checklist"];
  return fold("artifacts", "Artifacts", 2, doc("Side panel specification", "v3", true) + doc("Cloud parity checklist", "Drafts 1/3")
    + fold("archived", "Archived", archived.length, archived.map(name => doc(name, "v1")).join(""), { sub: true }), { tool });
}

function attachments() {
  const files = [["panel-dark.png", "PNG, 24 KB"], ["review-notes.md", "MD, 6 KB"], ["session-trace.json", "JSON, 48 KB"],
    ["panel-light.png", "PNG, 22 KB"], ["cloud-build.log", "LOG, 9 KB"]];
  return fold("attachments", "Attachments", files.length, preview(files.map(([name, size]) =>
    `<div class="line swap">${row(icon(name.endsWith("png") ? "FileImage" : "File", 14, "secondary") + title(name) + meta(size),
      `data-action="${name}"`, "attachment")}${action("ArrowSquareOut", "Open in...", "open-file")}</div>`), "all-files"));
}

function servers(quiet) {
  const list = quiet ? ["Linear", "GitHub", "Context7", "Playwright"].map(name => [name, "Connected", "Connected"]) :
    [["Linear", "Failed", "Failed"], ["GitHub", "Needs auth", "Needs auth"], ["Context7", "Connected", "Connected"],
      ["Playwright", "Ready", "Ready"], ["Figma", "Ready", "Connected"]];
  const tone = state => ({ Failed: "danger", "Needs auth": "warning", Connected: "success", Ready: "secondary" }[state] || "muted");
  const rows = list.map(([name, codex, claude], i) => {
    const state = codex === claude ? codex : "Mixed";
    const report = (owner, value, time) => mark(owner) + owner + spacer + text(value, tone(value)) + meta(time);
    const info = card(name, "Reported by CLI", report("Codex", codex, "14:31"), report("Claude", claude, "14:28"),
      ["18", "32", "2", "22", "13"][i] + " tools reported" + spacer + "Last report 14:31");
    return row(icon("PuzzlePiece", 14, "muted") + title(name) + status(state, tone(state)), hint("mcp" + i, info));
  }).join("");
  const note = quiet ? "" : text("Antigravity, Grok" + spacer + "Not reported by CLI", "note");
  return fold("mcp", "MCP servers", list.length, rows + note + text("Last report 14:31" + spacer + (quiet ? "" : "+2 more"), "note"),
    { summary: quiet ? meta("4 connected") : status("1 failed", "danger"), tool: action("PuzzlePiece", "Settings > Plugins &amp; Skills") });
}

function panel(variant, scenario) {
  cards.clear();
  if (scenario === "quiet") return agents(true) + artifacts(true) + servers(true);
  const accord = `<section class="section">${row(mark("Accord") + meta("Accord", "secondary") + title("Right side panel redesign") +
    meta("3/3 Approved", "success"), 'data-action="Accord"', "accord")}</section>`;
  const active = scenario === "active";
  return (active ? accord + tasks() : "") + agents(false) + codeSections(variant === "b", !active)
    + (active ? background() : "") + artifacts(false) + attachments() + servers(false);
}
