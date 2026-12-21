// Panel-only PNG exports. Lay out the visible rows from the standalone DOM
// at their design dimensions so the full expanded content fits in one image.
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas");
const dir = path.resolve(__dirname, "..");
mkdirSync(path.join(dir, "png"), { recursive: true });
const html = readFileSync(path.join(dir, "side-panel-v2.html"), "utf8");
const font = Buffer.from(html.match(/data:font\/woff2;base64,([^)]+)/)[1], "base64");
if (!GlobalFonts.register(font, "Inter")) throw Error("Inter font missing");

const scale = 2;
const width = 320;
const images = new Map();
const has = (node, cls) => node.classList?.contains(cls);
const children = node => [...node.childNodes].filter(child => child.nodeType === 1 || child.textContent.trim());
const tones = ["success", "link", "warning", "danger", "muted", "secondary"];

async function draw(variant, scenario, theme) {
  const { window } = new JSDOM(html, { url: `file:///preview?variant=${variant}&scenario=${scenario}&theme=${theme}`, runScripts: "dangerously" });
  const doc = window.document;
  const tokens = window.getComputedStyle(doc.documentElement);
  const token = key => tokens.getPropertyValue("--ui-" + key).trim();
  const color = key => token(({ muted: "text-3", secondary: "text-2" })[key] || key);
  const canvas = createCanvas(width * scale, 1200 * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.fillStyle = token("bg");
  ctx.fillRect(0, 0, width, canvas.height / scale);
  ctx.fillStyle = token("border-subtle");
  ctx.fillRect(0, 0, 1, canvas.height / scale);

  function part(node, style) {
    const { size, weight, tone } = style;
    const ink = tones.find(key => has(node, key)) || tone;
    if (node.nodeName === "IMG" || node.localName === "svg") {
      const w = Number(node.getAttribute("width"));
      let source = node.src;
      if (!source) {
        const svg = node.outerHTML.replaceAll("currentColor", color(ink))
          .replace(/var\(--ui-([\w-]+)\)/g, (_, key) => token(key))
          .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ')
          .replace(/(width|height)="(\d+)"/g, (_, attr, value) => `${attr}="${value * scale}"`);
        source = Buffer.from(svg);
      }
      const key = String(source);
      if (!images.has(key)) images.set(key, loadImage(source));
      return { w, paint: async (x, y) => {
        const image = await images.get(key);
        ctx.save();
        ctx.translate(x + w / 2, y);
        if (has(node, "caret") && node.parentElement.getAttribute("aria-expanded") === "true") ctx.rotate(Math.PI / 2);
        ctx.drawImage(image, -w / 2, -w / 2, w, w);
        ctx.restore();
      }};
    }
    if (has(node, "dot")) return { w: 6, paint(x, y) {
      ctx.fillStyle = color(ink === "warning" ? "warning-dot" : ink);
      ctx.beginPath(); ctx.arc(x + 3, y, 3, 0, Math.PI * 2); ctx.fill();
    }};
    if (has(node, "space")) return { w: 0, flex: true, paint() {} };
    if (node.nodeType === 3) {
      const value = node.textContent.trim();
      const face = `${weight} ${size}px Inter`;
      ctx.font = face;
      const w = ctx.measureText(value).width;
      return { w, paint(x, y, room) {
        ctx.font = face;
        ctx.fillStyle = color(ink);
        let label = value;
        if (room < w - .1) {
          while (label.length && ctx.measureText(label + "…").width > room) label = label.slice(0, -1);
          label += "…";
        }
        ctx.fillText(label, x, y + size * .36);
      }};
    }
    const small = has(node, "small") || (has(node, "status") && !node.closest(".task"));
    const attrs = {
      tone: has(node, "number") ? "secondary" : has(node, "links") ? "muted" : ink,
      size: small ? 11 : has(node, "number") ? 12 : size,
      weight: small ? 400 : has(node, "medium") ? 500 : weight
    };
    const pieces = children(node).map(child => part(child, attrs));
    const gap = has(node, "status") ? 5 : 6;
    const w = pieces.reduce((sum, p) => sum + p.w, 0) + gap * (pieces.length - 1);
    return { w, flex: has(node, "title"), async paint(x, y, room) {
      for (const piece of pieces) {
        await piece.paint(x, y, Math.min(piece.w, room));
        x += piece.w + gap;
      }
    }};
  }

  async function line(node, x, center, right, task = 0) {
    const heading = has(node, "heading");
    const links = has(node, "links");
    const note = has(node, "note");
    const setup = has(node, "setup");
    const gap = has(node, "accord") ? 4 : has(node, "provider") ? 6 : 8;
    const parts = children(node).map(child => {
      const item = part(child, {
        size: setup || note ? 11 : has(node, "accord") || heading || links || task === 2 ? 12 : 13,
        weight: heading || has(node, "accord") || task === 1 ? 500 : 400,
        tone: links && child.nodeName === "BUTTON" ? "link" : note || (links && !setup) || node.closest(".sub .line") && heading ? "muted" :
          heading || setup ? "secondary" : "text"
      });
      if (task === 2 && has(child, "status")) item.w += 4;
      return item;
    });
    let extra = right - x - gap * (parts.length - 1) - parts.reduce((sum, item) => sum + item.w, 0);
    if (extra < 0 && !parts.some(p => p.flex)) throw Error(node.textContent + " exceeds width");
    for (const item of parts) {
      if (links && (parts.length > 1 || node.querySelector("a")) && item === parts.at(-1)) x += extra;
      const room = item.w + (item.flex ? extra : 0);
      if (item.flex && item.w && extra < -1) console.log("Ellipsis", node.textContent.trim());
      await item.paint(x, center, room);
      x += room + gap;
    }
  }

  let y = 34;
  const action = async (node, cy) => part(node.firstElementChild, { tone: "secondary" }).paint(293, cy);
  await action(doc.querySelector("#panelHead .action"), 17);
  async function visit(container, x) {
    for (const node of container.children) {
      if (node.hidden) continue;
      if (has(node, "section")) {
        if (node.previousElementSibling) {
          ctx.fillStyle = token("border-subtle");
          ctx.fillRect(9, y++, 303, 1);
        }
        y += 6;
        await visit(node, x);
        y += 6;
      } else if (has(node, "task")) {
        if (has(node.previousElementSibling || {}, "task")) y += 2;
        await line(node.children[0], x, y + 15, 302, 1);
        await line(node.children[1], x, y + 34, 302, 2);
        y += 48;
      } else if (node.matches(".line,.links,.row,.note")) {
        const item = has(node, "line") ? node.firstElementChild : node;
        const height = has(node, "accord") ? 32 : has(node, "note") ? 22 : 28;
        const tool = node.querySelector(".action");
        if (tool && !has(node, "reveal") && !has(node, "swap")) await action(tool, y + height / 2);
        await line(item, x, y + height / 2, has(item, "provider") ? 280 : tool && !has(node, "swap") ? 274 : 302);
        y += height;
      } else await visit(node, x + (has(node, "sub") ? 18 : 0));
    }
  }
  await visit(doc.querySelector("#sections"), 19);
  const height = Math.max(850, y + 10);
  const output = createCanvas(width * scale, height * scale);
  output.getContext("2d").drawImage(canvas, 0, 0);
  const file = [variant, scenario, theme].join("-") + ".png";
  writeFileSync(path.join(dir, "png", file), output.toBuffer("image/png"));
  console.log(file, y - 34, "px of content");
  window.close();
}

(async () => {
  for (const scenario of ["active", "quiet", "overflow"])
    for (const variant of ["a", "b"])
      for (const theme of ["dark", "light"])
        if (process.argv.slice(2).every(arg => [scenario, variant, theme].includes(arg))) await draw(variant, scenario, theme);
})();
