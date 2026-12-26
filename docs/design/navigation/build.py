#!/usr/bin/env python3
"""Navigation mockups: Back and Forward in the window's title row, and a
picture opened over the app. Run: python3 -I build.py, then node render.cjs"""
import importlib.util
import os

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("base", os.path.join(HERE, "../file-changes/build.py"))
src = open(spec.origin, encoding="utf-8").read()
ICONS = src.split('ICONS = """', 1)[1].split('"""', 1)[0]
ICONS = ICONS.replace("</svg>", """
<symbol id="n-back" viewBox="0 0 16 16"><path d="M13 8H3M7 4L3 8l4 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="n-fwd" viewBox="0 0 16 16"><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="n-side" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M6 2.5v11"/></g></symbol>
<symbol id="n-find" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L13.5 13.5"/></g></symbol>
<symbol id="n-minus" viewBox="0 0 16 16"><path d="M3.5 8h9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></symbol>
<symbol id="n-plus" viewBox="0 0 16 16"><path d="M3.5 8h9M8 3.5v9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></symbol>
</svg>""")


def icon(name, size=16):
    return f'<svg width="{size}" height="{size}"><use href="#{name}"/></svg>'


SHOTS = [
    ("sidebar-quiet.png", "../side-panel-v2/png/b-quiet-dark.png"),
    ("sidebar-active.png", "../side-panel-v2/png/b-active-dark.png"),
    ("sidebar-overflow.png", "../side-panel-v2/png/b-overflow-dark.png"),
    ("light-quiet.png", "../side-panel-v2/png/b-quiet-light.png"),
    ("light-active.png", "../side-panel-v2/png/b-active-light.png"),
    ("light-overflow.png", "../side-panel-v2/png/b-overflow-light.png"),
]
MARK = "../file-changes/assets/claude-avatar.png"


def shot(name, path):
    return f'<div class="thumb"><img src="{path}" alt=""><b>{name}</b><small>2880x1800, 412 KB</small></div>'


def app(tooltip):
    tip = '<span class="tip-pop">Back <kbd>⌘[</kbd></span>' if tooltip else ""
    return f"""<div class="app"><aside class="sidebar">
  <div class="titlebar"><i class="light r"></i><i class="light y"></i><i class="light g"></i>
    <span class="icon-btn">{icon("n-side")}</span>
    <span class="icon-btn{' hover' if tooltip else ''}">{icon("n-back")}{tip}</span>
    <span class="icon-btn off">{icon("n-fwd")}</span></div>
  <div class="search">{icon("n-find", 14)}Search chats<kbd>⌘K</kbd></div>
  <div class="nav-item">{icon("i-pen")}New chat</div>
  <div class="nav-item">{icon("i-board")}Tasks</div>
  <div class="nav-label">Recents</div>
  <div class="chat-link active">Новая боковая панель</div>
  <div class="chat-link">Задачи и доска</div>
  <div class="chat-link">Window crash details</div>
  <div class="chat-link">Grok on cloud machines</div>
</aside><main class="workspace"><section class="chat">
<header class="chat-head"><span class="chat-title">Новая боковая панель</span><span class="grow"></span><span class="icon-btn on">{icon("i-panel")}</span></header>
<div class="timeline"><div class="reading">
  <div class="bubble">Проверь новую панель в тёмной и светлой теме и пришли скриншоты</div>
  <div class="reply"><p>Проверку делает участник «Скриншоты панели», он пришлёт картинки.</p><p class="worked">Worked for 40s</p></div>
</div></div>
<div class="composer"><div class="ph">Reply…</div><div class="row"><span>Opus 5.6 · high</span><span class="grow"></span><span>Auto</span></div></div></section>
<aside class="panel" style="width:560px">
  <div class="panel-head"><span class="icon-btn">{icon("n-back")}</span><span class="mark"><img src="{MARK}" alt=""></span><span class="panel-title">Скриншоты панели</span><span class="icon-btn">{icon("i-x")}</span></div>
  <div class="session"><div class="reply"><p>Готово, вот шесть экранов: три в тёмной теме и три в светлой.</p>
    <div class="thumbs">{"".join(shot(*s) for s in SHOTS)}</div><p class="worked">Worked for 4m</p></div></div>
  <div class="composer slim"><div class="ph">Message Скриншоты панели…</div></div>
</aside></main></div>"""


def viewer():
    name, path = SHOTS[4]
    return f"""<div class="scrim">
  <div class="v-head"><div class="v-who"><b>{name}</b><span>Скриншоты панели, 14:32</span></div><span class="grow"></span>
    <span class="v-btn">{icon("n-minus")}</span><span class="v-zoom">58%</span><span class="v-btn">{icon("n-plus")}</span>
    <span class="v-btn">{icon("i-open")}</span><span class="v-btn">{icon("i-x")}</span></div>
  <span class="v-step left">{icon("i-caret-l", 22)}</span>
  <img class="v-pic" src="{path}" alt="">
  <span class="v-step right">{icon("i-caret", 22)}</span>
  <div class="v-count">5 of 6</div>
</div>"""


def page(body):
    return ('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="../file-changes/mock.css">'
            f'<link rel="stylesheet" href="navigation.css"></head><body>{ICONS}{body}</body></html>')


for file, body in (("01-back-forward", app(True)), ("02-picture-viewer", app(False) + viewer())):
    with open(os.path.join(HERE, f"{file}.html"), "w", encoding="utf-8") as out:
        out.write(page(body))
