const $ = selector => document.querySelector(selector);
const controls = $("#controls");
const body = $("#sections");
const popup = $("#popup");
const query = new URLSearchParams(location.search);
const options = {
  variant: { a: "A  Flat sections", b: "B  Code group" },
  scenario: { active: "Active chat", quiet: "Quiet chat", overflow: "GitHub setup" },
  theme: { dark: "Dark", light: "Light" },
  hover: { none: "None", pr: "PR", mcp: "MCP" }
};
const state = {};
for (const [key, choices] of Object.entries(options)) {
  const values = Object.keys(choices);
  state[key] = values.includes(query.get(key)) ? query.get(key) : values[0];
}
const defaults = {
  active: ["tasks", "changes", "pr", "code", "background", "artifacts"],
  quiet: ["agents"],
  overflow: ["agents", "changes", "pr", "code", "attachments", "all-files", "mcp"]
};
const folds = Object.fromEntries(Object.entries(defaults).map(([scenario, initial]) => [scenario, new Set(initial)]));
const expanded = () => folds[state.scenario];
const parents = { history: "agents", codex: "agents", claude: "agents", antigravity: "agents",
  closed: "tasks", archived: "artifacts", "all-files": "attachments", "all-pr": "pr" };
function expand(id) {
  expanded().add(id);
  if (parents[id]) expanded().add(parents[id]);
  if (id === "all-pr") expanded().add("code");
}
for (const id of (query.get("expand") || "").split(",").filter(Boolean)) expand(id);
if (state.scenario === "quiet" && state.hover === "pr") state.hover = "none";

function segment(key, choices) {
  return `<div class="segment" role="group" aria-label="${key}">${Object.entries(choices).map(([value, label]) =>
    `<button data-key="${key}" data-value="${value}">${key === "theme" ? icon(value === "dark" ? "Moon" : "Sun") : ""}${label}</button>`
  ).join("")}</div>`;
}
controls.innerHTML = `<div class="brand">Right side panel ${meta("v2")}</div>
  ${segment("variant", options.variant)}${segment("scenario", options.scenario)}
  <label>Expand</label>${segment("expand", { agents: "Agents", attachments: "Attachments", mcp: "MCP" })}
  <label>Pin</label>${segment("hover", options.hover)}${segment("theme", options.theme)}`;

function update() {
  document.documentElement.classList.toggle("dark", state.theme === "dark");
  for (const button of controls.querySelectorAll("button")) {
    const { key, value } = button.dataset;
    const on = key === "expand" ? expanded().has(value) : state[key] === value;
    button.setAttribute("aria-pressed", on);
    button.disabled = state.scenario === "quiet" && (value === "pr" || value === "attachments");
  }
  for (const toggle of body.querySelectorAll("[data-fold]")) {
    const { fold, total } = toggle.dataset;
    const open = expanded().has(fold);
    document.getElementById(fold).hidden = !open;
    toggle.setAttribute("aria-controls", fold);
    toggle.setAttribute("aria-expanded", open);
    if (total) toggle.textContent = open ? "Show less" : `Show all (${total})`;
  }
}

const spinner = `<svg width="14" height="14" class="spinner" viewBox="0 0 24 24">${[0,60,120,180,240,300].map(angle =>
  `<line x1="12" y1="3.5" x2="12" y2="10" transform="rotate(${angle} 12 12)"/>`).join("")}</svg>`;
const line = (content, css = "") => `<div class="line ${css}">${content}</div>`;
const navItem = (name, label, css = "") => line((name ? icon(name) : "") + title(label), "navItem " + css);
function shell() {
  const quiet = state.scenario === "quiet";
  const active = state.scenario === "active";
  const name = { active: "Right side panel redesign", quiet: "Meeting notes", overflow: "Review cloud handoff" }[state.scenario];
  $("#sidebar").innerHTML = line("<i></i><i></i><i></i>" + spacer + icon("SidebarSimple", 16), "lights") +
    line(icon("MagnifyingGlass") + "Search" + spacer + meta("⌘ K"), "navItem search") +
    navItem("NotePencil", "New chat") + navItem("Kanban", "Task board") + navItem("PuzzlePiece", "Plugins &amp; Skills") +
    '<div class="groupTitle">Projects</div>' + navItem("FolderOpen", "AccordAgents", "medium") +
    [name, "Plan usage rings", "Cloud worker logs", "Session navigation"].map((item, i) =>
      line((!i && !quiet ? dot("link") : "") + title(item) + meta(["Now", "28m", "1h", "3h"][i]), "navItem " + (i ? "" : "selected"))).join("") +
    navItem("Folder", "Website") + navItem("Folder", "Release notes") +
    '<div class="groupTitle">Recent</div>' + navItem("", "Design review") + navItem("", "Weekly summary") +
    spacer + navItem("GearSix", "Settings");
  $("#top").innerHTML = `<strong class="title">${name} ${icon("CaretDown", 12)}</strong>` +
    members.slice(0, 2).map(([member,,, usage]) => text(mark(member) + ring(usage) + usage + "%", "usage")).join("") +
    '<button id="toggle" class="action" aria-label="Side panel"></button>' +
    action("FolderOpen", "Project files") + action("Terminal", "Terminal");
  const user = message => `<p class="user">${message}</p>`;
  const codex = line(mark("Codex", 16) + "<strong>Codex</strong>" + meta("14:29"), "reply");
  const summary = line(icon("GitDiff") + "6 files changed" + spacer + text("+128", "success") + text("-34", "danger"), "summary");
  $("#timeline").innerHTML = quiet ?
    user("Can you turn my notes into a short agenda for the design review?") + codex +
    "<p><strong>Design review</strong></p><p>Start with the moments where people lose track of a running task. Walk through one busy chat and one quiet chat together.</p><p>Then decide which updates need attention right away and which can wait until someone opens the panel.</p>" :
    active ? user("Can you check the new side panel against the cloud session flow? Keep the latest changes easy to find.") + codex +
    "<p>I found one gap. When a worker opens a pull request, the link is in the chat but the desktop checkout can be on a different branch.</p>" +
    '<div class="activity">' + line(icon("Check", 14, "success") + "Read cloud session reports") +
    line(icon("Check", 14, "success") + "Matched task links to chat messages") +
    line(mark("Antigravity") + "Started cloud worker build") + "</div>" +
    "<p>The panel now keeps the link from the worker’s reply. The Changes shortcut opens the six files from that reply, even after newer messages arrive.</p>" + summary +
    user("Run the integration tests. Does that still work if GitHub is signed out?") +
    line(mark("Codex", 16) + "<strong>Codex</strong>" + meta("14:32"), "reply") +
    '<p id="source">Yes. The link to <span class="link">#412</span> stays available. Its status reads Unavailable until GitHub can report it again.</p>' +
    line(spinner + "Running integration tests", "muted") :
    user("Check the cloud handoff and include the files from the last run.") + codex +
    "<p>The worker linked <span class='link'>#412</span> in this chat. GitHub needs to be connected before I can check the review or build status.</p>" +
    summary + '<div class="activity">' + line(icon("Paperclip") + "5 attachments") + line(icon("Cloud") + "Worker report received at 14:31") + "</div>" +
    "<p>Linear failed to connect. GitHub needs authorization. The other server reports are in the side panel.</p>";
  $("#composer").innerHTML = '<div class="input">Message Codex' + line(icon("Plus", 16) + mark("Codex") + "GPT-6.3" + icon("CaretDown", 12) +
    "High" + icon("CaretDown", 12) + spacer + icon("Microphone", 16) + text(icon("ArrowUp"), "send"), "toolbar") + "</div>" +
    (active ? line(spinner + "1 background task" + spacer + icon("GitBranch", 12) + "beta", "muted") : "");
}

let anchor, timer;
function hide() {
  clearTimeout(timer);
  popup.hidden = true;
  anchor?.classList.remove("highlight");
  anchor = null;
}
function place() {
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const bounds = body.getBoundingClientRect();
  popup.hidden = !r.width || (body.contains(anchor) && (r.bottom < bounds.top || r.top > bounds.bottom));
  const left = r.left - popup.offsetWidth - 12;
  popup.style.left = Math.max(8, left) + "px";
  popup.style.top = Math.max(8, Math.min(innerHeight - popup.offsetHeight - 8, r.top + (r.height - popup.offsetHeight) / 2)) + "px";
}
function show(node) {
  hide();
  anchor = node;
  const info = cards.get(node.dataset.hint);
  popup.className = info ? "" : "tip";
  if (info) popup.innerHTML = info;
  else popup.textContent = node.getAttribute("aria-label");
  node.classList.add("highlight");
  place();
}
function pin() {
  hide();
  if (state.hover === "none") return;
  expand(state.hover);
  if (state.hover === "pr") expand("code");
  update();
  const node = body.querySelector(`[data-hint="${state.hover}0"]`);
  const target = state.hover === "mcp" ? node.closest("section") : node;
  target.scrollIntoView?.({ block: "nearest" });
  show(node);
}
function changeFold(id, reveal = false) {
  if (expanded().has(id)) expanded().delete(id);
  else expand(id);
  if (state.hover === id || (id === "code" && state.hover === "pr")) state.hover = "none";
  hide();
  update();
  if (reveal && expanded().has(id)) document.getElementById(id).parentNode.scrollIntoView?.({ block: "nearest" });
  if (state.hover !== "none") pin();
}

function panelVisible(open) {
  hide();
  $("#panel").hidden = !open;
  $(".workspace").classList.toggle("wide", !open);
  $("#toggle").setAttribute("aria-pressed", open);
  $("#toggle").innerHTML = icon(open ? "SidebarSimple:fill" : "SidebarSimple") + (state.scenario === "quiet" ? "" : dot("link"));
  if (open) pin();
}
function drill(content = "") {
  hide();
  $("#detail").innerHTML = content;
  $("#detail").hidden = !content;
  body.hidden = Boolean(content);
  $("#panelHead").innerHTML = (content ? `<button data-action="back">${icon("ArrowLeft")} Back to side panel</button>` : "") +
    action("X", "Close side panel", "close");
}
function render() {
  shell();
  body.innerHTML = panel(state.variant, state.scenario);
  body.scrollTop = 0;
  drill();
  panelVisible(true);
  update();
}
function details(button) {
  const name = button.dataset.action;
  if (name === "close") return panelVisible(false);
  if (name === "back") return drill();
  if (name === "Refresh") {
    if (state.hover === "none") hide();
    const section = button.closest("section");
    section.classList.add("refreshing");
    button.disabled = true;
    setTimeout(() => { section.classList.remove("refreshing"); button.disabled = false; }, 1400);
    return;
  }
  if (name === "source") {
    const source = $("#source");
    source.scrollIntoView?.({ block: "center" });
    source.classList.add("focused");
    setTimeout(() => source.classList.remove("focused"), 1200);
    return;
  }
  const lines = {
    Changes: ["Latest reply with changes", "chat-members-panel.tsx", "chat-side-panel.tsx", "side-panel.css", "chat-agent-row.tsx", "side-panel-folds.ts", "task-panel.css"],
    Accord: ["Right side panel redesign", "Resolution v2", "3/3 Approved"],
    "Open board": ["Waiting for you", "Confirm pull request scope", "In progress", "Verify cloud session links"],
    "Set up": ["Settings", "Environment", "Connect GitHub to load pull requests"],
    "Settings > Plugins & Skills": ["Settings", "Plugins &amp; Skills", "MCP servers"],
    "open-file": ["Open in side panel", "Open in WebStorm", "Open with default app", "Show in Finder"],
    "Add agent": ["Grok", "Set up"],
    "New artifact": ["Untitled document", "Draft"],
    "Stop session": ["Stop this session?", "Preview only"],
    "Project files": ["AccordAgents", "src", "docs", "package.json"],
    Terminal: ["AccordAgents", "$"]
  };
  const provider = members.find(([member]) => member + " settings" === name);
  const items = provider ? ["Model", provider[1], "Effort", provider[2], "This thread"] : lines[name];
  const heading = name === "open-file" ? button.previousElementSibling.querySelector(".title").textContent : name;
  const content = items ? items.map(item => `<p>${item}</p>`).join("") : cards.get(button.dataset.hint) || "<p>Preview only</p>";
  state.hover = "none";
  update();
  panelVisible(true);
  drill(`<h3>${heading}</h3>${content}`);
}
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const { fold, key, value, action } = button.dataset;
  if (button.id === "toggle") return panelVisible($("#panel").hidden);
  if (fold) return changeFold(fold);
  if (action) return details(button);
  if (key === "theme") { state.theme = value; update(); return; }
  if (key === "expand" || key === "hover") {
    drill();
    if (key === "hover") state.hover = value;
    panelVisible(true);
    if (key === "expand") changeFold(value, true);
    else update();
    return;
  }
  if (key) {
    state[key] = value;
    if (key === "scenario") state.hover = "none";
    render();
  } else if (button.dataset.hint) show(button);
});
const trigger = "[data-hint], .action";
for (const type of ["pointerover", "focusin"]) {
  document.addEventListener(type, event => {
    const node = event.target.closest(trigger);
    if (!node || node.contains(event.relatedTarget) || state.hover !== "none") return;
    hide();
    timer = setTimeout(() => show(node), node.dataset.hint ? 500 : 600);
  });
}
for (const type of ["pointerout", "focusout"]) {
  document.addEventListener(type, event => {
    const node = event.target.closest(trigger);
    if (node && !node.contains(event.relatedTarget) && state.hover === "none") hide();
  });
}
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  state.hover = "none";
  hide();
  if (body.hidden) drill();
  update();
});
window.addEventListener("resize", place);
document.addEventListener("scroll", () => state.hover === "none" ? hide() : place(), true);
render();
document.fonts?.ready.then(place);
