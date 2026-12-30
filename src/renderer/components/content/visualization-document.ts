// Codex writes fragments, including scripts, that expect the host's controls
// and color variables. Only the isolated document parses the file as HTML.
const policy = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

const styles = `
  :root {
    --card:var(--background); --card-foreground:var(--foreground);
    --popover:var(--background); --popover-foreground:var(--foreground);
    --accent-foreground:var(--foreground); --secondary:var(--muted);
    --secondary-foreground:var(--foreground); --input:var(--border);
    --ring:var(--primary); --destructive:var(--red);
    --viz-series-1:var(--blue); --viz-series-2:var(--orange); --viz-series-3:var(--green);
    --viz-series-4:var(--purple); --viz-series-5:var(--yellow); --viz-series-6:var(--red);
    color:var(--foreground); background:var(--background); font:14px/1.5 system-ui,sans-serif;
    accent-color:var(--primary);
  }
  * { box-sizing:border-box }
  body { display:flow-root; margin:0; padding:16px }
  h1,h2,h3,h4,p { margin:0 0 .35em }
  h3 { font-size:16px; font-weight:600 }
  .text-small { font-size:13px }
  .text-muted { color:var(--muted-foreground) }
  .tabular-nums { font-variant-numeric:tabular-nums }
  .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
  .viz-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
  .viz-stack { display:grid; gap:12px }
  .nav-pills { display:flex; gap:4px; flex-wrap:wrap; margin-block:8px }
  .nav-justified .nav-link { flex:1 }
  .nav-link { border:0; padding:6px 12px; border-radius:8px; background:none; cursor:pointer }
  .nav-link[aria-selected=true] { background:var(--muted); font-weight:500 }
  hr { border:0; border-top:1px solid var(--border); margin:14px 0 }
  input,button,select,textarea { font:inherit; color:inherit }
  .form-select,.form-control { border:1px solid var(--border); background:var(--background);
    border-radius:8px; padding:4px 8px; max-width:100% }
  .form-check { display:inline-flex; align-items:center; gap:4px }
  .form-range { width:100%; margin:0 }
  .btn { background:var(--background); border:1px solid var(--border); border-radius:8px;
    padding:5px 10px; font-size:13px; font-weight:500; cursor:pointer }
  .btn:hover { background:var(--accent) }
  .btn-primary,.btn[aria-pressed=true],.btn[aria-selected=true],.btn.is-selected {
    background:var(--primary); color:var(--primary-foreground); border-color:var(--primary)
  }
  :focus-visible { outline:2px solid var(--ring); outline-offset:2px }
`;

// A previous selection is untrusted data, even when it contains a closing script tag.
const scriptString = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");

export const visualizationDocument = (html: string, saved: string | null, imports?: Record<string, string>): string => `<!doctype html>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer"><style>${styles}</style>
${imports ? '<script type="importmap">' + JSON.stringify({ imports }) + '</script>' : ""}<body>
<script>
  (() => {
  const theme = data => {
    const root = document.documentElement;
    root.style.colorScheme = data.scheme;
    root.dataset.theme = data.scheme;
    root.classList.toggle("dark", data.scheme === "dark");
    for (const [name, color] of Object.entries(data.colors)) root.style.setProperty("--" + name, color);
  };
  theme(JSON.parse(${scriptString(JSON.stringify(visualizationTheme()))}));
  addEventListener("message", event => {
    if (event.source === parent && event.data?.type === "visualization-theme") theme(event.data);
  });
  let widgetState = null;
  try { widgetState = JSON.parse(${scriptString(saved ?? "null")}); } catch {}
  const notice = document.createElement("div");
  notice.setAttribute("role", "status");
  const report = text => {
    notice.textContent = text;
    document.body.append(notice);
  };
  addEventListener("securitypolicyviolation", () => report("This visualization uses external content that is blocked here."));
  window.openai = {
    get widgetState() { return widgetState; },
    async sendFollowUpMessage() {
      report("This visualization cannot send messages. Ask your question in the chat composer.");
    },
    async setWidgetState(state) {
      widgetState = state;
      parent.postMessage({type:"visualization-state", value:JSON.stringify(state)}, "*");
    }
  };
  for (const type of ["click", "keydown"]) document.addEventListener(type, event => {
    const tab = event.target.closest?.('.nav-link[role="tab"]');
    const list = tab?.closest('.nav-pills[role="tablist"]');
    if (!list || tab.disabled || tab.getAttribute("aria-disabled") === "true") return;
    const all = [...list.querySelectorAll('[role="tab"]')];
    const tabs = all.filter(t => !t.disabled && t.getAttribute("aria-disabled") !== "true");
    const index = tabs.indexOf(tab);
    let selected = tab;
    if (type === "keydown") {
      const to = {ArrowRight:index+1, ArrowLeft:index-1, Home:0, End:tabs.length-1}[event.key];
      if (!Number.isInteger(to)) return;
      event.preventDefault();
      selected = tabs[(to + tabs.length) % tabs.length];
      selected.focus();
    }
    const id = selected.getAttribute("aria-controls");
    for (const t of all) {
      t.setAttribute("aria-selected", String(t === selected));
      t.classList.toggle("active", t === selected);
      t.tabIndex = t === selected ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = panel.id !== id;
    }
    document.getElementById(id)?.setAttribute("aria-labelledby", selected.id);
  });
  // Responsive diagrams redraw after their container changes width. Send
  // the settled height so intermediate sizes don't scroll the chat.
  let resize;
  new ResizeObserver(() => {
    clearTimeout(resize);
    resize = setTimeout(() => parent.postMessage({
      type:"visualization-height", width:innerWidth, height:Math.ceil(document.body.getBoundingClientRect().height)
    }, "*"), 60);
  }).observe(document.body, {box:"border-box"});
  })();
</script>${html}`;

const tokens = {
  background: "bg", foreground: "text", primary: "primary", "primary-foreground": "primary-fg",
  muted: "bg-subtle", "muted-foreground": "text-3", border: "border", accent: "row-active",
  blue: "info", orange: "warning", green: "success", red: "danger", purple: "primary", yellow: "warning-dot"
};

export const visualizationTheme = () => {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const colors = Object.fromEntries(Object.entries(tokens).map(([name, token]) => [name, style.getPropertyValue("--ui-" + token)]));
  return { type: "visualization-theme", scheme: root.dataset.theme, colors };
};
