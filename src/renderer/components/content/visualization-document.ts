// Codex writes fragments, including scripts, that expect the host's controls
// and color variables. Only the isolated document parses the file as HTML.
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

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

export const visualizationDocument = (html: string, saved: string | null): string => `<!doctype html>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer"><style>${styles}</style><body>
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
  window.openai = {
    get widgetState() { return widgetState; },
    async setWidgetState(state) {
      widgetState = state;
      parent.postMessage({type:"visualization-state", value:JSON.stringify(state)}, "*");
    }
  };
  new ResizeObserver(() => parent.postMessage({
    type:"visualization-height", height:Math.ceil(document.body.getBoundingClientRect().height)
  }, "*")).observe(document.body, {box:"border-box"});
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
