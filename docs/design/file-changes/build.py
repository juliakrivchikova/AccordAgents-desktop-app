#!/usr/bin/env python3
"""File changes mockups v1: what a member's reply changed, as a card under the
reply (Antigravity-like), every file opening in the side panel (diff or the
editable file), and Review with every file's diff in the panel.
Run: python3 -I build.py   (writes NN-*.html next to this file)"""
import html
import os

HERE = os.path.dirname(os.path.abspath(__file__))

ICONS = """<svg width="0" height="0" style="position:absolute">
<symbol id="i-pen" viewBox="0 0 16 16"><path d="M3 13l1-3.5L10.5 3 13 5.5 6.5 12z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></symbol>
<symbol id="i-board" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2.5" width="3.4" height="11" rx="1"/><rect x="6.3" y="2.5" width="3.4" height="7" rx="1"/><rect x="10.6" y="2.5" width="3.4" height="9" rx="1"/></g></symbol>
<symbol id="i-panel" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M10 2.5v11"/></g></symbol>
<symbol id="i-caret" viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-caret-l" viewBox="0 0 16 16"><path d="M10 4L6 8l4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-x" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></symbol>
<symbol id="i-file" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 1.8V5.2h3.4"/><path d="M6.6 8.4L5.4 9.8l1.2 1.4M9.6 8.4l1.2 1.4-1.2 1.4" stroke-linecap="round"/></g></symbol>
<symbol id="i-doc" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 1.8V5.2h3.4M6 8.5h4.5M6 10.8h4.5" stroke-linecap="round"/></g></symbol>
<symbol id="i-img" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10" rx="1.6"/><circle cx="6" cy="6.4" r="1.1"/><path d="M3 11.6l3.3-3 2.4 2.2 1.7-1.4 2.6 2.3"/></g></symbol>
<symbol id="i-diff" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5h5l2.5 2.5v8.5h-7.5z"/><path d="M8.2 5.6v3.2M6.6 7.2h3.2M6.6 11h3.2"/></g></symbol>
<symbol id="i-code" viewBox="0 0 16 16"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-folder" viewBox="0 0 16 16"><path d="M2 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5h5.2c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></symbol>
<symbol id="i-copy" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.2"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7"/></g></symbol>
<symbol id="i-open" viewBox="0 0 16 16"><path d="M6.5 3.5h-3v9h9v-3M9 3h4v4M13 3L7.5 8.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-eye" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" stroke-linejoin="round"/><circle cx="8" cy="8" r="2"/></g></symbol>
<symbol id="i-pm" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 4.8v3.6M6.2 6.6h3.6M6.2 10.9h3.6"/></g></symbol>
<symbol id="i-arrow" viewBox="0 0 16 16"><path d="M3 2.2v10.6l3-3 2 4.6 1.8-.8-2-4.5h4.3z" fill="#fff" stroke="#000" stroke-width="0.9" stroke-linejoin="round"/></symbol>
</svg>"""


def icon(name, size=16, cls=""):
    c = f' class="{cls}"' if cls else ""
    return f'<svg width="{size}" height="{size}"{c}><use href="#{name}"/></svg>'


# name, folder, added, removed, kind, tag
FILES = [
    ("chatAttachments.ts", "src/main/services/chat/attachments", 18, 5, "code", ""),
    ("attachmentStore.ts", "src/main/services/storage", 24, 0, "code", "New"),
    ("attachmentKinds.ts", "src/shared/types", 11, 2, "code", ""),
    ("composer-attachments.tsx", "src/renderer/components/chat", 31, 14, "code", ""),
    ("attachment-chip.tsx", "src/renderer/components/chat", 22, 0, "code", "New"),
    ("image-only-guard.ts", "src/renderer/components/chat", 0, 17, "code", "Deleted"),
    ("attachments.css", "src/renderer/styles/views", 14, 3, "code", ""),
    ("attachments.md", "docs", 8, 0, "doc", ""),
    ("file-chip-placeholder.png", "src/renderer/assets", None, None, "img", "New"),
]
TOTAL = (sum(f[2] or 0 for f in FILES), sum(f[3] or 0 for f in FILES))
KIND_ICON = {"code": "i-file", "doc": "i-doc", "img": "i-img"}


def counts(a, d):
    if a is None:
        return '<span class="counts"></span>'
    return f'<span class="counts"><span class="n-add">+{a}</span><span class="n-del">−{d}</span></span>'


def file_row(f, state=""):
    name, folder, a, d, kind, tag = f
    cls = "frow" + (f" {state}" if state else "") + (" deleted" if tag == "Deleted" else "")
    tag_html = f'<span class="tag">{tag}</span>' if tag else ""
    return (f'<div class="{cls}">{icon(KIND_ICON[kind], 15, "ficon")}<span class="fname">{name}</span>{tag_html}'
            f'<span class="fdir"><bdi>{folder}</bdi></span>{counts(a, d)}</div>')


def changes_card(files, total, open_=False, states=None, review_hover=False):
    states = states or {}
    n = len(files)
    caret = icon("i-caret", 13, "caret")
    if open_:
        caret = f'<svg width="13" height="13" class="caret" style="transform:rotate(90deg)"><use href="#i-caret"/></svg>'
    head = (f'<div class="changes-head"><span class="label">{n} files changed</span>{counts(*total)}{caret}'
            f'<span class="grow"></span><span class="btn{" hover" if review_hover else ""}">{icon("i-diff", 15)}Review</span></div>')
    body = ""
    if open_:
        body = '<div class="files">' + "".join(file_row(f, states.get(i, "")) for i, f in enumerate(files)) + "</div>"
    return f'<div class="changes{" open" if open_ else ""}">{head}{body}</div>'


SIDEBAR = f"""<aside class="sidebar">
  <div class="nav-item">{icon("i-pen")}New chat</div>
  <div class="nav-item">{icon("i-board")}Tasks</div>
  <div class="nav-label">Pinned</div>
  <div class="chat-link active">Любые файлы во вложениях</div>
  <div class="chat-link">Задачи и доска</div>
  <div class="nav-label">Recents</div>
  <div class="chat-link">Window crash details</div>
  <div class="chat-link">Grok on cloud machines</div>
  <div class="chat-link">Screen jumps and slow cancel</div>
</aside>"""

MARK = {"claude": "assets/claude-avatar.png", "codex": "assets/codex-cli.svg"}


def meta(handle, provider, time):
    return (f'<div class="meta"><span class="mark"><img src="{MARK[provider]}" alt=""></span><strong>{handle}</strong>'
            f'<span>{"Claude Code" if provider == "claude" else "Codex"}</span><span>· {time}</span></div>')


SERVER_FILES = [
    ("hubAttachments.ts", "src/main/services/hub/bodies", 6, 2, "code", ""),
    ("hubLimits.ts", "src/shared", 3, 1, "code", ""),
]


def timeline(card_html, earlier_card=True):
    earlier = ""
    if earlier_card:
        earlier = f"""<div class="reply">{meta("server", "codex", "14:21")}
      <p>Сервер принимает вложения любого типа до 50 МБ; лимит общий для компьютера и телефона.</p>
      {changes_card(SERVER_FILES, (9, 3))}
      <p class="worked">Worked for 3m</p></div>"""
    return f"""<div class="timeline"><div class="reading">
    <div class="bubble">Сделай, чтобы во вложения можно было класть любые файлы, не только картинки</div>
    {earlier}
    <div class="reply">{meta("board", "claude", "14:32")}
      <p>Готово: во вложения теперь кладутся любые файлы — PDF, архивы, таблицы. Картинки показываются превью, остальные — чипом с именем и размером. Проверил в приложении: PDF и zip прикрепляются и открываются.</p>
      {card_html}
      <p class="worked">Worked for 6m</p></div>
  </div></div>"""


COMPOSER = """<div class="composer"><div class="ph">Reply…</div><div class="row"><span>Opus 5.5 · high</span><span class="grow"></span><span>Auto</span></div></div>"""


def page(title, body, panel="", notes="", panel_on=False):
    head_btn = f'<span class="icon-btn{" on" if panel_on else ""}">{icon("i-panel")}</span>'
    return f"""<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="mock.css"><title>{html.escape(title)}</title></head>
<body>{ICONS}<div class="app">{SIDEBAR}<main class="workspace"><section class="chat">
<header class="chat-head"><span class="chat-title">Любые файлы во вложениях</span><span class="grow"></span>{head_btn}</header>
{body}{COMPOSER}</section>{panel}</main></div>{notes}</body></html>"""


# ---------- code ----------
def esc(s):
    return html.escape(s, quote=False)


def hl(s):
    """Tiny highlighter: keywords, strings, comments, types, function names. Input is raw code."""
    import re
    out, i = [], 0
    token = re.compile(r'(//.*$|/\*.*?(?:\*/|$))|("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|async|function|const|return|if|throw|new|type|await|interface|readonly)\b|\b([A-Z][A-Za-z]+)\b|\b([a-z][A-Za-z]+)(?=\()')
    for m in token.finditer(s):
        out.append(esc(s[i:m.start()]))
        text = esc(m.group(0))
        if m.group(1):
            out.append(f'<span class="c">{text}</span>')
        elif m.group(2):
            out.append(f'<span class="s">{text}</span>')
        elif m.group(3):
            out.append(f'<span class="k">{text}</span>')
        elif m.group(4):
            out.append(f'<span class="t">{text}</span>')
        else:
            out.append(f'<span class="f">{text}</span>')
        i = m.end()
    out.append(esc(s[i:]))
    return "".join(out)


CARET = '<span class="caretmark"></span>'

# (kind, old, new, text)  kind: " " ctx, "+" add, "-" del, "~" fold(text = label)
DIFF_ATTACH = [
    (" ", 1, 1, 'import { randomUUID } from "node:crypto";'),
    (" ", 2, 2, 'import path from "node:path";'),
    ("-", 3, None, 'import { IMAGE_MIME } from "./imageMime";'),
    ("+", None, 3, 'import { attachmentKind } from "../../../../shared/types/attachmentKinds";'),
    (" ", 4, 4, 'import type { ChatAttachment } from "../../../../shared/types";'),
    ("~", None, None, "31 unchanged lines"),
    (" ", 36, 36, "export async function importAttachment("),
    (" ", 37, 37, "  source: AttachmentSource,"),
    (" ", 38, 38, "): Promise<ChatAttachment> {"),
    ("-", 39, None, "  if (!IMAGE_MIME.has(source.mimeType)) {"),
    ("-", 40, None, '    throw new Error("Only PNG, JPEG and WebP images can be attached.");'),
    ("-", 41, None, "  }"),
    ("+", None, 39, "  const kind = attachmentKind(source.mimeType);"),
    ("+", None, 40, "  if (source.size > MAX_ATTACHMENT_BYTES) {"),
    ("+", None, 41, "    throw new Error(`${source.filename} is larger than 50 MB.`);"),
    ("+", None, 42, "  }"),
    (" ", 42, 43, "  const id = randomUUID();"),
    (" ", 43, 44, "  const filename = path.basename(source.filename);"),
    ("+", None, 45, "  await saveAttachmentBody(id, source);"),
    ("-", 44, None, '  return { id, kind: "image", filename, mimeType: source.mimeType };'),
    ("+", None, 46, "  return { id, kind, filename, mimeType: source.mimeType, size: source.size };"),
    (" ", 45, 47, "}"),
    ("~", None, None, "58 unchanged lines"),
    (" ", 104, 106, "export function attachmentLabel(attachment: ChatAttachment): string {"),
    ("-", 105, None, '  return "Image";'),
    ("+", None, 107, '  if (attachment.kind === "image") return "Image";'),
    ("+", None, 108, "  return `${attachment.filename} · ${formatBytes(attachment.size)}`;"),
    (" ", 106, 109, "}"),
]


def diff_lines(rows, caret_at=None, two_numbers=True, plain=False):
    out = []
    for kind, old, new, text in rows:
        if kind == "~":
            out.append(f'<div class="fold">{icon("i-caret", 11)}<span>{text}</span></div>')
            continue
        cls = {"+": "ln add", "-": "ln del", " ": "ln"}[kind]
        body = esc(text) if plain else hl(text)
        if caret_at is not None and new == caret_at:
            cls += " active"
            # caret after "50 MB"
            body = body.replace("50 MB.", f"50 MB.{CARET}", 1)
        o = "" if old is None else old
        n = "" if new is None else new
        nums = f'<span class="no">{o}</span><span class="no no2">{n}</span>' if two_numbers else f'<span class="no">{n or o}</span>'
        sign = {"+": "+", "-": "−", " ": ""}[kind]
        out.append(f'<div class="{cls}">{nums}<span class="sign">{sign}</span><span class="txt">{body}</span></div>')
    return "".join(out)


FILE_VIEW = [
    # (line, bar, text)  bar: "a" added, "m" modified, "d" deleted-above, "" none
    (30, "", "const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;"),
    (31, "", ""),
    (32, "", "export interface AttachmentSource {"),
    (33, "", "  filename: string;"),
    (34, "", "  mimeType: string;"),
    (35, "", "  size: number;"),
    (36, "", "}"),
    (37, "", ""),
    (38, "", "export async function importAttachment("),
    (39, "", "  source: AttachmentSource,"),
    (40, "", "): Promise<ChatAttachment> {"),
    (41, "m", "  const kind = attachmentKind(source.mimeType);"),
    (42, "a", "  if (source.size > MAX_ATTACHMENT_BYTES) {"),
    (43, "a", "    throw new Error(`${source.filename} is larger than 50 MB.`);"),
    (44, "a", "  }"),
    (45, "", "  const id = randomUUID();"),
    (46, "", "  const filename = path.basename(source.filename);"),
    (47, "a", "  await saveAttachmentBody(id, source);"),
    (48, "m", "  return { id, kind, filename, mimeType: source.mimeType, size: source.size };"),
    (49, "", "}"),
    (50, "", ""),
    (51, "", "/** The body of an attachment goes to the User's server with the message. */"),
    (52, "", "async function saveAttachmentBody(id: string, source: AttachmentSource): Promise<void> {"),
    (53, "", "  const bytes = await readSource(source);"),
    (54, "", "  await attachmentStore.put(id, bytes, source.mimeType);"),
    (55, "", "}"),
    (56, "", ""),
    (57, "d", "export function attachmentLabel(attachment: ChatAttachment): string {"),
    (58, "m", '  if (attachment.kind === "image") return "Image";'),
    (59, "a", "  return `${attachment.filename} · ${formatBytes(attachment.size)}`;"),
    (60, "", "}"),
]


def file_lines(rows, caret_line=None):
    out = []
    for no, bar, text in rows:
        body = hl(text) if text else ""
        cls = "ln"
        if caret_line == no:
            cls += " active"
            body = body.replace("larger than 50 MB.", f"larger than 50 MB.{CARET}", 1)
        b = f'<span class="bar {bar}"></span>' if bar else '<span class="bar"></span>'
        out.append(f'<div class="{cls}"><span class="no">{no}</span>{b}<span class="txt">{body}</span></div>')
    return "".join(out)


MODES = {"changes": ("i-pm", "Changes"), "view": ("i-eye", "View"), "edit": ("i-code", "Edit")}


def mode_switch(modes, mode, tip=False):
    out = '<span class="iseg">'
    for m in modes:
        ic, label = MODES[m]
        out += f'<span class="ibtn{" on" if m == mode else ""}" title="{label}">{icon(ic, 15)}</span>'
    out += "</span>"
    if tip:
        out += f'<span class="tip">{MODES[mode][1]}</span>'
    return out


def file_panel(width, mode, status, body, index=1, file=None, modes=("changes", "edit"), body_cls="code", tip=False):
    name, folder, a, d, _, _ = file or FILES[0]
    nav = (f'<span class="nav"><span class="icon-btn">{icon("i-caret-l", 14)}</span>{index} of {len(FILES)}'
           f'<span class="icon-btn">{icon("i-caret", 14)}</span></span>')
    return f"""<aside class="panel" style="width:{width}px">
  <div class="panel-head"><span class="panel-title">{name}</span><span class="panel-status">{status}</span>
    <span class="icon-btn" title="Open with default app">{icon("i-open")}</span><span class="icon-btn" title="Reveal in file manager">{icon("i-folder")}</span><span class="icon-btn" title="Close">{icon("i-x")}</span></div>
  <div class="panel-sub"><span class="path">~/AccordAgents/{folder}/{name}</span>{icon("i-copy", 13)}</div>
  <div class="toolbar">{mode_switch(modes, mode, tip)}{counts(a, d)}<span class="grow"></span>{nav}</div>
  <div class="{body_cls}">{body}</div>
</aside>"""


MD_FILE = FILES[7]
MD_VIEW = """<h1>Attachments</h1>
<p>Any file can be attached to a message: images, PDFs, archives, spreadsheets. A message takes up to 10 files, each up to <b>50 MB</b>.</p>
<h2>How they show</h2>
<ul><li>Images show as a preview in the message.</li><li>Other files show as a chip with the name and size; a click opens the file in the side panel.</li><li>The phone shows the same chips.</li></ul>
<h2>Where they are kept</h2>
<p>The file goes to your server with the message, so the phone and cloud members get it too.</p>"""
MD_DIFF = [
    (" ", 12, 12, "## How they show"),
    (" ", 13, 13, ""),
    ("+", None, 14, "- Images show as a preview in the message."),
    ("+", None, 15, "- Other files show as a chip with the name and size; a click opens"),
    ("+", None, 16, "  the file in the side panel."),
    ("+", None, 17, "- The phone shows the same chips."),
]


def main_timeline():
    """The main session's timeline: the User's ask, the main session's reply with its task row,
    then the member's finished turn with its changes."""
    task_row = (f'<div class="trow"><span class="tlogo"><img src="{MARK["claude"]}" alt=""><i class="dot run"></i></span>'
                f'<b>Любые файлы во вложениях</b><span class="muted">Started</span><span class="grow"></span><span class="muted">12s</span>{icon("i-caret", 12, "caret")}</div>')
    member = f"""<div class="mfin">
      <div class="trow head"><span class="tlogo"><img src="{MARK["claude"]}" alt=""><i class="dot done"></i></span>
        <b>Любые файлы во вложениях</b><span class="muted">Turn finished · Worked for 6m</span><span class="grow"></span>{icon("i-caret", 12, "caret")}</div>
      {changes_card(FILES, TOTAL)}
    </div>"""
    return f"""<div class="timeline"><div class="reading">
    <div class="bubble">Сделай, чтобы во вложения можно было класть любые файлы, не только картинки</div>
    <div class="reply"><p>Задача у нового участника: он работает в своём worktree, его изменения появятся здесь, когда он закончит ход.</p>
      <p class="worked">Worked for 14s <svg width="11" height="11" style="display:inline;transform:rotate(90deg);vertical-align:-1px"><use href="#i-caret"/></svg></p>
      {task_row}</div>
    {member}
    <div class="reply"><p>Дифф проверен: лимит 50 МБ стоит и на компьютере, и на сервере, картинки по-прежнему с превью. Можно смотреть.</p>
      <p class="worked">Worked for 41s</p></div>
  </div></div>"""


def note(x, y, text, w=240):
    return f'<div class="note" style="left:{x}px;top:{y}px;max-width:{w}px">{text}</div>'


def pointer(x, y):
    return f'<svg class="cursor-hand" style="position:absolute;left:{x}px;top:{y}px;z-index:6" width="18" height="22"><use href="#i-arrow"/></svg>'


def write(name, text):
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as fh:
        fh.write(text)


def build():
    # 01: the reply's card, folded.
    card = changes_card(FILES, TOTAL)
    write("01-reply-card-folded.html", page("01 Reply with its changes, folded", timeline(card),
          notes=note(1060, 470, "Карточка под ответом участника: что изменил <b>этот ответ</b>. Клик по строке раскрывает список, <b>Review</b> — все диффы в боковой панели.")))

    # 02: unfolded, a row hovered.
    card = changes_card(FILES, TOTAL, open_=True, states={0: "hover"})
    write("02-reply-card-open.html", page("02 Reply with its changes, open", timeline(card, earlier_card=False),
          notes=pointer(600, 290) + note(455, 600, "Каждая строка кликабельная: имя, папка от корня проекта, <b>+/−</b>. Новые и удалённые помечены; картинка, PDF, Markdown тоже открываются в панели.", 330)))

    # 03: a file opened from the card: its changes, editable in place.
    card = changes_card(FILES, TOTAL, open_=True, states={0: "selected"})
    panel = file_panel(600, "changes", "Edited", diff_lines(DIFF_ATTACH, caret_at=41))
    write("03-file-changes-in-panel.html", page("03 A file from the card, its changes in the panel", timeline(card, earlier_card=False), panel,
          notes=note(270, 660, "Панель открывается на <b>Changes</b> (дифф этого ответа). У кода два режима: Changes и <b>Edit</b> — View нет, смотреть там нечего. Править можно и прямо в диффе. ‹ › — к следующему файлу ответа.", 300), panel_on=True))

    # 04: the same file, File mode: the whole file in the editor, changed lines marked.
    panel = file_panel(600, "edit", "Saved", file_lines(FILE_VIEW, caret_line=43))
    write("04-file-editor-in-panel.html", page("04 The same file in the editor", timeline(card, earlier_card=False), panel,
          notes=note(270, 660, "<b>Edit</b> — весь файл в редакторе, как сейчас открываются файлы по ссылкам. Полоски слева: зелёная — добавлено, жёлтая — изменено, красный уголок — удалено.", 300), panel_on=True))

    # 05: Review: every file of the reply, one under another.
    write("05-review-all-in-panel.html", page("05 Review: all changes of the reply in the panel",
          timeline(changes_card(FILES, TOTAL, review_hover=True), earlier_card=False), review_panel(),
          notes=note(380, 640, "<b>Review</b> открывает все файлы ответа в панели, один под другим. Клик по имени файла — открывает его как на экране 3; свёрнутые раскрываются по клику.", 300), panel_on=True))

    # 06: the main timeline: a member's finished turn posts its changes there too.
    write("06-main-timeline-member-changes.html", page("06 Main timeline: a member's turn with its changes", main_timeline(),
          notes=note(455, 470, "Когда участник (не main) заканчивает ход с изменениями, его карточка появляется и в главной ленте: лого, название задачи, «Turn finished». Клик по названию открывает его сессию, по файлу — файл в панели.", 400)))

    # 07: a Markdown file: Changes / View / Edit.
    card = changes_card(FILES, TOTAL, open_=True, states={7: "selected"})
    panel = file_panel(600, "view", "Saved", MD_VIEW, index=8, file=MD_FILE, modes=("changes", "view", "edit"), body_cls="mdview")
    write("07-markdown-view-in-panel.html", page("07 A Markdown file: View", timeline(card, earlier_card=False), panel,
          notes=note(270, 660, "У Markdown, HTML, CSV и PDF три режима: <b>Changes</b>, <b>View</b> (как читается) и <b>Edit</b>. У кода — только Changes и Edit, у картинок — View. Сейчас это кнопки «Preview / Source» в панели; станут одним переключателем.", 300), panel_on=True))

    # 08: the same Markdown file: Changes.
    panel = file_panel(600, "changes", "Saved", diff_lines(MD_DIFF, plain=True), index=8, file=MD_FILE, modes=("changes", "view", "edit"))
    write("08-markdown-changes-in-panel.html", page("08 A Markdown file: Changes", timeline(card, earlier_card=False), panel, panel_on=True))


def review_panel():
    name, folder = FILES[0][0], FILES[0][1]
    first = diff_lines([r for r in DIFF_ATTACH[6:22]])
    store_rows = [
        ("+", None, 1, 'import { putBody } from "../hub/bodies";'),
        ("+", None, 2, ""),
        ("+", None, 3, "/** Attachment bodies live on the User's server, keyed by id. */"),
        ("+", None, 4, "export const attachmentStore = {"),
        ("+", None, 5, "  async put(id: string, bytes: Uint8Array, mimeType: string) {"),
        ("+", None, 6, "    await putBody(`attachment/${id}`, bytes, { mimeType });"),
        ("+", None, 7, "  },"),
        ("~", None, None, "17 more lines"),
    ]
    files_html = ""
    for i, f in enumerate(FILES):
        fname, fdir, a, d, kind, tag = f
        is_open = i in (0, 1)
        caret = (f'<svg width="12" height="12" class="caret" style="transform:rotate(90deg)"><use href="#i-caret"/></svg>'
                 if is_open else icon("i-caret", 12, "caret"))
        tag_html = f'<span class="tag">{tag}</span>' if tag else ""
        link = " link" if i == 0 else ""
        head = (f'<div class="rhead">{caret}{icon(KIND_ICON[kind], 14, "ficon")}<span class="fname{link}">{fname}</span>{tag_html}'
                f'<span class="fdir"><bdi>{fdir}</bdi></span>{counts(a, d)}<span class="icon-btn" title="Open file">{icon("i-open", 14)}</span></div>')
        body = ""
        if i == 0:
            body = f'<div class="code">{first}</div>'
        elif i == 1:
            body = f'<div class="code">{diff_lines(store_rows)}</div>'
        files_html += f'<div class="rfile{" open" if is_open else ""}">{head}{body}</div>'
    return f"""<aside class="panel" style="width:640px">
  <div class="panel-head"><span class="panel-title">{len(FILES)} files changed</span>{counts(*TOTAL)}<span style="width:8px"></span>
    <span class="icon-btn" title="Close">{icon("i-x")}</span></div>
  <div class="panel-sub"><span class="path">board · 14:32</span></div>
  <div class="rev">{files_html}</div>
</aside>"""


if __name__ == "__main__":
    build()
