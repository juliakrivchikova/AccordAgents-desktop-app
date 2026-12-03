import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MEMORY_BODY_MAX_BYTES } from "../../shared/memory";
import { lineHoldsSecret, withoutSecretLines } from "../../shared/secretPatterns";
import { noteBody, noteTitle, splitFrontMatter } from "./cliMemorySync/entryText";
import { claudeProjectFolderName } from "./memberSessionFiles";
import { ProjectFolders, projectsOfChats, projectsOfMachine } from "./cliMemorySync/projects";
import { claudeIndex, claudeLoadedIndex, claudeMemoryEntry, codexSummaryEntry, codexTaskGroups } from "./cliMemorySync/stores";

test("Claude Code memory files read in both front matter formats, titled by the index", () => {
  const index = "- [Reply in Russian](reply-in-russian.md) — she writes Russian\n* [Cloud Runs feature](./cloud-runs.md) — branch\n- [Elsewhere](../x.md)\n";
  const titles = claudeIndex(index);
  assert.deepEqual(titles.get("reply-in-russian.md"), { link: "Reply in Russian", hook: "she writes Russian" });
  assert.deepEqual(titles.get("cloud-runs.md"), { link: "Cloud Runs feature", hook: "branch" });
  assert.equal(titles.has("../x.md"), false);

  // The newer format: a slug name and the type under metadata.
  const newer = "---\nname: reply-in-russian\ndescription: \"The User writes in Russian; reply in Russian.\"\nmetadata:\n  node_type: memory\n  type: feedback\n  modified: 2026-11-21T21:38:56.571Z\n---\n\nAnswer briefly.\n";
  const reply = claudeMemoryEntry("reply-in-russian.md", newer, titles.get("reply-in-russian.md"));
  assert.deepEqual(reply, { kind: "article", title: "Reply in Russian", body: "The User writes in Russian; reply in Russian.\n\nAnswer briefly.", tags: ["preference"] });

  // The older format: a name written for people, the type at the top; no index line.
  const older = "---\nname: Answer questions with words, not code changes\ndescription: CRITICAL — answer first.\ntype: feedback\n---\nWhen the user asks a question, explain.\n";
  assert.equal(claudeMemoryEntry("feedback_answer.md", older, undefined)?.title, "Answer questions with words, not code changes");

  // No task status is kept (the User, 2026-12-03): a project memory about
  // where work stands is an article, as a decision is.
  const status = claudeMemoryEntry("cloud.md", "---\nname: cloud\ndescription: remote runs; branch feature/cloud-runs, merged to beta\ntype: project\n---\nBody.", undefined);
  assert.equal(status?.kind, "article");
  assert.deepEqual(status?.tags, []);
  const decision = claudeMemoryEntry("parity.md", "---\nname: parity\ndescription: two hard requirements and the exceptions register\ntype: project\n---\nBody.", undefined);
  assert.equal(decision?.kind, "article");
  assert.equal(claudeMemoryEntry("ref.md", "---\ntype: reference\n---\nhttps://example.test/dashboard", undefined)?.kind, "article");
  // Without a title anywhere: the file's name, readable.
  assert.equal(claudeMemoryEntry("ref_dash-board.md", "---\ntype: reference\n---\nsee", undefined)?.title, "ref dash board");
  // An index that links each file by its own name (as the User's mctb
  // playground does): the name written for people, else the index line's
  // hook, else the description — never the file's name.
  const byName = claudeIndex([
    "- [user_profile.md](user_profile.md) — Developer at payment gateway, trading bot side project",
    "- [feedback_plan_first.md](feedback_plan_first.md) — Present a plan before making code changes, especially for multi-file edits",
    "- [feedback_quiet](feedback_quiet.md)",
    "- [Notes.md](Notes.md) - the old ones"
  ].join("\n"));
  const named = "---\nname: User profile and interests\ndescription: Who the user is\ntype: user\n---\nDeveloper.";
  assert.equal(claudeMemoryEntry("user_profile.md", named, byName.get("user_profile.md"))?.title, "User profile and interests");
  const slug = "---\nname: feedback_plan_first\ndescription: User wants to see a plan before code changes\ntype: feedback\n---\nPlan first.";
  assert.equal(claudeMemoryEntry("feedback_plan_first.md", slug, byName.get("feedback_plan_first.md"))?.title, "Present a plan before making code changes, especially for multi-file edits");
  const noHook = "---\nname: feedback_quiet\ndescription: Keep notifications quiet at night\ntype: feedback\n---\nQuiet.";
  assert.equal(claudeMemoryEntry("feedback_quiet.md", noHook, byName.get("feedback_quiet.md"))?.title, "Keep notifications quiet at night");
  assert.equal(claudeMemoryEntry("Notes.md", "---\ntype: reference\n---\nsee", byName.get("Notes.md"))?.title, "the old ones");
  assert.equal(claudeMemoryEntry("feedback_quiet.md", "---\nname: feedback_quiet\n---\nQuiet.", { link: "feedback_quiet.md" })?.title, "feedback_quiet");
  assert.equal(claudeMemoryEntry("feedback_quiet.md", "---\nname: feedback_quiet\n---\nQuiet.", { link: "Feedback-Quiet", hook: "the hook" })?.title, "the hook");
  // A short title someone wrote is still the title; a hook loses its Markdown.
  assert.equal(claudeMemoryEntry("todo-list.md", "---\nname: todo-list\n---\nOpen.", claudeIndex("- [todo](todo-list.md) — open items").get("todo-list.md"))?.title, "todo");
  assert.deepEqual(claudeIndex("- [x.md](x.md) — see [design](design.md) and **never** use `pkill`").get("x.md"), { link: "x.md", hook: "see design and never use pkill" });
  assert.equal(claudeIndex("- [x.md](x.md) — *never* use ~~npm~~ pnpm, see ![logo](l.png), keep snake_case_names").get("x.md")?.hook, "never use npm pnpm, see logo, keep snake_case_names");
  assert.equal(claudeMemoryEntry("preferences.md", "---\nname: preferences\n---\nShort.", claudeIndex("- [Preferences](preferences.md) — how she likes replies").get("preferences.md"))?.title, "Preferences");
  assert.equal(claudeMemoryEntry("preferences.md", "---\nname: preferences\n---\nShort.", claudeIndex("- [preferences](preferences.md) — how she likes replies").get("preferences.md"))?.title, "how she likes replies");
  // A title from the index line changes nothing of its kind.
  const proj = claudeMemoryEntry("proj_x.md", "---\nname: proj_x\ndescription: Experiment results\ntype: project\n---\nNumbers.",
    claudeIndex("- [proj_x.md](proj_x.md) — Merged to beta, waiting on review").get("proj_x.md"));
  assert.deepEqual([proj?.title, proj?.kind], ["Merged to beta, waiting on review", "article"]);
  // Nothing in it: no entry.
  assert.equal(claudeMemoryEntry("empty.md", "---\nname: empty\ntype: user\n---\n\n", undefined), undefined);
});

test("the part of a Claude Code index the CLI loads by itself: its first 200 lines, at most 25,000 characters", () => {
  const lines = Array.from({ length: 250 }, (_, index) => `- [Memory ${index}](m${index}.md) — hook ${index}`);
  const loaded = [...claudeIndex(claudeLoadedIndex(`\n\n${lines.join("\n")}\n`)).keys()];
  assert.deepEqual([loaded.length, loaded[0], loaded[199]], [200, "m0.md", "m199.md"]);
  // Long lines: cut by characters before the 200th line.
  const long = Array.from({ length: 150 }, (_, index) => `- [Memory ${index}](m${index}.md) — ${"x".repeat(240)}`);
  const kept = [...claudeIndex(claudeLoadedIndex(long.join("\n"))).keys()];
  assert.ok(kept.length < 150 && kept.length > 90, String(kept.length));
  assert.equal(kept[kept.length - 1], `m${kept.length - 1}.md`);
});

test("front matter: quotes, Windows line ends, a top-level key over a nested one", () => {
  const read = splitFrontMatter("﻿---\r\nname: 'It''s'\r\ntype: user\r\nmetadata:\r\n  type: feedback\r\n---\r\nText\r\n");
  assert.deepEqual(read.fields, { name: "It's", type: "user" });
  assert.equal(read.content, "Text\n");
  assert.deepEqual(splitFrontMatter("no front matter").fields, {});
});

test("Codex memories: one entry per task group with the folder it applies to, and the summary without its index", () => {
  const handbook = [
    "# Task Group: AccordAgents phone QA",
    "",
    "scope: phone QA",
    "applies_to: cwd=/work/accord/.worktrees/phone; reuse_rule=same repo",
    "## Task 1: run it",
    "# Task Group: AccordAgents phone QA",
    "scope: again",
    "# Task Group: Russian answers",
    "scope: chat",
    "applies_to: cwd=/private/tmp/chat-1"
  ].join("\n");
  const groups = codexTaskGroups(handbook);
  assert.deepEqual(groups.map((group) => [group.name, group.cwd ?? null, group.kind]), [
    ["MEMORY.md#AccordAgents phone QA", "/work/accord/.worktrees/phone", "runbook"],
    ["MEMORY.md#AccordAgents phone QA (2)", null, "runbook"],
    ["MEMORY.md#Russian answers", "/private/tmp/chat-1", "runbook"]
  ]);
  assert.match(groups[0].body, /^# Task Group: AccordAgents phone QA\n\nscope: phone QA/);

  const summary = codexSummaryEntry("v1\n\n## User Profile\n\nPrecise.\n\n## What's in Memory\n\n### /tmp/x\n- stuff\n\n## General Tips\n\nBe brief.\n");
  assert.equal(summary?.kind, "article");
  assert.deepEqual(summary?.tags, ["preference"]);
  assert.equal(summary?.body, "## User Profile\n\nPrecise.\n\n## General Tips\n\nBe brief.");
  assert.equal(codexSummaryEntry("v1\n"), undefined);
});

test("lines that look like secrets are left out; ordinary words about keys stay", () => {
  assert.equal(lineHoldsSecret("OPENAI_API_KEY=sk-proj-abcdefghijklmnop1234"), true);
  assert.equal(lineHoldsSecret("password: hunter2"), true);
  assert.equal(lineHoldsSecret("token = 0123456789abcdef0123456789abcdef"), true);
  assert.equal(lineHoldsSecret("Authorization: Bearer abc.def-123"), true);
  assert.equal(lineHoldsSecret("aws AKIAABCDEFGHIJKLMNOP"), true);
  assert.equal(lineHoldsSecret("ghp_abcdefghijklmnopqrstuvwxyz"), true);
  // Written as variables, in JSON and YAML: the key word ends a longer name.
  for (const line of [
    "DB_PASSWORD=hunter22", "PGPASSWORD=s3cretpw", "MY_SECRET_KEY=abc123xyz", "export GH_TOKEN=abcd1234efgh5678",
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "CLOUDFLARE_API_TOKEN=qwertyuiopasdfghjklzxcvbnm",
    "\"password\": \"hunter22\"", "\"api_key\": \"abcd1234wxyz\"", "api key: abcd1234wxyz", "  password: correcthorse9",
    "postgres://admin:S3cretPass@db.internal:5432/app", "SENTRY_AUTH_TOKEN=sntrys_abcdefghijklmnopqrstuvwxyz0123",
    "npm_abcdefghijklmnopqrstuvwxyz0123", "https://hooks.slack.com/services/T000/B000/XXXX"
  ]) assert.equal(lineHoldsSecret(line), true, line);
  for (const line of [
    "max_tokens: 4096", "MAX_TOKEN=4096", "PASSWORD_MIN_LENGTH=12", "PWD=/Users/me/projects/accord",
    "merged at 6dc75a5e9a1b2c3d4e5f60718293a4b5c6d7e8f9 into beta"
  ]) assert.equal(lineHoldsSecret(line), false, line);
  // Long hex that is not named as a commit stays a secret.
  assert.equal(lineHoldsSecret("hub key 6dc75a5e9a1b2c3d4e5f60718293a4b5c6d7e8f9"), true);
  assert.equal(lineHoldsSecret("The key is entered in Settings; the token goes to her server."), false);
  assert.equal(lineHoldsSecret("Token: the per-run one"), false);
  assert.equal(lineHoldsSecret("merged to beta 6dc75a5e, id 9a164578-838b-4b14-b945-07a110366ce0"), false);
  const text = "keep\napi_key: AIzaSyA-1234567890abcdefghijklmnopqrstu\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n-----END OPENSSH PRIVATE KEY-----\nalso keep";
  assert.deepEqual(withoutSecretLines(text), { text: "keep\nalso keep", dropped: 4 });
});

test("a note's title and body stay under the note's limits", () => {
  assert.equal([...noteTitle("x".repeat(400))].length, 160);
  const { body, dropped } = noteBody(`${"строка памяти\n".repeat(3000)}secret: abcdefgh12345678`, "~/.claude/projects/p/memory/big.md");
  assert.equal(dropped, 1);
  assert.ok(Buffer.byteLength(body) <= MEMORY_BODY_MAX_BYTES);
  assert.match(body, /…\(cut here; the whole entry is ~\/\.claude\/projects\/p\/memory\/big\.md on its device\)$/);
  // One huge line: cut inside it, never inside a character.
  const huge = noteBody("я".repeat(20_000), "f.md").body;
  assert.ok(Buffer.byteLength(huge) <= MEMORY_BODY_MAX_BYTES);
  assert.ok(!huge.includes("�"));
});

test("Claude folders map to the User's projects, a worktree's to its repository's", async () => {
  const roots: Record<string, string> = { "/work/accord/.worktrees/x": "/work/accord", "/work/tool": "/work/tool" };
  let asked = 0;
  const folders = new ProjectFolders(async (dir) => { asked += 1; return roots[dir]; });
  const projects = projectsOfChats(["/work/accord/.worktrees/x", "/work/tool/", "/work/tool/", "  "]);
  assert.deepEqual(projects, [
    { projectPath: "/work/accord/.worktrees/x", localPath: "/work/accord/.worktrees/x" },
    { projectPath: "/work/tool/", localPath: "/work/tool" }
  ]);
  const map = await folders.claudeFolders(projects);
  assert.equal(map.get("-work-accord--worktrees-x"), "/work/accord/.worktrees/x");
  assert.equal(map.get("-work-accord"), "/work/accord/.worktrees/x");
  assert.equal(map.get("-work-tool"), "/work/tool/");
  await folders.claudeFolders(projects);
  assert.equal(asked, 2, "a repository's folder is remembered");
  assert.equal(folders.projectFor(projects, "/work/accord/.worktrees/x/src"), "/work/accord/.worktrees/x");
  assert.equal(folders.projectFor(projects, "/work/toolbox"), undefined);

  assert.equal(await folders.claudeFolderWithin("-work-accord-apps-x", projects), undefined, "not on disk: no project");

  // A cloud machine: the copies the computer published, and chats without one.
  assert.deepEqual(projectsOfMachine({ "/work/accord": "/home/u/copies/accord" }, ["/home/u/copies/accord", "/work/same-folder"]), [
    { projectPath: "/work/accord", localPath: "/home/u/copies/accord" },
    { projectPath: "/work/same-folder", localPath: "/work/same-folder" }
  ]);
});

test("a Claude folder inside a project belongs to the deepest project holding it on disk", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "accord-cli-folders-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ideas = path.join(root, "IdeaProjects");
  for (const dir of ["mctb-all/apps/mctb-playground", "tool-box/src", "accord/.worktrees/fix/web", "accord-main/apps/site"]) await mkdir(path.join(ideas, dir), { recursive: true });
  // Her chats: the projects folder itself (one chat), mctb-all, and a
  // project whose name only starts like another folder's ("tool").
  const projects = projectsOfChats([ideas, path.join(ideas, "mctb-all"), path.join(ideas, "tool"), path.join(ideas, "accord", ".worktrees", "fix")]);
  const roots: Record<string, string> = { [path.join(ideas, "accord", ".worktrees", "fix")]: path.join(ideas, "accord-main") };
  const folders = new ProjectFolders(async (dir) => roots[dir]);
  const folderOf = (...parts: string[]) => claudeProjectFolderName(path.join(ideas, ...parts))!;

  // The nested repository the User's memory came from: mctb-all, not the
  // projects folder above it.
  assert.deepEqual(await folders.claudeFolderWithin(folderOf("mctb-all", "apps", "mctb-playground"), projects),
    { projectPath: path.join(ideas, "mctb-all"), within: "apps-mctb-playground" });
  // "tool-box" is not inside "tool", whose name starts the same: the
  // projects folder holds it.
  assert.deepEqual(await folders.claudeFolderWithin(folderOf("tool-box", "src"), projects), { projectPath: ideas, within: "tool-box-src" });
  // A dot folder (worktrees). The rest of a project's repository is not the
  // project: a folder of the worktree's main checkout goes to the projects
  // folder holding it, not to the worktree.
  assert.deepEqual(await folders.claudeFolderWithin(folderOf("accord", ".worktrees", "fix", "web"), projects),
    { projectPath: path.join(ideas, "accord", ".worktrees", "fix"), within: "web" });
  assert.deepEqual(await folders.claudeFolderWithin(folderOf("accord-main", "apps", "site"), projects), { projectPath: ideas, within: "accord-main-apps-site" });
  // The order the projects come in changes nothing.
  assert.deepEqual(await folders.claudeFolderWithin(folderOf("mctb-all", "apps", "mctb-playground"), [...projects].reverse()),
    { projectPath: path.join(ideas, "mctb-all"), within: "apps-mctb-playground" });
  // Gone from disk, or outside every project: none.
  assert.equal(await folders.claudeFolderWithin(folderOf("mctb-all", "apps", "gone"), projects), undefined);
  assert.equal(await folders.claudeFolderWithin(claudeProjectFolderName(path.join(root, "elsewhere", "x"))!, projects), undefined);
  // A folder that cannot be read does not stop the search; with nothing else
  // to look in, the failure is said (not taken as "in no project").
  const denied = new ProjectFolders(async () => undefined, Date.now, async (dir) => {
    if (dir === "/p/a") throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    return ({ "/p": ["a", "a-b"], "/p/a-b": ["c"] } as Record<string, string[]>)[dir] ?? [];
  });
  const p = projectsOfChats(["/p"]);
  assert.deepEqual(await denied.claudeFolderWithin("-p-a-b-c", p), { projectPath: "/p", within: "a-b-c" });
  // A folder not to be read is a lasting answer: not there.
  assert.equal(await denied.claudeFolderWithin("-p-a-x", p), undefined);
  // A deeper project that cannot be looked in does not stop a project holding it.
  const stale = new ProjectFolders(async () => undefined, Date.now, async (dir) => {
    if (dir === "/n/work") throw Object.assign(new Error("EIO"), { code: "EIO" });
    return ({ "/n": ["work", "work-apps"], "/n/work-apps": ["x"] } as Record<string, string[]>)[dir] ?? [];
  });
  assert.deepEqual(await stale.claudeFolderWithin("-n-work-apps-x", projectsOfChats(["/n", "/n/work"])), { projectPath: "/n", within: "work-apps-x" });
  // A disk not answering, with nothing else to look in: the failure is said.
  await assert.rejects(stale.claudeFolderWithin("-n-work-zz", projectsOfChats(["/n/work"])), /EIO/);
  // A folder that never answers (a network disk gone): given up after a
  // while, and not asked again while the first listing still hangs.
  let asks = 0;
  const hung = new ProjectFolders(async () => undefined, Date.now, (dir) => {
    if (dir !== "/net/share") return Promise.resolve([]);
    asks += 1;
    return new Promise<string[]>(() => undefined);
  }, 50);
  await assert.rejects(hung.claudeFolderWithin("-net-share-apps-x", projectsOfChats(["/net/share/"])), /did not answer/);
  await assert.rejects(hung.claudeFolderWithin("-net-share-apps-x", projectsOfChats(["/net/share"])), /did not answer/);
  assert.equal(asks, 1);
  // Without the projects folder as a project, a folder in no project stays in none.
  assert.equal(await folders.claudeFolderWithin(folderOf("tool-box", "src"), projects.filter((project) => project.projectPath !== ideas)), undefined);
});
