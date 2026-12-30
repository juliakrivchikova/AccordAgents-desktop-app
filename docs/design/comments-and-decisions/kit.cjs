// The app's own controls as HTML, for drawing new UI over the running app.
const fs = require("fs");
const path = require("path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
let Icons;
/** The icon package is ESM only: load it once before the first icon. */
const ready = import("@phosphor-icons/react").then((module) => { Icons = module; });

const source = fs.readFileSync(path.join(__dirname, "../../../src/components/ui/button.tsx"), "utf8");
const strings = [...source.matchAll(/"([^"\n]*(?:\\.[^"\n]*)*)"/g)].map((m) => m[1]);
const base = strings.find((s) => s.startsWith("group/button"));
const after = (key) => { const at = source.indexOf(`${key}:`); return source.slice(at).match(/"([^"]+)"/)[1]; };
const VARIANT = { primary: after("default"), outline: after("outline"), ghost: after("ghost") };
const SIZE = { sm: "h-7 gap-1.5 px-2.5 [&_svg:not([class*='size-'])]:size-3.5", xs: "h-6 gap-1 px-2 text-ui-12 [&_svg:not([class*='size-'])]:size-3.5" };

const icon = (name, size = 16, attrs = {}) => renderToStaticMarkup(React.createElement(Icons[`${name}Icon`], { size, "aria-hidden": true, ...attrs }));
const button = (label, { variant = "outline", size = "sm", before = "", after: end = "", cls = "", disabled = false } = {}) =>
  `<button type="button" ${disabled ? "disabled" : ""} class="${base.replace("border-transparent", variant === "outline" ? "" : "border-transparent")} ${VARIANT[variant]} ${SIZE[size]} ${cls}">${before}${label}${end}</button>`;
const iconButton = (name, label, { size = "xs", cls = "" } = {}) =>
  `<button type="button" class="aa-icon-button ${cls}" data-size="${size}" aria-label="${label}">${icon(name, 16)}</button>`;

module.exports = { ready, icon, button, iconButton };
