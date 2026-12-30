# Codex visualization frame

The stylesheet and the script the Codex CLI puts around an HTML visualization a reply shows: cards, tables, tabs,
form controls, the carousel, tooltips and icons. Imported Codex replies are drawn with them
(`src/renderer/components/content/visualization-document.ts`), so they look and work as in Codex.

- Source: `codex-rs/tui/assets/inline_visualization/` of <https://github.com/openai/codex>, tag `rust-v0.177.4`
- `visualize.css` SHA-256: `ddd4b65c03fb3b877b006d30902030fdfef170e4ff18eaf5f381dc71cfb7a893`
- `visualize.html` SHA-256: `034b208f4bb86f467aee8725a05acbf46c0904d12a3254e84bf0eee73a280069`
- License: Apache-2.0, see `THIRD-PARTY-CODEX.md`

Both files are unmodified copies. To update them, copy them again from a newer tag and correct this file; what the app
adds (its theme, the frame's height, saved selections) stays in `visualization-document.ts`. The addresses a
visualization may load from are Codex's too: `FRAME_CSP` in `codex-rs/tui/src/inline_visualization/viewer.rs`, and
OpenAI's chart library, which Codex's bundled `visualize` skill allows on top of it.
