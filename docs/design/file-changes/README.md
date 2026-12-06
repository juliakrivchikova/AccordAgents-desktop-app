# File changes in a reply — mockups v1

Static HTML on the app's dark tokens; `python3 -I build.py` writes the HTML, the PNGs (not kept in the repository) are
headless-Chrome screenshots of it (1440×900 @2x). Not app code.

## What the User asked for (2026-12-06)

- Show the file changes a member made, like Antigravity's "20 files changed +708 −309 ›  Review" card.
- Look at Claude desktop and Codex desktop too.
- Every file must be clickable, open in the side panel, and be editable there.

## What the others do (docs, 2026-12-06)

- Claude Code desktop: a **Changes** card with `+12 −1` in the session panel; clicking it opens the
  diff pane (file by file, `+` on a line to comment, Cmd+Shift+D). The file pane edits local files;
  cloud/SSH file panes are view-only. https://code.claude.com/docs/en/desktop
- Codex app: a review pane with the repository's changes; scopes Unstaged / Staged / Commit / Branch /
  **Last turn**; stage and revert per file and hunk; line comments; a file name opens the external editor.
  https://learn.chatgpt.com/codex/code-review

## Screens

1. `01-reply-card-folded` — the card under each member reply: what **this reply** changed.
2. `02-reply-card-open` — the list: name, folder from the project root, +/−, New / Deleted tags,
   non-text files (image, Markdown) in the same list.
3. `03-file-changes-in-panel` — a row opens the file in the existing file panel on **Changes**:
   the reply's diff; the file's own lines are editable right in the diff, saved like the panel saves
   today; ‹ › walks the reply's files.
4. `04-file-editor-in-panel` — **File**: the whole file in today's editor, changed lines marked in the gutter.
5. `05-review-all-in-panel` — **Review**: every file of the reply in the panel, one under another.
6. `06-main-timeline-member-changes` — v2 (the User, 2026-12-06, "как в Orca"): when a member other
   than the main session ends a turn that changed files, its card is posted on the main timeline too:
   the member's logo, the task title, "Turn finished · Worked for …", then the same card.
7. `07-markdown-view-in-panel` — v2: one mode switch in the panel, by file kind: Markdown, HTML, CSV,
   PDF get **Changes / View / Edit**; code gets **Changes / Edit**; images **View**. Replaces today's
   "Preview / Source" buttons.
8. `08-markdown-changes-in-panel` — the same Markdown file on Changes.

## Positions the mockups take (to confirm with the User)

- Scope: per reply (Codex's "Last turn"), built from the CLI's own edit data (Claude `structuredPatch`,
  Codex `fileChange`/`turn/diff/updated`, ACP diff content), as Orca's per-turn card; not git, so a folder
  of many repos and agent-made worktrees work. Edits made through shell commands are not seen.
- Paths relative to the project root; absolute path only in the panel's subtitle.
- No revert / stage / commit / line comments in v1.
- Cloud members: open question — their files are on the machine; parity says same controls.
