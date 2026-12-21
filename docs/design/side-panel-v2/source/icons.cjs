const path = require("node:path");
const { renderToStaticMarkup } = require("react-dom/server");
const defs = path.resolve(__dirname, "../../../../node_modules/@phosphor-icons/react/dist/defs");
const icons = {};
for (const spec of `
  ArrowClockwise ArrowLeft ArrowSquareOut ArrowUp CaretDown CaretRight Check CheckCircle:fill
  Cloud File FileImage FileText Folder FolderOpen GearSix GitBranch GitDiff
  GitPullRequest Kanban MagnifyingGlass Microphone Moon NotePencil Paperclip
  Plus PushPin:fill PuzzlePiece SidebarSimple SidebarSimple:fill Square:fill Sun Terminal X
`.trim().split(/\s+/)) {
  const [name, weight = "regular"] = spec.split(":");
  const glyph = require(path.join(defs, name + ".es.js")).default.get(weight);
  if (!glyph) throw new Error(spec);
  icons[spec] = renderToStaticMarkup(glyph);
}
process.stdout.write(JSON.stringify(icons));
