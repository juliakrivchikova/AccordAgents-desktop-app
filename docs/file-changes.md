# Files a reply changed

A member's reply that changed files ends with a card: "N files changed",
the +/− counts, Review, and a list of the files (folded by default). Every
file opens in the chat's side panel at its change and can be edited there.
The User asked for it on 2026-12-06, after Antigravity's card; the main
timeline row for a member's turn and the View/Edit split follow Orca.

## Where the changes come from

From each CLI's own edits, never from git: a task can span several
repositories under one folder, and a member may work in a worktree it
removes later (`docs/parity-requirements.md`: the app does not manage
worktrees). What the CLI did not report as an edit (a file a shell command
wrote) is not on the card, as in the CLIs' own change lists.

- Claude Code: the `tool_use_result` of its Edit, MultiEdit and Write in the
  stream (`structuredPatch`, `type: "create"`), subagents' included
  (`claudeFileEdits`, `cliAgents/claude/replies.ts`).
- Codex: each completed `fileChange` item (`add` with the new text, `delete`
  with the old one, `update` with a unified diff and `move_path`), not
  `turn/diff/updated`, because a steered Codex turn is several replies here
  (`cliAgents/codex/codexFileEdits.ts`).
- Antigravity over ACP and Grok: the `diff` content of a tool call
  (`oldText` absent means a new file), from `session/update` and from the
  permission prompt, kept once the call completes
  (`cliAgents/acp/acpFileEdits.ts`).
- Antigravity on a Gemini API key (`agy --print`) reports no edits, so its
  replies have no card.

## What a reply keeps

At the turn's end (`TurnFileEdits.read`, called by `participantTurn` and
`selfResumedTurns`) each touched file is read from disk and its reported
edits are undone, last first, to get the file as it was before the turn. The
reply keeps one unified diff per file and the counts in
`metadata.fileChanges` (`ChatFileChanges`), so the card survives a removed
worktree and travels to the phone and other devices with the message. A
cloud member's turn does the same on its machine, and its reply says so
(`fileChanges.machine`), so the panel knows the files are not on the
computer even after the member is removed.

- A turn that went on in another reply (a message delivered now, Send now)
  has its card on the reply that ends it, listing the whole turn's files:
  the earlier part passes its edits on (`settleReplyFileChanges`,
  `TurnFileEdits.continueFrom`), as a CLI's turn shows one list at its end.
- A turn that failed or was stopped keeps its card: its edits are on disk.

- A file made and removed in the same turn, or put back as it was, is not
  listed.
- A file something else changed after the edit, so that the edits no longer
  fit it, keeps the edits' counts without lines (`patchOmitted: "unknown"`).
- Limits (`src/shared/fileChanges.ts`): 200 files, 60,000 characters of diff
  per file and 200,000 per reply; a file over 2 MB or binary keeps no lines,
  nor one whose diff takes over 2 seconds (made in steps, so the app does
  not freeze). The rest is counted ("and N more").
- An ACP replace whose new text occurs more than once in the file is not
  guessed: the file keeps the edit's counts without lines.

## The side panel

- Looks as the approved mockups in `docs/design/file-changes/` draw it
  (the User, 2026-12-06: "make it as in the mockup"); a difference from
  them is shown to her as the mockup and the app side by side in one
  picture.
- Changes: the file as it is now, editable, with the removed lines shown
  inline (`@codemirror/merge`), each row numbered as it was and as it is,
  with its sign, and changed rows tinted (`editor-diff-gutter.ts`). Runs of
  unchanged lines fold to "N unchanged lines" (a click opens them). The file
  before the change is worked out once, when the panel opens, by undoing the
  kept diff on the current text, so later edits (the User's own included)
  show as changes too.
- View for what reads as something else (Markdown, HTML, CSV, a picture, a
  PDF); Edit for text, with a bar beside each changed line: green added,
  yellow changed, a red corner where lines were removed. Text kinds that
  have no view of their own have Changes and Edit only.
- Changes and Edit open at the reply's first change; once the cursor was
  placed, switching keeps it in view.
- Long lines wrap in every view (Changes, Edit, Review, a recorded change,
  a CSV cell, Markdown's code blocks), a line's numbers beside its first
  row; no line is cut with "…". The User, 2026-12-08: "как в клод код";
  Claude Code's Code tab draws its file and diff views with
  `overflow: "wrap"` (Pierre diffs; seen in the desktop app's own code,
  2026-12-08). The removed lines in Changes wrap too, and each of their
  numbers takes its line's height, measured after layout
  (`removedRowHeights`). The mockups' `mock.css` still cuts lines with
  "…": the wrap is the User's later decision.
- Any existing file the panel opens can be edited and saved, in the project
  or outside it (the User, 2026-12-08: no barrier to editing an existing
  file). A save writes only the very file the panel read as editable, by its
  real path, while it is an existing regular file; it never creates one
  (`FilePreviewService.write`). A file put in its place since (a link to
  another file) is a "replaced" conflict, and a file a later read found
  read-only is not written. Still read-only, each with its reason
  shown: a file of which only the start is shown (over 2 MB), text that is
  not UTF-8, a file inside `.git`, a file the system does not let the User
  write, an attached file (its open copy is read-only), and a cloud
  member's file (below). Pictures, PDFs and kinds the panel does not show
  have no editor.
- Configuration and sign-in files of AccordAgents and of the CLIs it runs
  open view-only, with one hint for all of them: "This file is view-only
  here. To change it, open it in another app with “Open in…” at the top."
  (the User, 2026-12-08; as Claude Code's pane, which opens `.mcp.json`
  and `.claude/settings.json` view-only and sends the User to another
  app). The main process refuses to save them whatever the renderer asks
  (`viewOnlyFiles.ts`, checked on every read and again on every save). A
  file is matched by the path the panel was given and by its real path,
  and the User's copies as the same file on disk, so a symbolic or hard
  link to one, a linked CLI folder and a dotfiles link are all closed. Of
  a CLI's folder only these files are closed, never the folder:
  instructions (`CLAUDE.md`, `AGENTS.md`), prompts, skills, memory and
  other programs' settings (VS Code's `settings.json`) stay editable.
  Names checked on 2026-12-08 against each CLI's docs and build (Claude
  Code 2.1.337, Codex 0.174.0, agy 1.5.26, Grok 1.0.106):
  - AccordAgents: everything in its data folder (`app.getPath("userData")`,
    an `ACCORDAGENTS_USER_DATA_DIR` profile included): settings, database,
    attachments, debug logs, "there is nothing to edit there by hand" (the
    User, 2026-12-08). Except a member's own files in a chat folder
    (`chats/<id>/`, where a chat with no project works): they stay
    editable, unless one has a second hard link (it may be an app file
    under another name). The app's files there (`history.md`,
    `history.json`, `attachments/`) stay closed. They are listed in
    `CHAT_FOLDER_APP_FILES` (`chat/store/chatFolder.ts`), the only place
    that builds paths into a chat folder (`chatFolder.test.ts` fails on
    any other); `chatAppFilePath` refuses a name not listed, so a new app
    file there has to be listed, and is closed with the rest.
  - Claude Code: `settings.json` and `settings.local.json` in any `.claude`
    folder (the User's and a project's), `.credentials.json` there,
    `.claude.json` and `.mcp.json` wherever they are, the managed
    `managed-settings.json`, `managed-settings.d/*` and `managed-mcp.json`
    (`/Library/Application Support/ClaudeCode`, `/etc/claude-code`,
    `C:\Program Files\ClaudeCode`); `CLAUDE_CONFIG_DIR` moves the User's.
  - Codex: `config.toml`, `auth.json`, `managed_config.toml`,
    `requirements.toml` and `hooks.json` in any `.codex` folder (the User's
    and a project's) and in `CODEX_HOME`; `/etc/codex/config.toml`,
    `managed_config.toml`, `requirements.toml`.
  - Antigravity (agy): `~/.gemini/config/` `config.json`,
    `mcp_config.json`, `hooks.json`; `~/.gemini/antigravity-cli/`
    `settings.json`, `hooks.json`, `antigravity-oauth-token`,
    `mcp_oauth_tokens.json`, `cache/acp-auth-state.json`; a workspace's
    `.agents/hooks.json`. The Gemini CLI's `~/.gemini/settings.json`,
    `oauth_creds.json` and `google_accounts.json` are not agy's (agy 1.5.26
    never reads them) and stay editable.
  - Grok Build: `config.toml`, `auth.json`, `managed_config.toml`,
    `requirements.toml`, `trusted_folders.toml` and `lsp.json` in any
    `.grok` folder (the User's and a project's) and in `GROK_HOME`;
    `/etc/grok/managed_config.toml` and `requirements.toml`.
- ‹ n of N › steps through the reply's files; Review shows all of them, one
  under another, as the reply kept them, each in a card that folds, in the
  file's language colors (`patch-highlight.ts`, loaded with the editor).
  At first files open from the top until 23 rows show (`REVIEW_ROWS`); the
  file where they run out shows its first rows and "N more lines", the
  rest start folded. A file's name and its ↗ open it in the panel.
- When the file no longer fits the kept diff (changed in the same places,
  deleted) the panel shows the kept diff read-only and says why.
- A cloud member's file is on its machine: the panel shows the kept diff
  read-only (an open defect in `docs/parity-requirements.md`).

## Not yet

- The phone shows neither the card nor the main timeline row:
  `mobileTimeline.ts` does not carry `fileChanges`, and the phone keeps
  `isMainTimelineMessage`.
- Whether agy sends whole files or fragments as `oldText`/`newText` on an
  update is not checked against a live agy; a fragment that no longer fits
  the file falls back to counts without lines.
