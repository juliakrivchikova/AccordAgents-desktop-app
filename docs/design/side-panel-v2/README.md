# Right side panel v2

Open [the interactive preview](side-panel-v2.html) directly in a browser. It starts with A, active chat, dark theme. Fonts, provider marks, Phosphor icons and both theme palettes are embedded. Only an explicit GitHub link click leaves the preview. The data and app actions are simulated.

**I recommend A.** You can fold pull requests and still see the latest file changes. B saves 41px by putting both under Code and removing one header and divider. Quiet chats look identical.

| Scenario | A, flat sections | B, Code group | Content height A / B |
| --- | --- | --- | --- |
| Active chat | [Dark](png/a-active-dark.png), [Light](png/a-active-light.png) | [Dark](png/b-active-dark.png), [Light](png/b-active-light.png) | 806 / 765px |
| Quiet chat without git | [Dark](png/a-quiet-dark.png), [Light](png/a-quiet-light.png) | [Dark](png/b-quiet-dark.png), [Light](png/b-quiet-light.png) | 178 / 178px |
| GitHub setup | [Dark](png/a-overflow-dark.png), [Light](png/a-overflow-light.png) | [Dark](png/b-overflow-dark.png), [Light](png/b-overflow-light.png) | 821 / 780px |

The 2x PNGs show the panel alone. The export script lays out the generated DOM rows on canvas using the embedded Inter font, icons and theme tokens. Heights exclude the header and bottom inset. Use the HTML for the window, scrolling and hover cards.

## Inspect the states

- [PR details](side-panel-v2.html?variant=a&scenario=active&theme=dark&hover=pr) show branch, author, checks, review and source. Show all expands four rows to 16.
- [Member reports](side-panel-v2.html?variant=b&scenario=active&theme=light&expand=agents,attachments,mcp&hover=mcp) start pinned. Choose None or press Escape, then hover Figma for 500ms to compare differing reports.
- [GitHub setup](side-panel-v2.html?scenario=overflow) keeps the chat link to #412 available without live metadata. All five attachments and the MCP report start expanded. Show less restores the four-file preview.
- [Quiet chat](side-panel-v2.html?scenario=quiet&theme=light) keeps Agents open and reduces Artifacts and MCP servers to one header each.

Append a query to the local file URL or use the preview bar. Initial values accept `variant=a|b`, `scenario=active|quiet|overflow`, `theme=dark|light`, `hover=none|pr|mcp` and comma-separated `expand=agents,attachments,mcp`. Additional fold IDs include `history`, `codex`, `claude`, `antigravity`, `closed`, `archived`, `all-pr` and `all-files`. Each scenario retains its folds until reload.

## Measurements and scope

The panel is 320px wide. Its blank 34px header starts 6px below the window edge. Close aligns with the traffic lights in the 46px title bar. Sections have 6px vertical padding and 1px dividers. Headers and standard rows are 28px tall. Tasks use two lines in 48px. The 84px attachment metadata slot stays in place during the hover or keyboard action swap.

The preview assumes the recommended product choices pending approval.

| Decision | Shown | Alternative |
| --- | --- | --- |
| Pull requests | A. Chat and task links plus unambiguous local branch matches | B. Also list all open repository PRs below the matches |
| Changes | A. Latest reply with recorded edits | B. Add local working tree changes |
| MCP | B. Timestamped CLI reports and tool inventory | A. Also persist and sync distinct tool calls with coverage information |

## Rebuild

From the repository root with its Node dependencies installed, run `python3 -I docs/design/side-panel-v2/source/build.py`. The optional PNG export uses jsdom and requires `@napi-rs/canvas` (tested with 0.1.100) on the Node module path. Run `node docs/design/side-panel-v2/source/render.cjs` to regenerate the set.
