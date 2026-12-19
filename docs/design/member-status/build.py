#!/usr/bin/env python3
"""Builds the mockups of what a busy member shows (mockup.html, words.html)
on the app's real stylesheets and tokens. Icons: Phosphor regular, the ones
the rows use. Render: node render.cjs."""
import pathlib, re, subprocess, json
here = pathlib.Path(__file__).parent
root = here.parent.parent.parent

ICONS = {"brain": "Brain", "warn": "Warning", "pulse": "Pulse", "term": "Terminal", "file": "FileText", "caret": "CaretRight", "robot": "Robot"}
def sprite():
    out = ['<svg width="0" height="0" style="position:absolute">']
    for key, name in ICONS.items():
        src = (root / f"node_modules/@phosphor-icons/react/dist/defs/{name}.es.js").read_text()
        seg = src[src.index('"regular"'):]
        seg = seg[:seg.index("]")]
        paths = "".join(f'<path fill="currentColor" d="{d}"/>' for d in re.findall(r'd: "([^"]+)"', seg))
        out.append(f'<symbol id="i-{key}" viewBox="0 0 256 256">{paths}</symbol>')
    out.append("</svg>")
    return "\n".join(out)

def ic(i, cls="chat-sessions-activity-icon", size=14):
    return f'<svg class="{cls}" width="{size}" height="{size}" aria-hidden="true"><use href="#i-{i}"/></svg>'
def row(icon, text, cur=False, extra=""):
    return f'<div class="chat-sessions-activity-row{" is-current" if cur else ""}">{ic(icon)}<span class="chat-sessions-activity-text">{text}</span>{extra}</div>'
def fold(icon, text, opened=False, body=""):
    b = f'<div class="thought-text">{body}</div>' if opened else ""
    return f'<button class="chat-sessions-activity-row chat-sessions-step-fold" aria-expanded="{"true" if opened else "false"}">{ic(icon)}<span class="chat-sessions-activity-text">{text}</span>{ic("caret", "chat-sessions-step-fold-caret", 12)}</button>{b}'
def warn(text, v):
    return f'<div class="chat-sessions-activity-row cli-warning is-{v}">{ic("warn", "chat-sessions-activity-icon cli-warning-icon")}<span class="chat-sessions-activity-text">{text}</span></div>'
def words(t):
    return f'<div class="chat-sessions-activity-words">{t}</div>'
def reply(name, working, inner):
    return f'<div class="mock-reply"><div class="mock-head"><span class="mock-avatar"></span><strong>{name}</strong></div><div class="chat-sessions-working">{working}</div><div class="chat-sessions-activity">{inner}</div></div>'

THOUGHT = ("I need to see how the compaction row is emitted before changing the Codex handler. The Claude version "
           "waits a second before it shows the row, so a quick compaction never flashes. Codex sends item/started "
           "with type contextCompaction, then item/completed, so the same row can start and finish.")
READ = "Read src/main/services/cliAgents/claude/turnCompaction.ts"

def thinking():
    return [
        ("Думает: Claude Code, Grok, Antigravity", reply("Claude Code", "Working for 14s", row("brain", "Thinking", True))),
        ("Думает: Codex (заголовок его рассуждения, как в его строке статуса)", reply("Codex", "Working for 9s", row("brain", "Exploring the test setup", True))),
        ("Подумал: «Thought for 6s ›» среди шагов", reply("Claude Code", "Working for 41s", fold("brain", "Thought for 6s") + row("file", READ) + row("term", "npm run build:main", True))),
        ("Нажата: текст рассуждения под ней", reply("Claude Code", "Working for 41s", fold("brain", "Thought for 6s", True, THOUGHT) + row("file", READ) + row("term", "npm run build:main", True))),
    ]

def warning(v):
    inner = (row("term", "npm test") + warn("MCP server figma failed to start: connection refused", v)
             + words("Тесты прошли, коммичу.")
             + warn("Heads up, you’ve used over 75% of your 5h limit. Run /status for a breakdown.", v)
             + row("term", "git commit -m \"fix: show compaction\"", True))
    return (f"Вариант {v}", reply("Codex", "Working for 22s", inner))

def timer():
    return [
        ("Без таймера (как сейчас: тикает только «Working for»)", reply("Claude Code", "Working for 1m 30s", row("term", "npm test", True))),
        ("С таймером шага, когда шаг идёт дольше 10 с", reply("Claude Code", "Working for 1m 30s", row("term", "npm test", True, '<span class="step-time">· 1m 12s</span>'))),
    ]

EXISTING = [
    ("Codex: сжатие внутри хода", row("pulse", "Compacting context", True) + row("pulse", "Context compacted")),
    ("Grok: сжатие и его неудача", row("pulse", "Auto-compacting conversation", True) + row("pulse", "Auto-compaction failed")),
    ("Antigravity: сжатие (слова сверю с его терминалом)", row("pulse", "Conversation compacted")),
    ("Grok: лимит и повторы, как у Claude сейчас", row("pulse", "Rate limited; waiting 20s", True) + row("pulse", "Retrying (attempt 2 of 5)", True)),
    ("Запуск MCP-серверов: Codex, Grok", row("pulse", "Starting MCP servers (2/5): figma, github", True) + row("pulse", "Starting MCP initialization (3 servers)", True)),
    ("Claude: сменил модель сам", row("pulse", "Switched to Sonnet 4.5 because Opus 4.5 is not available")),
    ("Codex: тихие ожидания (о повторном входе пишет его же текст)", row("pulse", "Giving this request a little extra thought", True)),
    ("Claude: субагент и его текущий шаг", row("robot", "Explore the repo · Read src/chat.ts", True)),
    ("От запуска участника до первого события CLI", row("pulse", "Starting Antigravity", True)),
    ("Статус в панели сессий и на телефоне", '<span class="chat-agent-card-status is-running">Compacting</span> <span class="hint">вместо «Running», пока идёт сжатие</span>'),
]

CSS = """
@font-face { font-family: "Inter Variable"; font-weight: 100 900; src: url("../../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2") format("woff2-variations"); }
html, body { height: auto; min-height: 0; overflow: visible; }
body { margin: 0; padding: 24px; background: var(--ui-bg-sidebar); color: var(--ui-text); font-family: var(--font-body); font-size: 13px; line-height: 20px; width: fit-content; }
p, h1, h2 { margin: 0; } button { font: inherit; color: inherit; }
.page-head { margin-bottom: 18px; max-width: 1000px; } .narrow .page-head { max-width: 594px; } .page-head h1 { font-size: 16px; line-height: 24px; font-weight: 600; } .page-head p { color: var(--ui-text-2); margin-top: 2px; }
.section { margin-bottom: 26px; } .section:last-child { margin-bottom: 0; }
.section-head { margin-bottom: 8px; max-width: 1000px; } .section-head h2 { font-size: 14px; font-weight: 600; line-height: 22px; } .section-head p { color: var(--ui-text-2); }
.themes { display: flex; gap: 16px; align-items: stretch; }
.theme-col { width: 480px; padding: 16px; border-radius: var(--ui-radius-12); background: var(--ui-bg); border: 1px solid var(--ui-border); }
.theme-col.wide { width: 560px; }
.theme-name { margin-bottom: 8px; color: var(--ui-text-3); font-size: 12px; }
.state-label { margin: 0 0 4px; color: var(--ui-text-3); font-size: 12px; line-height: 16px; }
.stack { display: grid; gap: 14px; }
.mock-head { display: flex; align-items: center; gap: 8px; margin: 0 0 2px -26px; color: var(--app-text-strong); }
.mock-avatar { width: 18px; height: 18px; border-radius: 50%; background: var(--ui-bg-muted); }
.mock-reply { padding-left: 26px; }
.hint { color: var(--ui-text-3); font-size: 12px; }
/* The shimmer stands still mid-sweep in a picture. */
.chat-sessions-activity-row.is-current .chat-sessions-activity-text { animation: none; background-position: 50% 0; }

/* ---------- new ---------- */
/* The thought under its opened "Thought for Ns" row, in line with the row's words. */
.thought-text { padding: 0 0 4px 22px; color: var(--app-muted); }
/* A CLI's warning where it came: the warning colour on the icon (B) or on icon and words (A); a long one wraps, its icon on the first line. */
.cli-warning { align-items: flex-start; }
.cli-warning .chat-sessions-activity-text { white-space: normal; padding-top: 3px; padding-bottom: 3px; }
.cli-warning .chat-sessions-activity-icon { margin-top: 5px; }
.cli-warning-icon { color: var(--ui-warning); }
.cli-warning.is-A .chat-sessions-activity-text { color: var(--ui-warning); }
/* How long the step in progress has run. */
.step-time { flex: 0 0 auto; color: var(--app-muted); font-variant-numeric: tabular-nums; }
"""

def col(theme, items, wide=False):
    body = "".join(f'<div class="state"><p class="state-label">{label}</p>{html}</div>' for label, html in items)
    name = "Светлая" if theme == "light" else "Тёмная"
    return f'<div class="theme-col {theme}{" wide" if wide else ""}"><p class="theme-name">{name}</p><div class="stack">{body}</div></div>'

def section(title, sub, items, dark=True, wide=False):
    cols = col("light", items, wide) + (col("dark", items, wide) if dark else "")
    return f'<div class="section"><div class="section-head"><h2>{title}</h2><p>{sub}</p></div><div class="themes">{cols}</div></div>'

def page(title, intro, body, narrow=False):
    links = "".join(f'<link rel="stylesheet" href="../../../src/renderer/styles/{p}">' for p in ["app-theme.css", "views/chat-sessions-activity.css", "views/chat-sessions/side-panel.css"])
    return f'<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>{title}</title>{links}<style>{CSS}</style></head><body class="{'narrow' if narrow else ''}">{sprite()}<div class="page-head"><h1>{title}</h1><p>{intro}</p></div>{body}</body></html>'

(here / "mockup.html").write_text(page(
    "Пока участник занят: три новых элемента",
    "На настоящих стилях и токенах приложения. Строка в работе переливается, как сейчас; на картинке перелив застыл.",
    section("1. Рассуждение", "Claude Code, Grok и Antigravity в своём терминале сворачивают рассуждение в «Thought for Ns», которое раскрывается. Codex показывает только заголовок рассуждения в строке статуса, поэтому у него только живая строка.", thinking())
    + section("2. Предупреждение от CLI: A или B", "Сейчас теряются. Codex пишет «⚠ …» жёлтым, у Grok и Claude свои уведомления. Стоит там, где пришло, в шаги не сворачивается и остаётся в готовом ответе. A: жёлтые значок и текст, как в терминале Codex. B: жёлтый только значок.", [warning("A"), warning("B")])
    + section("3. Время долгого шага: нужно ли", "Claude Code у долгой команды пишет «Running… (45s)».", timer())))
(here / "words.html").write_text(page(
    "Пока участник занят: новые слова в существующих строках",
    "Нового интерфейса здесь нет: те же строки, что и сейчас. Слова CLI, где они есть; «Starting Antigravity» и «Conversation compacted» наши.",
    section("", "", EXISTING, dark=False, wide=True), narrow=True))
