#!/usr/bin/env python3
"""Project files mockups: a project's folder opened from the sidebar (side panel,
an editor, Terminal, Finder) and its file tree in the chat's side panel.
Run:  python3 -I build.py         writes NN-*.html next to this file
      python3 -I build.py --png   also writes png/NN-*.png (headless Chrome, 1440x900 @2x)
Icons are Phosphor (regular), the app's set, read from assets/phosphor-regular.json."""
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))

with open(os.path.join(HERE, "assets", "phosphor-regular.json"), encoding="utf-8") as fh:
    PHOSPHOR = json.load(fh)

# The kit's Spinner: a six-ray star (src/components/ui/spinner.tsx), drawn here mid-turn.
SPINNER_RAYS = "".join(f'<line x1="12" y1="3.5" x2="12" y2="10" transform="rotate({a} 12 12)" opacity="{o}"/>'
                       for a, o in ((0, 1), (60, .85), (120, .7), (180, .55), (240, .4), (300, .3)))
SPRITE = ('<svg width="0" height="0" style="position:absolute">' + "".join(
    f'<symbol id="p-{name}" viewBox="0 0 256 256">{body}</symbol>' for name, body in PHOSPHOR.items())
    + f'<symbol id="spinner" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">{SPINNER_RAYS}</g></symbol>'
    + '<symbol id="arrow" viewBox="0 0 16 16"><path d="M3 2.2v10.6l3-3 2 4.6 1.8-.8-2-4.5h4.3z" fill="#fff" stroke="#000" stroke-width="0.9" stroke-linejoin="round"/></symbol></svg>')


def icon(name, size=14, cls="", style=""):
    c = f' class="{cls}"' if cls else ""
    s = f' style="{style}"' if style else ""
    return f'<svg width="{size}" height="{size}"{c}{s}><use href="#p-{name}"/></svg>'


def side_panel_icon(size=14):
    return icon("SidebarSimple", size, style="transform:scaleX(-1)")


def esc(s):
    return html.escape(s, quote=False)


# ---------------------------------------------------------------- tree data
# (name, kind, children, attrs)  kind: "d" folder, "f" file
# attrs: st "M" modified / "U" new (untracked), ign gitignored, link symlink target, lock unreadable
def d(name, children=None, **attrs):
    return (name, "d", children or [], attrs)


def f(name, **attrs):
    return (name, "f", None, attrs)


FILES_DIR = d("files", [
    f("code-editor.tsx"), f("code-highlight.ts"), f("csv-table.tsx"), f("editor-changes.ts"),
    f("file-changes-card.tsx"), f("file-changes-panel.tsx"), f("file-open-menu.tsx", st="M"),
    f("file-panel-body.tsx"), f("file-panel-context.ts"), f("file-panel-toolbar.tsx"),
    f("file-panel.tsx", st="M"), f("image-viewer.tsx"), f("pdf-view.tsx"),
    f("project-tree-row.tsx", st="U"), f("project-tree.tsx", st="U"),
    f("use-file-document.ts"), f("use-file-open-targets.ts"), f("use-project-tree.ts", st="U"),
])

TREE = [
    d(".agents", [d("skills")]), d(".claude", [d("skills"), f("settings.local.json", ign=True)]),
    d(".codex"), d(".github", [d("workflows")]), d(".history", ign=True), d(".scratch", ign=True),
    d(".worktrees", ign=True), d("assets"), d("dist", ign=True),
    d("docs", [d("design", [d("project-files", [f("README.md", st="U"), f("build.py", st="U")])]), f("parity-requirements.md")]),
    d("node_modules", ign=True), d("screenshots"), d("scripts", [d("perf", st="U")]), d("signed", ign=True),
    d("src", [
        d("components"), d("hub"), d("lib"), d("machine"), d("main"), d("mobile"), d("preload"),
        d("renderer", [
            d("app"), d("assets"),
            d("components", [d("artifacts"), d("chat"), FILES_DIR, d("primitives"), d("shell"), d("terminal")]),
            d("lib"), d("styles", [d("views", [f("file-panel.css", st="M")])]), f("App.tsx"),
        ]),
        d("shared"),
    ]),
    f(".DS_Store", ign=True), f(".env.local", ign=True), f(".env.local.example"), f(".gitignore"),
    f("AGENTS.md"), f("CLAUDE.local.md", ign=True), f("CLAUDE.md"), f("KNOWN_ISSUES.md"), f("LICENSE"),
    f("Makefile"), f("README.md"), f("SECURITY.md"), f("components.json"), f("forge.config.ts"),
    f("index.html"), f("package-lock.json"), f("package.json", st="M"), f("tsconfig.json"),
    f("tsconfig.main.json"), f("vite.config.mts"),
]

EXPANDED_DEFAULT = {"src", "src/renderer", "src/renderer/components", "src/renderer/components/files"}

EXT_ICON = {
    "ts": "FileTs", "mts": "FileTs", "tsx": "FileTsx", "md": "FileMd", "css": "FileCss", "js": "FileJs",
    "mjs": "FileJs", "json": "FileCode", "html": "FileCode", "py": "FileCode", "png": "FileImage",
    "svg": "FileImage", "pdf": "FilePdf", "zip": "FileZip", "csv": "FileCsv", "plist": "FileCode",
}


def file_icon(name):
    ext = name.rsplit(".", 1)[-1].lower() if "." in name.lstrip(".") else ""
    return EXT_ICON.get(ext, "FileText" if ext in ("txt", "") and not name.startswith(".") else "File")


def has_changes(node):
    name, kind, children, attrs = node
    if attrs.get("st"):
        return attrs["st"]
    for child in children or []:
        found = has_changes(child)
        if found:
            return found
    return None


def flatten(nodes, expanded, depth=0, prefix="", inherited_ign=False):
    rows = []
    for node in nodes:
        name, kind, children, attrs = node
        path = f"{prefix}{name}"
        ign = inherited_ign or attrs.get("ign", False)
        is_open = kind == "d" and path in expanded
        rows.append({"path": path, "name": name, "kind": kind, "depth": depth, "open": is_open,
                     "attrs": attrs, "ign": ign, "changes": has_changes(node) if kind == "d" else None})
        if is_open:
            rows.extend(flatten(children, expanded, depth + 1, path + "/", ign))
    return rows


def tree_row(r, cls="", end="", name_html=None):
    kind, depth, attrs = r["kind"], r["depth"], r["attrs"]
    classes = ["row", "dir" if kind == "d" else "file"]
    st = attrs.get("st") if kind == "f" else None
    if st == "M":
        classes.append("mod")
    elif st == "U":
        classes.append("new")
    if r["ign"]:
        classes.append("ign")
    if cls:
        classes.append(cls)
    guides = "".join(f'<i class="guide" style="left:{12 + 12 * k}px"></i>' for k in range(depth))
    if kind == "d":
        chev = f'<span class="chev{" open" if r["open"] else ""}">{icon("CaretRight", 12)}</span>'
        ic = icon("FolderSimpleLock" if attrs.get("lock") else "FolderSimple", 14, "fic")
    else:
        chev = '<span class="chev"></span>'
        ic = icon(file_icon(r["name"]), 14, "fic")
    tail = end
    if not tail:
        if st:
            tail = f'<span class="st">{st}</span>'
        elif kind == "d" and r["changes"] and not r["open"] and not r["ign"]:
            tail = f'<i class="dot {"mod" if r["changes"] == "M" else "new"}"></i>'
        elif kind == "d" and r["changes"] and r["open"]:
            tail = ""
    if attrs.get("link"):
        tail = f'<span class="link-to">{icon("LinkSimple", 12)}</span><span class="link-to">{esc(attrs["link"])}</span>' + tail
    nm = name_html if name_html is not None else esc(r["name"])
    return (f'<div class="{" ".join(classes)}" style="padding-left:{4 + 12 * depth}px">{guides}{chev}{ic}'
            f'<span class="nm">{nm}</span><span class="end">{tail}</span></div>')


def tree_html(expanded=EXPANDED_DEFAULT, states=None, limit=None, start=0, nodes=TREE, extra=None):
    states = states or {}
    rows = flatten(nodes, expanded)
    out = []
    for r in rows[start:(start + limit) if limit else None]:
        spec = states.get(r["path"], "")
        if isinstance(spec, dict):
            out.append(tree_row(r, spec.get("cls", ""), spec.get("end", ""), spec.get("name")))
        else:
            out.append(tree_row(r, spec))
        if extra and r["path"] in extra:
            out.append(extra[r["path"]])
    return "".join(out)


def note_row(depth, text, cls="note-row"):
    guides = "".join(f'<i class="guide" style="left:{12 + 12 * k}px"></i>' for k in range(depth))
    return f'<div class="row {cls}" style="padding-left:{4 + 12 * depth + 18}px">{guides}{text}</div>'


# ---------------------------------------------------------------- chrome
CHATS = [
    ("Ссылки на файлы в ответах", "2m", True),
    ("Дерево файлов проекта", "1h", False),
    ("Медленная отмена", "3h", False),
    ("Grok на облачных машинах", "1d", False),
]


def sidebar(proj_state="", menu_btn_on=False):
    """proj_state: "" | "hover" | "menu-open" for the ai-consensus row."""
    rows = [
        f'<div class="search">{icon("MagnifyingGlass", 14)}<span>Search chats</span><kbd>⌘K</kbd></div>',
        f'<div class="srow">{icon("NotePencil", 14, "ic")}<span class="lbl">New chat</span></div>',
        f'<div class="srow">{icon("Files", 14, "ic")}<span class="lbl">Tasks</span></div>',
        '<div class="slabel">Projects</div>',
    ]
    hover_btns = ""
    if proj_state:
        hover_btns = (f'<span class="hbtn{" on" if menu_btn_on else ""}">{icon("DotsThree", 14)}</span>'
                      f'<span class="hbtn">{icon("Plus", 14)}</span>')
    caret_open = f'<svg width="14" height="14" class="caret" style="transform:rotate(90deg)"><use href="#p-CaretRight"/></svg>'
    rows.append(f'<div class="srow proj {proj_state}">{icon("FolderSimple", 14, "ic")}<span class="lbl" style="flex:0 1 auto">ai-consensus</span>{caret_open}<span class="grow"></span>{hover_btns}</div>')
    for title, when, active in CHATS:
        rows.append(f'<div class="srow cr{" active" if active else ""}"><span class="lbl">{esc(title)}</span><span class="time">{when}</span></div>')
    rows.append('<div class="srow cr" style="color:var(--ui-text-3);font-size:12px">Show 12 more</div>')
    for name in ("renameclick", "app-peers", "houndy"):
        rows.append(f'<div class="srow proj">{icon("FolderSimple", 14, "ic")}<span class="lbl" style="flex:0 1 auto">{name}</span>{icon("CaretRight", 14, "caret")}</div>')
    rows.append(f'<div class="srow proj">{icon("ChatCircle", 14, "ic")}<span class="lbl" style="flex:0 1 auto">No project</span>{icon("CaretRight", 14, "caret")}</div>')
    rows.append(f'<div class="sfoot"><div class="srow">{icon("GearSix", 14, "ic")}<span class="lbl">Settings</span></div></div>')
    return f'<aside class="sidebar">{"".join(rows)}</aside>'


def topbar(title="Ссылки на файлы в ответах", files="", extra=""):
    """files: "" | "on" | "hover" | "off" (chat without a project)."""
    files_btn = f'<span class="ib {files}">{icon("FolderSimple", 16)}</span>'
    return (f'<header class="topbar"><span class="title">{esc(title)}</span><span class="grow"></span>'
            f'{files_btn}<span class="ib">{icon("TerminalWindow", 16)}</span>'
            f'<span class="ib">{side_panel_icon(16)}</span>{extra}</header>')


MARK = {"claude": "assets/claude-avatar.png", "codex": "assets/codex-cli.svg"}


def timeline():
    return f"""<div class="timeline"><div class="reading">
  <div class="bubble">Длинный путь в заголовке файловой панели обрезается с конца, имени файла не видно. Поправь</div>
  <div class="reply"><div class="meta"><span class="mark"><img src="{MARK["claude"]}" alt=""></span><strong>builder</strong><span>Claude Code</span><span>14:32</span></div>
    <p>Готово: путь теперь обрезается с начала, имя файла видно всегда. Поменял <code>file-panel.tsx</code> и <code>file-panel.css</code>, проверил в приложении на пути из 14 папок.</p>
    <p class="worked">Worked for 4m</p></div>
  <div class="bubble">Ок. Покажи, где ещё используется PanelFrame</div>
  <div class="reply"><div class="meta"><span class="mark"><img src="{MARK["codex"]}" alt=""></span><strong>reviewer</strong><span>Codex</span><span>14:36</span></div>
    <p>В трёх местах: <code>file-panel.tsx</code> (файл и картинка), <code>file-changes-panel.tsx</code> (Review) и <code>chat-side-panel.tsx</code> (заглушка без файла). Везде заголовок один и тот же, так что правка покрывает все три.</p>
    <p class="worked">Worked for 52s</p></div>
</div></div>"""


def composer(draft=None):
    inner = f'<div class="draft">{draft}</div>' if draft else '<div class="ph">Reply…</div>'
    return f'<div class="composer">{inner}<div class="row"><span>Opus 5.5, high</span><span class="grow"></span><span>Auto</span></div></div>'


def page(title, panel="", overlay="", sidebar_html=None, topbar_html=None, composer_html=None):
    return f"""<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="mock.css"><title>{esc(title)}</title></head>
<body>{SPRITE}<div class="app">{sidebar_html or sidebar()}<main class="workspace"><section class="chat">
{topbar_html or topbar(files="on" if panel else "")}{timeline()}{composer_html or composer()}</section>{panel}</main>{overlay}</div></body></html>"""


def board(title, lead, cells_html, cls=""):
    return f"""<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="mock.css"><title>{esc(title)}</title></head>
<body>{SPRITE}<div class="board"><h1>{esc(title)}</h1><p class="lead">{lead}</p><div class="cells {cls}">{cells_html}</div></div></body></html>"""


def cell(cap, how, body):
    return f'<div class="cell"><div class="cap">{cap}</div><div class="how">{how}</div>{body}</div>'


# ---------------------------------------------------------------- panel parts
PROJECT_PATH = "~/WebstormProjects/ai-consensus"


def tree_head(title="ai-consensus", filter_on=False, back=False, close=True, extra_actions=""):
    back_html = f'<span class="ib">{icon("ArrowLeft", 16)}</span>' if back else ""
    actions = (f'<span class="ib{" on" if filter_on else ""}">{icon("MagnifyingGlass", 14)}</span>'
               f'<span class="ib">{icon("ArrowsInLineVertical", 14)}</span>'
               f'<span class="ib">{icon("ArrowSquareOut", 14)}</span>{extra_actions}')
    close_html = f'<span class="ib">{icon("X", 14)}</span>' if close else ""
    return (f'<div class="ph-row{" with-back" if back else ""}">{back_html}<span class="ph-title">{esc(title)}</span>'
            f'{actions}{close_html}</div>')


def tree_sub(path=PROJECT_PATH, branch="beta"):
    br = f'<span class="branch">{icon("GitBranch", 12)}{esc(branch)}</span>' if branch else ""
    return f'<div class="sub"><span class="path"><bdi>{esc(path)}</bdi></span>{icon("Copy", 12)}{br}</div>'


def files_panel(body, width=420, head=None, sub=None, between=""):
    return (f'<aside class="panel" style="width:{width}px">{head or tree_head()}{sub or tree_sub()}{between}'
            f'<div class="tree">{body}</div></aside>')


def menu(items, x, y, width=None):
    out = []
    for item in items:
        if item == "-":
            out.append('<div class="msep"></div>')
            continue
        if item[0] == "label":
            out.append(f'<div class="mlabel">{item[1]}</div>')
            continue
        ic, label, kb, state = (list(item) + ["", ""])[:4]
        ic_html = side_panel_icon(16) if ic == "SidePanel" else icon(ic, 16)
        kb_html = f'<span class="kb">{kb}</span>' if kb else ""
        out.append(f'<div class="mi {state}">{ic_html}<span>{esc(label)}</span>{kb_html}</div>')
    w = f"min-width:{width}px;" if width else ""
    return f'<div class="menu" style="left:{x}px;top:{y}px;{w}">{"".join(out)}</div>'


EDITORS = [("Code", "Open in Cursor"), ("Code", "Open in Visual Studio Code"), ("Code", "Open in WebStorm")]

PROJECT_MENU = [("SidePanel", "Open in side panel", "⇧⌘E")] + EDITORS + [
    ("TerminalWindow", "Open in Terminal"), ("FolderOpen", "Open in Finder"), "-",
    ("Copy", "Copy path"), "-", ("Plus", "New chat")]

FILE_MENU = [("SidePanel", "Open in side panel")] + EDITORS + [
    ("ArrowSquareOut", "Open with default app"), "-", ("FolderOpen", "Reveal in Finder"),
    ("Copy", "Copy path"), ("Copy", "Copy relative path"), "-", ("At", "Add to chat")]

FOLDER_MENU = EDITORS + [("TerminalWindow", "Open in Terminal"), ("FolderOpen", "Reveal in Finder"), "-",
                         ("Copy", "Copy path"), ("Copy", "Copy relative path")]


def with_state(items, label, state):
    return [(i[0], i[1], i[2] if len(i) > 2 else "", state) if i != "-" and i[1] == label else i for i in items]


def note(x, y, text, w=260):
    return f'<div class="note" style="left:{x}px;top:{y}px;max-width:{w}px">{text}</div>'


def pointer(x, y):
    return f'<svg class="cursor" style="left:{x}px;top:{y}px" width="18" height="22"><use href="#arrow"/></svg>'


def tip(x, y, text):
    return f'<div class="tip" style="left:{x}px;top:{y}px">{esc(text)}</div>'


def variant(text):
    return f'<div class="variant">{text}</div>'


# ---------------------------------------------------------------- code
def hl(s):
    out, i = [], 0
    token = re.compile(r'(//.*$|/\*\*?.*?(?:\*/|$))|("(?:[^"\\]|\\.)*")|\b(import|from|export|function|const|return|if|interface)\b|\b([A-Z][A-Za-z]+)\b|\b([a-z][A-Za-z]+)(?=\()')
    for m in token.finditer(s):
        out.append(esc(s[i:m.start()]))
        text = esc(m.group(0))
        cls = "sx-c" if m.group(1) else "sx-s" if m.group(2) else "sx-k" if m.group(3) else "sx-t" if m.group(4) else "sx-f"
        out.append(f'<span class="{cls}">{text}</span>')
        i = m.end()
    out.append(esc(s[i:]))
    return "".join(out)


CODE = [
    (138, "", "/** A local file in the side panel. */"),
    (139, "", "export function FilePanel(props: {"),
    (140, "", "  conversationId: string;"),
    (141, "", "  target: PanelFileTarget;"),
    (142, "", "  onClose: () => void;"),
    (143, "", "  back?: PanelBackAction;"),
    (144, "", "  sharedResize?: SharedSidePanelResize;"),
    (145, "", "  openOutside: (target: FileTarget, action: LocalFileOpenAction) => void;"),
    (146, "", "  change?: FileChangeStep;"),
    (147, "", "}): JSX.Element {"),
    (148, "", "  const document = useFileDocument(props.conversationId, props.target.path);"),
    (149, "", "  const view = useFilePanelMode(document, props.target.line, props.change?.file);"),
    (150, "", "  const preview = document.preview;"),
    (151, "m", "  const title = props.target.displayTitle ?? fileBasename(preview?.realPath);"),
    (152, "a", "  // The end of a long path stays visible: the name is what tells files apart."),
    (153, "m", "  const subtitle = props.target.displayTitle ? undefined : preview?.absolutePath;"),
    (154, "", "  return ("),
    (155, "", "    <PanelFrame"),
    (156, "", "      title={title}"),
    (157, "", "      subtitle={subtitle}"),
    (158, "", "      copyText={subtitle}"),
    (159, "", "      status={saveStatus(document)}"),
    (160, "", "      back={props.back}"),
    (161, "", "      sharedResize={props.sharedResize}"),
    (162, "", "      onClose={props.onClose}"),
    (163, "", "      actions={("),
    (164, "", "        <FileOpenMenu"),
    (165, "", "          label={`Open ${title} in…`}"),
    (166, "", "          testId=\"file-panel-open-in\""),
    (167, "", "          onSelect={(action) => openOutside(action)}"),
    (168, "", "        />"),
    (169, "", "      )}"),
    (170, "", "    >"),
    (171, "", "      <div className=\"file-panel-content\">"),
    (172, "", "        <FilePanelToolbar modes={view.modes} mode={view.mode} />"),
    (173, "", "        <FileNotices document={document} />"),
    (174, "", "        <FilePanelBody document={document} mode={view.mode} />"),
    (175, "", "      </div>"),
    (176, "", "    </PanelFrame>"),
    (177, "", "  );"),
    (178, "", "}"),
]


def code_html(rows=CODE):
    out = []
    for no, bar, text in rows:
        out.append(f'<div class="ln"><span class="no">{no}</span><span class="bar {bar}"></span><span class="txt">{hl(text)}</span></div>')
    return f'<div class="code">{"".join(out)}</div>'


def mode_toolbar():
    return (f'<div class="toolbar"><span class="iseg"><span class="ibtn">{icon("GitDiff", 14)}</span>'
            f'<span class="ibtn on">{icon("Code", 14)}</span></span></div>')


FILE_ABS = "~/WebstormProjects/ai-consensus/src/renderer/components/files/file-panel.tsx"


def file_panel(width, sub_html, back=True, status="Saved"):
    back_html = f'<span class="ib hover">{icon("ArrowLeft", 16)}</span>' if back else ""
    head = (f'<div class="ph-row{" with-back" if back else ""}">{back_html}<span class="ph-title">file-panel.tsx</span>'
            f'<span class="ph-status">{status}</span><span class="ib">{icon("ArrowSquareOut", 14)}</span>'
            f'<span class="ib">{icon("X", 14)}</span></div>')
    return f'<aside class="panel" style="width:{width}px">{head}{sub_html}{mode_toolbar()}{code_html()}</aside>'


def crumbs_sub(open_index=None):
    parts = ["ai-consensus", "src", "renderer", "components", "files", "file-panel.tsx"]
    out = []
    for i, p in enumerate(parts):
        cls = "crumb" + (" open" if i == open_index else "") + (" last" if i == len(parts) - 1 else "")
        out.append(f'<span class="{cls}">{esc(p)}</span>')
        if i < len(parts) - 1:
            out.append(f'<span class="sep">{icon("CaretRight", 10)}</span>')
    return f'<div class="sub"><span class="crumbs">{"".join(out)}</span><span class="grow"></span>{icon("Copy", 12)}</div>'


# ---------------------------------------------------------------- screens
def s01_project_menu():
    items = with_state(PROJECT_MENU, "Open in side panel", "hover")
    overlay = (menu(items, 176, 160, 250) + pointer(206, 150)
               + note(448, 132, "Правый клик по проекту (или <b>…</b> при наведении) открывает тот же список, что и <b>Open in…</b> у файлов: боковая панель, установленные редакторы, Terminal, Finder. Плюс <b>Copy path</b> и <b>New chat</b>.", 300)
               + note(448, 300, "<b>Open in side panel</b> показывает дерево проекта справа. Если открыт чат другого проекта, сначала открывается последний чат этого проекта: дерево всегда принадлежит открытому чату, как окно IDE своей папке.", 300)
               + note(448, 452, "<b>Open in Terminal</b> открывает вкладку во встроенной панели терминала (Ctrl+`) в папке проекта. У группы <b>No project</b> этого меню нет.", 300))
    return page("01 Project menu in the sidebar", overlay=overlay, sidebar_html=sidebar("menu-open", menu_btn_on=False))


def s02_files_panel():
    states = {"src/renderer/components/files/file-panel.tsx": "hover",
              "src/renderer/components/files/file-open-menu.tsx": "focus"}
    panel = files_panel(tree_html(states=states, start=8), width=440)
    overlay = (note(470, 560, "Кнопка <b>Project files</b> (⇧⌘E) в шапке чата рядом с Terminal открывает дерево проекта этого чата. Ширина панели общая с файлом и артефактами (460 по умолчанию).", 300)
               + note(700, 116, "Папки первыми, естественная сортировка, dot-файлы видны, <b>.git</b> скрыт. Игнорируемые git (dist, node_modules, .env.local) приглушены. Изменённые: имя и <b>M</b> жёлтым, новые: <b>U</b> зелёным; у свёрнутой папки с изменениями точка.", 280)
               + note(700, 330, "Строки 24 px, отступ 12 px на уровень, тонкие направляющие. Наведение: мягкий фон; рамка фокуса: клавиатура (стрелки, ←/→ сворачивают и раскрывают, Enter открывает, набор букв прыгает к имени).", 280)
               + pointer(1132, 836))
    return page("02 Project files in the side panel", panel=panel, overlay=overlay,
                topbar_html=topbar(files="on"))


def s03_row_menu():
    states = {"src/renderer/components/files/file-panel.tsx": "ctx"}
    panel = files_panel(tree_html(states=states, start=8), width=440)
    items = with_state(FILE_MENU, "Add to chat", "hover")
    overlay = (menu(items, 1104, 462, 236) + pointer(1104, 834)
               + note(470, 404, "Одно контекстное меню на всё дерево (делегирование событий, как у чатов в сайдбаре). У файла: панель, редакторы, приложение по умолчанию, Finder, оба пути и <b>Add to chat</b>: вставляет файл в поле ввода как упоминание <span class=\"mention\">@src/…/file-panel.tsx</span>.", 300)
               + note(470, 590, "У папки: редакторы, <b>Open in Terminal</b>, Finder, Copy path, Copy relative path. Add to chat в v1 только для файлов: упоминания сейчас принимают файлы, не папки.", 300))
    return page("03 Row menu", panel=panel, overlay=overlay, topbar_html=topbar(files="on"))


def s04a_file_instead():
    sub = f'<div class="sub"><span class="path"><bdi>{esc(FILE_ABS)}</bdi></span>{icon("Copy", 12)}</div>'
    panel = file_panel(460, sub)
    overlay = (variant("Вариант A: файл вместо дерева")
               + tip(745, 92, "Back to project files")
               + note(470, 520, "Клик по файлу открывает его в той же панели (как файл из ссылки), стрелка назад возвращает дерево с теми же раскрытыми папками, выделением и прокруткой. Это уже существующий паттерн <b>Back to thread</b>, <b>Back to side panel</b>.", 300)
               + note(470, 690, "Минус: не видно, где файл, а соседний файл открывается только через назад и ещё клик.", 300))
    return page("04a Variant A: the file replaces the tree", panel=panel, overlay=overlay, topbar_html=topbar(files="on"))


def s04b_file_beside():
    states = {"src/renderer/components/files/file-panel.tsx": "sel"}
    tree = tree_html(states=states, start=14)
    fcol = (f'<div class="fcol"><div class="fhead">{icon("FileTsx", 14, "muted")}<span class="nm">file-panel.tsx</span>'
            f'<span class="ph-status" style="margin-left:6px">Saved</span><span class="grow"></span>'
            f'<span class="ib xs">{icon("ArrowSquareOut", 14)}</span><span class="ib xs">{icon("X", 14)}</span></div>'
            f'{mode_toolbar()}{code_html()}</div>')
    panel = (f'<aside class="panel" style="width:800px">{tree_head()}{tree_sub()}'
             f'<div class="split"><div class="tcol"><div class="tree">{tree}</div></div>{fcol}</div></aside>')
    overlay = (variant("Вариант B: дерево и файл рядом")
               + note(250, 560, "Как в IDE: дерево слева, файл справа, в одной панели. Нужна ширина около 800 px: на экране 1440 чату остаётся ~390 px при минимуме 400 (<b>CHAT_MAIN_MIN_WIDTH</b>). Подходит только для широкой панели или большого экрана.", 300))
    return page("04b Variant B: tree and file side by side", panel=panel, overlay=overlay, topbar_html=topbar(files="on"))


def s04c_path_bar():
    panel = file_panel(460, crumbs_sub(open_index=4))
    files_rows = [("file-changes-card.tsx", ""), ("file-changes-panel.tsx", ""), ("file-open-menu.tsx", "M"),
                  ("file-panel-body.tsx", ""), ("file-panel-context.ts", ""), ("file-panel-toolbar.tsx", ""),
                  ("file-panel.tsx", "M"), ("image-viewer.tsx", ""), ("pdf-view.tsx", ""), ("project-tree.tsx", "U")]
    items = [("label", "files")]
    for name, st in files_rows:
        state = "check hover" if name == "file-panel.tsx" else ""
        items.append((file_icon(name), name, st, state))
    items += ["-", (("FolderSimple"), "Show in project files", "", "")]
    overlay = (variant("Вариант C: A + строка пути (рекомендую)")
               + menu(items, 1120, 108, 250)
               + pointer(1140, 96)
               + note(470, 470, "Подзаголовок с путём превращается в строку пути от корня проекта: каждый сегмент открывает список своей папки, текущий файл отмечен. Соседний файл открывается в один клик, не теряя место. Высота панели та же: путь и так был отдельной строкой.", 300)
               + note(470, 660, "Стрелка назад, как в A, возвращает дерево как было. <b>Show in project files</b> открывает дерево и подсвечивает файл (VS Code: Reveal in Explorer).", 300))
    return page("04c Variant C: the file with a path bar", panel=panel, overlay=overlay, topbar_html=topbar(files="on"))


def s05_filter():
    def hi(name, q="panel"):
        i = name.lower().find(q)
        if i < 0:
            return esc(name)
        return esc(name[:i]) + f"<b>{esc(name[i:i + len(q)])}</b>" + esc(name[i + len(q):])

    def frow(depth, name, kind="f", st=None, sel=False, compact_dir=None):
        attrs = {"st": st} if st else {}
        r = {"path": name, "name": name, "kind": kind, "depth": depth, "open": True, "attrs": attrs, "ign": False, "changes": None}
        name_html = hi(name)
        if compact_dir:
            name_html = f'<span class="dir-part">{esc(compact_dir)}/</span>{hi(name)}'
        return tree_row(r, "sel" if sel else "", name_html=name_html)

    rows = [
        frow(0, "docs/design/side-panel", "d"), frow(1, "side-panel.html"),
        frow(0, "src/renderer/components", "d"),
        frow(1, "chat", "d"), frow(2, "chat-accord-panel.tsx"), frow(2, "chat-members-panel.tsx"),
        frow(2, "chat-side-panel.tsx"), frow(2, "chat-thread-panel.tsx"), frow(2, "use-chat-right-panel.ts"),
        frow(1, "files", "d"), frow(2, "file-changes-panel.tsx"), frow(2, "file-panel-body.tsx"),
        frow(2, "file-panel-context.ts"), frow(2, "file-panel-toolbar.tsx"), frow(2, "file-panel.tsx", st="M", sel=True),
        frow(1, "terminal", "d"), frow(2, "terminal-panel-resize.ts"), frow(2, "terminal-panel.tsx"),
        frow(0, "src/renderer/styles/views", "d"), frow(1, "file-panel.css", st="M"),
        frow(1, "side-panel.css"),
    ]
    filt = (f'<div class="filter"><span class="box focus">{icon("MagnifyingGlass", 14, "ic")}<span>panel</span>'
            f'<span class="caret"></span><span class="grow"></span>{icon("X", 12, "ic")}</span><span class="count">23 files</span></div>')
    foot = '<div class="tree-foot">Ignored files (node_modules, dist) are not searched.</div>'
    panel = (f'<aside class="panel" style="width:420px">{tree_head(filter_on=True)}{tree_sub()}{filt}'
             f'<div class="tree">{"".join(rows)}</div>{foot}</aside>')
    overlay = (note(470, 300, "<b>⌥⌘F</b> или лупа открывает фильтр. Ищет по всему проекту, не только по раскрытым папкам: список файлов из того же индекса, что и @-упоминания (<b>git ls-files</b>, кэш до смены индекса), сопоставление в main, в окно приходят первые 500 совпадений.", 300)
               + note(470, 500, "Результат деревом: цепочки папок с одним ребёнком сжаты в одну строку, совпадение подсвечено. Enter открывает выделенный файл, Esc очищает и возвращает прежние раскрытые папки и прокрутку.", 300))
    return page("05 Filter", panel=panel, overlay=overlay, topbar_html=topbar(files="on"))


def mini_tree(body, head=None, sub=None, between="", tall=False, foot=""):
    return (f'<div class="mini{" tall" if tall else ""}">{head or tree_head(close=True)}{sub or tree_sub()}{between}'
            f'<div class="tree">{body}</div>{foot}</div>')


def s06_tree_states():
    small = {"src"}
    # root loading: header known at once, body empty for 400 ms, then the loading line
    c1 = cell("Root loading", "Header at once (the name and path are known). The body stays empty for 400 ms, then the loading line runs along its top. No placeholder rows, no text over content.",
              mini_tree("", between='<div class="loadbar"></div>'))
    # slow folder
    slow_nodes = [d(".github"), d("assets"), d("dist", ign=True), d("docs"), d("node_modules", ign=True), d("screenshots"), d("scripts"), d("src"), f(".gitignore"), f("AGENTS.md")]
    spin = '<span class="spin"><svg width="12" height="12"><use href="#spinner"/></svg></span>'
    rows = tree_html(expanded={"node_modules"}, nodes=slow_nodes, states={"node_modules": {"cls": "hover", "end": spin}})
    c2 = cell("Slow folder", "The caret turns at once (the press shows in the control). After 400 ms the kit's 12 px spinner at the row's end; the children replace it when they come.",
              mini_tree(rows))
    # empty folder + unreadable
    empty_nodes = [d("assets", [d("fonts", []), d("icons")]), d("build", [d("cache", lock=True)]), d("docs"), f("README.md")]
    body = tree_html(expanded={"assets", "assets/fonts", "build", "build/cache"}, nodes=empty_nodes,
                     extra={"assets/fonts": note_row(2, "Empty"),
                            "build/cache": note_row(2, f"{icon('Lock', 12)}&nbsp;Cannot open: permission denied", "note-row err")})
    c3 = cell("Empty folder, folder it cannot read", "One quiet line in place of the children. A folder it cannot read gets the lock icon and the reason inline; the rest of the tree works.",
              mini_tree(body))
    # huge folder
    huge = [d("fixtures", [f(f"case-{i:05d}.json") for i in range(9993, 10001)])]
    body = tree_html(expanded={"fixtures"}, nodes=huge).replace('style="padding-left:4px"><span class="chev open">', 'style="padding-left:4px;display:none"><span class="chev open">', 1)
    body += note_row(1, "Show the next 10,000 (32,418 left)", "more")
    c4 = cell("Folder with 42,418 files", "Read whole in main (10k entries: about 20 ms), sent 10,000 rows at a time. The list is virtual, so 10,000 rows draw like 30. The filter covers all of them.",
              mini_tree(body))
    # symlinks
    link_nodes = [d("packages", [d("shared", link="../../shared"), d("app", [d("node_modules", ign=True), d("self", link="..  (a folder above)")]), f("tsconfig.base.json", link="../tsconfig.json")]), f("package.json")]
    body = tree_html(expanded={"packages", "packages/app"}, nodes=link_nodes)
    c5 = cell("Links", "A link shows where it points. A link to a folder opens like a folder; one that points to a folder above it never expands (no loops). A broken link is dimmed with \"Target not found\".",
              mini_tree(body))
    # filter no results
    filt = (f'<div class="filter"><span class="box focus">{icon("MagnifyingGlass", 14, "ic")}<span>zzq</span>'
            f'<span class="caret"></span><span class="grow"></span>{icon("X", 12, "ic")}</span><span class="count">0 files</span></div>')
    c6 = cell("Filter with no results", "The tree area says so in one line; Esc or the cross clears it and the tree comes back as it was.",
              f'<div class="mini">{tree_head(filter_on=True)}{tree_sub()}{filt}<div class="empty"><div class="p">No files match "zzq".</div><div class="p" style="font-size:12px">Ignored files (node_modules, dist) are not searched.</div></div></div>')
    # binary file
    binary = (f'<div class="mini"><div class="ph-row with-back"><span class="ib">{icon("ArrowLeft", 16)}</span><span class="ph-title">app-icon.icns</span>'
              f'<span class="ib">{icon("ArrowSquareOut", 14)}</span><span class="ib">{icon("X", 14)}</span></div>'
              f'<div class="sub"><span class="path"><bdi>~/WebstormProjects/ai-consensus/assets/app-icon.icns</bdi></span>{icon("Copy", 12)}</div>'
              f'<div class="empty">{icon("File", 16, "ic")}<div class="h">This file cannot be shown here</div><div class="p">Binary file, 1.2 MB.</div><span class="btn">{icon("ArrowSquareOut", 14)}Open with default app</span></div></div>')
    c7 = cell("Binary file", "The file panel's own state for a kind it cannot show (unchanged). Images, PDF, Markdown, CSV and HTML open as today.", binary)
    # live updates
    live = tree_html(expanded={"src", "src/renderer", "src/renderer/components", "src/renderer/components/files"}, start=35, limit=10,
                     states={"src/renderer/components/files/project-tree-row.tsx": "hover"})
    c8 = cell("Files change on disk", "Rows appear and go in sorted order with no animation; the first visible row stays where it was, so nothing moves under the pointer. Status letters follow in about a second.",
              mini_tree(live))
    return board("Tree states", "Each state at the panel's width. Timings: nothing is shown for the first 400 ms of any wait (the kit's LOADING_DELAY_MS); a longer wait gets the loading line or a row spinner.",
                 c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8)


def s07_project_states():
    missing = (f'<div class="mini">{tree_head()}<div class="sub"><span class="path"><bdi>{PROJECT_PATH}</bdi></span>{icon("Copy", 12)}</div>'
               f'<div class="empty">{icon("FolderSimpleDashed", 16, "ic")}<div class="h">Folder not found</div>'
               f'<span class="path">{PROJECT_PATH}</span><div class="p">It was moved, renamed or deleted, or this chat was started on another computer.</div>'
               f'<span class="btn">{icon("ArrowClockwise", 14)}Try again</span></div></div>')
    c1 = cell("Project folder missing", "The panel says it once, with the path. The sidebar menu keeps Copy path and New chat; editors, Terminal and Finder are disabled.", missing)
    bar = (f'<div class="mini chatbar" style="padding:0;position:relative;height:150px"><header class="topbar" style="padding-left:14px">'
           f'<span class="title">Вопрос про лицензии</span><span class="grow"></span><span class="ib off hover">{icon("FolderSimple", 16)}</span>'
           f'<span class="ib">{icon("TerminalWindow", 16)}</span><span class="ib">{side_panel_icon(16)}</span></header>'
           f'{tip(110, 52, "This chat has no project folder")}</div>')
    c2 = cell("Chat without a project", "The Project files button stays in its place, disabled, with the reason in its tooltip. The No project group in the sidebar has no folder menu.", bar)
    deleted = (f'<div class="mini"><div class="ph-row with-back"><span class="ib">{icon("ArrowLeft", 16)}</span><span class="ph-title">old-notes.md</span>'
               f'<span class="ib">{icon("ArrowSquareOut", 14)}</span><span class="ib">{icon("X", 14)}</span></div>'
               f'<div class="sub"><span class="path"><bdi>~/WebstormProjects/ai-consensus/docs/old-notes.md</bdi></span>{icon("Copy", 12)}</div>'
               f'<div style="padding:10px 14px;color:var(--ui-text-3);font-size:12.5px">This file was deleted on disk.</div>'
               f'<div class="code" style="opacity:.55">{"".join(f"<div class=ln><span class=no>{i}</span><span class=bar></span><span class=txt>{t}</span></div>" for i, t in enumerate(["# Old notes", "", "- Keep the panel width shared", "- Filter covers the whole project"], 1))}</div></div>')
    c3 = cell("The open file was deleted", "The file panel's own notice (unchanged); unsaved edits stay with Copy text. Its row leaves the tree; Back still returns to the tree.", deleted)
    menu_missing = (f'<div class="mini" style="background:var(--ui-bg-sidebar);overflow:visible">'
                    + menu([("label", "Folder not found on this computer"), ("SidePanel", "Open in side panel", "⇧⌘E")]
                           + [(i[0], i[1], "", "dis") for i in EDITORS]
                           + [("TerminalWindow", "Open in Terminal", "", "dis"), ("FolderOpen", "Open in Finder", "", "dis"), "-",
                              ("Copy", "Copy path"), "-", ("Plus", "New chat")], 12, 12, 250) + '</div>')
    c4 = cell("Sidebar menu, folder missing", "One line on top says why; what cannot work is disabled, not hidden, so the menu keeps its shape.", menu_missing)
    hover_row = (f'<div class="mini chatbar" style="height:150px;background:var(--ui-bg-sidebar);padding:10px 8px">'
                 f'<div class="srow proj hover">{icon("FolderSimple", 14, "ic")}<span class="lbl" style="flex:0 1 auto">ai-consensus</span>'
                 f'<svg width="14" height="14" class="caret" style="transform:rotate(90deg)"><use href="#p-CaretRight"/></svg><span class="grow"></span>'
                 f'<span class="hbtn on">{icon("DotsThree", 14)}</span><span class="hbtn">{icon("Plus", 14)}</span></div>'
                 f'<div class="srow cr active"><span class="lbl">Ссылки на файлы в ответах</span><span class="time">2m</span></div>'
                 f'{tip(236, 50, "More actions")}</div>')
    c5 = cell("Sidebar project row on hover", "The row shows <b style=\"color:var(--ui-text-2);font-weight:500\">…</b> before its New chat button; it opens the same menu as a right click, for people who never right-click.", hover_row)
    added = (f'<div class="mini chatbar" style="height:150px;padding:14px">'
             f'<div class="composer" style="margin:0;width:100%"><div class="draft">Почему здесь заголовок без пути? <span class="mention">@src/renderer/components/files/file-panel.tsx</span>&nbsp;</div>'
             f'<div class="row"><span>Opus 5.5, high</span><span class="grow"></span><span>Auto</span></div></div></div>')
    c6 = cell("Add to chat", "The file goes into the composer as the same @ mention the @ search inserts, at the caret, and the composer takes the focus. Nothing is sent.", added)
    return board("Project states and entry points", "What the panel, the top bar and the sidebar menu show when the project itself is not there, and the two small entry points.", c1 + c2 + c3 + c4 + c5 + c6)


def s08_cloud():
    info = (f'<div class="infoline">{icon("Desktop", 14, "ic")}<span>Files on this computer. @builder works in its copy on <b style="color:var(--ui-text-2);font-weight:500">aws-dev</b>; its changes reach you as a pull request.</span></div>')
    v1 = cell("v1: this computer's folder, in every chat",
              "As the terminal panel (the User's decision of 2026-10-30): the tree is the project folder here, the same for local and cloud members. One quiet line says where a cloud member's copy is.",
              mini_tree(tree_html(limit=12), between=info, tall=True))
    switch = (f'<div class="sub" style="padding-top:2px"><span class="seg"><span class="on">{icon("Desktop", 12)}This computer</span>'
              f'<span>{icon("Cloud", 12)}aws-dev</span></span><span class="grow"></span>{icon("GitBranch", 12)}beta</div>')
    v2_rows = tree_html(limit=11)
    v2 = cell("Proposed, needs the User: a machine's copy, through the User's server",
              "The same tree read from the member's machine: each folder read is one request through the User's server to that machine (never SSH). Whether its files then open editable (as a local member's) or read-only (as its changed files today) is part of the same decision. Would also fix the two open file defects for cloud members.",
              mini_tree(v2_rows, sub=switch, tall=True))
    link = (f'<div class="mini tall" style="padding:16px;gap:10px;justify-content:flex-start">'
            f'<div style="font-size:13px;line-height:1.6;color:var(--ui-text)">Готово, поправил <span style="color:var(--ui-text-3);border-bottom:1px dotted var(--ui-text-3)">src/main/services/hub/bodies.ts</span>, на машине всё собирается.</div>'
            f'<div class="tip" style="position:static;align-self:flex-start;white-space:normal;max-width:300px">This file is on the member\'s cloud machine, not on this computer. Ask them to send it as an artifact or an image.</div></div>')
    c3 = cell("Today: a cloud member's file link", "Already in the app (a known defect in docs/parity-requirements.md). With v1 the tree does not change it; the proposal would make such links open.", link)
    return board("A chat with a member on a cloud machine", "Parity says a cloud member must look and work like a local one. The tree has no member of its own: it shows a folder. Which folder in a chat with cloud members is the User's call; nothing here is an exception.",
                 v1 + v2 + c3, "three")


SCREENS = [
    ("01-project-menu.html", s01_project_menu),
    ("02-files-panel.html", s02_files_panel),
    ("03-tree-row-menu.html", s03_row_menu),
    ("04a-file-instead-of-tree.html", s04a_file_instead),
    ("04b-file-beside-tree.html", s04b_file_beside),
    ("04c-file-with-path-bar.html", s04c_path_bar),
    ("05-filter.html", s05_filter),
    ("06-tree-states.html", s06_tree_states),
    ("07-project-states.html", s07_project_states),
    ("08-cloud-member.html", s08_cloud),
]


def write(name, text):
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as fh:
        fh.write(text)


def find_chrome():
    for candidate in ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", shutil.which("google-chrome"), shutil.which("chromium")):
        if candidate and os.path.exists(candidate):
            return candidate
    raise SystemExit("Chrome not found")


def shoot():
    chrome = find_chrome()
    out_dir = os.path.join(HERE, "png")
    os.makedirs(out_dir, exist_ok=True)
    profile = tempfile.mkdtemp(prefix="pf-chrome-")
    try:
        for name, _ in SCREENS:
            png = os.path.join(out_dir, name.replace(".html", ".png"))
            subprocess.run([chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars", f"--user-data-dir={profile}",
                            "--no-first-run", "--window-size=1440,900", "--force-device-scale-factor=2",
                            f"--screenshot={png}", "file://" + os.path.join(HERE, name)],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
            print(png)
    finally:
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    for name, fn in SCREENS:
        write(name, fn())
    if "--png" in sys.argv:
        shoot()
