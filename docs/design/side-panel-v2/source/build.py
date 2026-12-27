"""Build the portable preview from the repository's handoff assets."""
import base64
import json
from pathlib import Path
import re
import subprocess

source = Path(__file__).resolve().parent
design = source.parents[1]
root = design.parents[1]
assets = root / "src/renderer/assets"
handoff = design / "ui-refresh/mockups"


def data_url(path):
    mime = "svg+xml" if path.suffix == ".svg" else path.suffix[1:]
    return f"data:image/{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def palette():
    theme = (root / "src/renderer/styles/app-theme.css").read_text()
    for selector, start in [(":root", ":root,"), (".dark", ".dark {")]:
        block = theme.split(start, 1)[1].split("}", 1)[0]
        lines = re.findall(r"^  (?:--ui-[\w-]+|color-scheme): [^;]+;", block, re.M)
        assert any("--ui-bg:" in line for line in lines)
        yield "\n".join([selector + " {", *lines, "}"])


template = (source / "side-panel.src.html").read_text()
fonts = re.findall(r"src: url\((data:font/woff2;base64,[^)]+)\)", (handoff / "new-chat.html").read_text())
latin, cyrillic = fonts
marks = {
    "Codex": data_url(assets / "codex-cli.svg"),
    "Claude": data_url(assets / "claude-avatar.webp"),
    "Antigravity": data_url(handoff / "assets/antigravity-logo.png"),
    "Accord": data_url(handoff / "assets/accordagents-mark.png"),
}
parts = {
    "FONT_LATIN": latin, "FONT_CYR": cyrillic,
    "THEME": "\n".join(palette()),
    "STYLE": (source / "preview.css").read_text(),
    "MARKS": json.dumps(marks),
    "ICONS": subprocess.check_output(["node", source / "icons.cjs"], text=True),
    "PANEL": (source / "panel.js").read_text(),
    "PREVIEW": (source / "preview.js").read_text(),
}
html = re.sub(r"%%(\w+)%%", lambda m: parts[m[1]], template)
assert "%%" not in html and not re.search(r"[\u2014\u00b7]|--app-", html)
undefined = set(re.findall(r"var\((--ui-[\w-]+)", html)) - set(re.findall(r"(--ui-[\w-]+):", html))
assert not undefined, undefined
target = source.parent / "side-panel-v2.html"
target.write_text(html)
print(target.name, target.stat().st_size, "bytes")
