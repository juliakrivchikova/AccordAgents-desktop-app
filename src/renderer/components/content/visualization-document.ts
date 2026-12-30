import runtime from "../../../../assets/codex-visualize/visualize.html?raw";
import stylesheet from "../../../../assets/codex-visualize/visualize.css?raw";
import { t } from "@/renderer/lib/i18n";

// Codex writes fragments, including scripts, that expect its own frame: its
// styles and controls, and the libraries it lets a visualization load. Only
// the isolated document parses the file as HTML.

/** What Codex allows a visualization to load, and nothing else (assets/codex-visualize/README.md). */
const hosts = "blob: data: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com";
const library = "https://persistent.oaistatic.com/plugins/visualize/";
const policy = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' ${hosts} ${library}`,
  `style-src 'unsafe-inline' ${hosts} ${library}charts/`,
  `img-src ${hosts}`,
  `font-src ${hosts}`,
  `media-src ${hosts}`,
  "worker-src blob:",
  "connect-src blob: data:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join("; ");

// A previous selection is untrusted data, even when it contains a closing script tag.
const scriptString = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");

const host = (saved: string | null) => `
  (() => {
  const notice = document.createElement("div");
  notice.setAttribute("role", "status");
  let words, said;
  const report = name => {
    said = name;
    notice.textContent = words[name];
    document.body.append(notice);
  };
  const theme = data => {
    words = data.notices;
    if (said) notice.textContent = words[said];
    const root = document.documentElement;
    root.dataset.theme = data.scheme;
    root.classList.toggle("dark", data.scheme === "dark");
    for (const [name, color] of Object.entries(data.colors)) root.style.setProperty("--color-" + name, color);
  };
  theme(JSON.parse(${scriptString(JSON.stringify(visualizationTheme()))}));
  addEventListener("message", event => {
    if (event.source === parent && event.data?.type === "visualization-theme") theme(event.data);
  });
  let widgetState = null;
  try { widgetState = JSON.parse(${scriptString(saved ?? "null")}); } catch {}
  addEventListener("securitypolicyviolation", () => report("blocked"));
  // A library that did not load leaves the place empty. Codex's own helpers
  // (tooltips, icons) are not worth a word: the rest reads without them.
  addEventListener("error", event => {
    if (event.target.localName !== "script" || /\\/(@floating-ui\\/|lucide@)/.test(event.target.src)) return;
    if (!said) report("library");
  }, true);
  window.openai = {
    get widgetState() { return widgetState; },
    async sendFollowUpMessage() {
      report("messages");
    },
    async setWidgetState(state) {
      widgetState = state;
      parent.postMessage({type:"visualization-state", value:JSON.stringify(state)}, "*");
    }
  };
  // The chat around the frame cannot see input inside it, and would take the
  // reader's scrolling and a tab opened here for changes of its own. Say only
  // that it happened. The keys are the chat's (isScrollKey).
  const say = type => parent.postMessage({type}, "*");
  const quietly = {capture:true, passive:true};
  for (const type of ["wheel", "touchmove"]) addEventListener(type, () => say("visualization-scroll"), quietly);
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, event => {
    say("visualization-press");
    if (/^(Arrow(Down|Up)|End|Home|Page(Down|Up)| )$/.test(event.key)) say("visualization-scroll");
  }, quietly);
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
`;

export const visualizationDocument = (html: string, saved: string | null): string => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<style>${stylesheet}
html>body{padding:16px}</style></head><body><script>${host(saved)}</script>${runtime.replace("<!--__INLINE_VISUALIZATION_FRAGMENT__-->", () => html)}</body></html>`;

/** The names Codex's stylesheet reads its host's colors by. Links, series and
 *  marks keep Codex's own colors, which follow the light or dark scheme. */
const tokens = {
  "background-primary": "bg", "background-secondary": "bg-elevated",
  "text-primary": "text", "text-secondary": "text-3", "text-inverse": "bg",
  "border-primary": "border-strong", "border-secondary": "border"
};

/** What the frame says itself, in the app's language: nothing in it can call t(). */
const notices = () => ({
  blocked: t("This visualization uses external content that is blocked here."),
  library: t("This visualization could not load its library. Check your internet connection, then reopen the chat."),
  messages: t("This visualization cannot send messages. Ask your question in the chat composer.")
});

/** What the frame takes from the app around it: colors and words. */
export const visualizationTheme = () => {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const colors = Object.fromEntries(Object.entries(tokens).map(([name, token]) => [name, style.getPropertyValue("--ui-" + token)]));
  return { type: "visualization-theme", scheme: root.dataset.theme, colors, notices: notices() };
};
