import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CommandError, type CommandResult } from "./command";
import { PluginCli, type InstalledPlugin, type PluginCliOutcome } from "./pluginMirror/pluginCli";
import { MachinePluginMirror } from "./pluginMirror/machinePluginMirror";
import { DesktopPluginMirror } from "./pluginMirror/desktopPluginMirror";
import { withPluginInstalls } from "./pluginMirror/pluginCatalog";
import { isMachineSettingsDocument, type MachineLinkStatus } from "../../shared/machineLink";
import { machinePluginReportsFromWire, pluginMirrorSetFromWire, type MirroredPlugin, type PluginMirrorProviderKind } from "../../shared/pluginMirror";
import type { PluginCatalogItem } from "../../shared/types";

function result(args: string[], stdout: string, exitCode = 0, stderr = ""): CommandResult {
  return { command: "cli", args, stdout, stderr, exitCode, timedOut: false };
}

/** A CLI that answers from a table of `args.join(" ")` and records each call. */
function fakeCli(answers: Record<string, CommandResult | ((args: string[]) => CommandResult)>, env: NodeJS.ProcessEnv = { HOME: "/home/test" }): { cli: PluginCli; calls: string[] } {
  const calls: string[] = [];
  const cli = new PluginCli({
    environment: async () => env,
    resolve: async (command) => `/bin/${command}`,
    run: async (command, args) => {
      const line = `${path.basename(command)} ${args.join(" ")}`;
      calls.push(line);
      const answer = answers[line];
      if (!answer) throw new Error(`unexpected: ${line}`);
      const value = typeof answer === "function" ? answer(args) : answer;
      if (value.exitCode !== 0) throw new CommandError("failed", value);
      return value;
    }
  });
  return { cli, calls };
}

test("Claude Code: only user-scope plugins of reachable marketplaces are the computer's own", async () => {
  const { cli } = fakeCli({
    "claude plugin list --json": result([], JSON.stringify([
      { id: "context7@claude-plugins-official", scope: "user", enabled: true },
      { id: "typescript-lsp@claude-plugins-official", scope: "user", enabled: false },
      { id: "local-thing@my-folder", scope: "user", enabled: true },
      { id: "cc-plugin-verbs@builtin", scope: "user", enabled: true },
      { id: "finance@synced", scope: "synced", enabled: true },
      { id: "project-only@claude-plugins-official", scope: "project", enabled: true },
      { id: "frontend-design@anthropic-plugin-directory", scope: "user", enabled: true }
    ])),
    "claude plugin marketplace list --json": result([], JSON.stringify([
      { name: "claude-plugins-official", source: "github", repo: "anthropics/claude-plugins-official" },
      { name: "my-folder", source: "directory", path: "/Users/me/plugins" }
    ]))
  });
  assert.deepEqual(await cli.installed("claude-code"), [
    { pluginId: "context7@claude-plugins-official", enabled: true, marketplaceSource: "anthropics/claude-plugins-official" },
    { pluginId: "typescript-lsp@claude-plugins-official", enabled: false, marketplaceSource: "anthropics/claude-plugins-official" },
    { pluginId: "local-thing@my-folder", enabled: true, localOnly: true },
    { pluginId: "frontend-design@anthropic-plugin-directory", enabled: true }
  ]);
});

test("Claude Code: an install from another computer's marketplace names its source; a refused command comes back for review", async () => {
  const sha = "4c0b1223c8924d6eb639de88a9ebb383e3969102c826ec1fae8024c9567e338f";
  const { cli, calls } = fakeCli({
    "claude plugin install context7 --marketplace anthropics/claude-plugins-official --scope user --json":
      result([], '{"command":"install","outcome":"ok","pluginId":"context7@claude-plugins-official"}\n'),
    "claude plugin install xcode@claude-plugins-official --scope user --json": result([],
      `"xcode" is installed by running a command\n{"command":"install","outcome":"failed","message":"xcode is installed by running a command","failureCode":"command_source_refused","shownCommand":{"command":"xcrun agent plugin path","sha256":"${sha}"}}\n`, 1),
    [`claude plugin install xcode@claude-plugins-official --scope user --json --accept-command ${sha}`]: result([], '{"command":"install","outcome":"ok"}\n'),
    "claude plugin uninstall gone@claude-plugins-official --scope user --json":
      result([], '{"command":"uninstall","outcome":"failed","message":"not found in installed plugins","failureCode":"not_installed"}', 1)
  });
  assert.deepEqual(await cli.install("claude-code", { pluginId: "context7@claude-plugins-official", marketplaceSource: "anthropics/claude-plugins-official" }), { ok: true });
  assert.deepEqual(await cli.install("claude-code", { pluginId: "xcode@claude-plugins-official" }), {
    ok: false, message: "xcode is installed by running a command", review: { command: "xcrun agent plugin path", sha256: sha }
  });
  assert.deepEqual(await cli.install("claude-code", { pluginId: "xcode@claude-plugins-official", acceptedCommandSha256: sha }), { ok: true });
  // Already gone is what Remove asked for.
  assert.deepEqual(await cli.remove("claude-code", "gone@claude-plugins-official"), { ok: true });
  assert.equal(calls.length, 4);
});

test("Codex: plugins are read one marketplace at a time; a missing marketplace is added from its source first", async () => {
  const marketplaces = { marketplaces: [
    { name: "openai-curated", root: "/x" },
    { name: "openai-bundled", root: "/y", marketplaceSource: { sourceType: "local", source: "/Users/me/.codex/.tmp/bundled-marketplaces/openai-bundled" } },
    { name: "mine", root: "/z", marketplaceSource: { sourceType: "local", source: "/Users/me/work/my-plugins" } }
  ] };
  let added = false;
  const { cli, calls } = fakeCli({
    "codex plugin marketplace list --json": () => result([], JSON.stringify(added
      ? { marketplaces: [...marketplaces.marketplaces, { name: "sentry-plugin-marketplace", marketplaceSource: { sourceType: "git", source: "https://github.com/getsentry/plugin-codex.git" } }] }
      : marketplaces)),
    "codex plugin list --json -m openai-curated": result([], JSON.stringify({ installed: [{ pluginId: "github@openai-curated", installed: true, enabled: true }], available: [] })),
    "codex plugin list --json -m openai-bundled": result([], JSON.stringify({ installed: [{ pluginId: "chrome@openai-bundled", installed: true, enabled: true }], available: [] })),
    "codex plugin list --json -m mine": result([], JSON.stringify({ installed: [{ pluginId: "tool@mine", installed: true, enabled: true }], available: [] })),
    "codex plugin marketplace add https://github.com/getsentry/plugin-codex.git": () => { added = true; return result([], "Added marketplace"); },
    "codex plugin add sentry@sentry-plugin-marketplace --json": result([], JSON.stringify({ pluginId: "sentry@sentry-plugin-marketplace" })),
    "codex plugin add nope@openai-curated --json": result([], "", 1, "Error: plugin `nope` was not found in marketplace `openai-curated`")
  });
  assert.deepEqual(await cli.installed("codex-cli"), [
    { pluginId: "github@openai-curated", enabled: true },
    // Codex brings its bundled marketplace everywhere; a folder of the User's is only here.
    { pluginId: "chrome@openai-bundled", enabled: true },
    { pluginId: "tool@mine", enabled: true, localOnly: true }
  ]);
  assert.deepEqual(await cli.install("codex-cli", { pluginId: "sentry@sentry-plugin-marketplace", marketplaceSource: "https://github.com/getsentry/plugin-codex.git" }), { ok: true });
  assert.ok(calls.indexOf("codex plugin marketplace add https://github.com/getsentry/plugin-codex.git") < calls.indexOf("codex plugin add sentry@sentry-plugin-marketplace --json"));
  assert.deepEqual(await cli.install("codex-cli", { pluginId: "nope@openai-curated" }), { ok: false, message: "plugin `nope` was not found in marketplace `openai-curated`" });
});

test("a git marketplace added with a ref and folders is added the same way on a machine", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "plugin-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await mkdir(path.join(home, ".claude", "plugins"), { recursive: true });
  const sentry = "https://github.com/getsentry/plugin-codex.git";
  await writeFile(path.join(home, ".codex", "config.toml"), `[marketplaces.sentry-plugin-marketplace]\nsource_type = "git"\nsource = "${sentry}"\nref = "main"\nsparse_paths = ["plugins", ".agents"]\n`);
  await writeFile(path.join(home, ".claude", "plugins", "known_marketplaces.json"), JSON.stringify({ mono: { source: { source: "github", repo: "o/mono", ref: "v2", sparsePaths: [".claude-plugin", "plugins"] } } }));
  const { cli: here } = fakeCli({
    "claude plugin list --json": result([], JSON.stringify([{ id: "tool@mono", scope: "user", enabled: true }])),
    "claude plugin marketplace list --json": result([], JSON.stringify([{ name: "mono", source: "github", repo: "o/mono", ref: "v2" }])),
    "codex plugin marketplace list --json": result([], JSON.stringify({ marketplaces: [{ name: "sentry-plugin-marketplace", marketplaceSource: { sourceType: "git", source: sentry } }] })),
    "codex plugin list --json -m sentry-plugin-marketplace": result([], JSON.stringify({ installed: [{ pluginId: "sentry@sentry-plugin-marketplace", installed: true, enabled: true }] }))
  }, { HOME: home });
  const [claudeTool] = await here.installed("claude-code");
  const [codexSentry] = await here.installed("codex-cli");
  assert.deepEqual(claudeTool, { pluginId: "tool@mono", enabled: true, marketplaceSource: "o/mono", marketplaceRef: "v2", marketplaceSparsePaths: [".claude-plugin", "plugins"] });
  assert.deepEqual(codexSentry, { pluginId: "sentry@sentry-plugin-marketplace", enabled: true, marketplaceSource: sentry, marketplaceRef: "main", marketplaceSparsePaths: ["plugins", ".agents"] });

  const { cli: machine, calls } = fakeCli({
    "claude plugin marketplace list --json": result([], "[]"),
    "claude plugin marketplace add o/mono#v2 --json --sparse .claude-plugin plugins": result([], '{"command":"marketplace-add","outcome":"ok"}'),
    "claude plugin install tool@mono --scope user --json": result([], '{"command":"install","outcome":"ok"}'),
    "codex plugin marketplace list --json": result([], JSON.stringify({ marketplaces: [] })),
    [`codex plugin marketplace add ${sentry} --ref main --sparse plugins --sparse .agents`]: result([], "Added marketplace"),
    "codex plugin add sentry@sentry-plugin-marketplace --json": result([], "{}")
  });
  const { enabled: _claude, ...claudeWanted } = claudeTool;
  const { enabled: _codex, ...codexWanted } = codexSentry;
  assert.deepEqual(await machine.install("claude-code", claudeWanted), { ok: true });
  assert.deepEqual(await machine.install("codex-cli", codexWanted), { ok: true });
  assert.equal(calls.length, 6);
});

test("a CLI that cannot list its plugins is an error, never an empty list", async () => {
  const { cli } = fakeCli({ "claude plugin list --json": result([], "", 1, "claude: command not found"), "claude plugin marketplace list --json": result([], "[]") });
  await assert.rejects(cli.installed("claude-code"), /could not list its plugins/);
});

/** A machine's CLIs as a fake: what is installed, and what each install answers. */
function fakeMachineCli(installed: Partial<Record<PluginMirrorProviderKind, InstalledPlugin[] | Error>>, refuse: Record<string, string> = {}) {
  const calls: string[] = [];
  const state = { ...installed };
  return {
    calls,
    cli: {
      installed: async (provider: PluginMirrorProviderKind) => {
        const value = state[provider];
        if (value instanceof Error) throw value;
        return value ?? [];
      },
      install: async (provider: PluginMirrorProviderKind, plugin: MirroredPlugin): Promise<PluginCliOutcome> => {
        calls.push(`install ${provider} ${plugin.pluginId}${plugin.marketplaceSource ? ` from ${plugin.marketplaceSource}` : ""}`);
        if (refuse[plugin.pluginId]) return { ok: false, message: refuse[plugin.pluginId] };
        const list = state[provider];
        if (Array.isArray(list)) state[provider] = [...list.filter((entry) => entry.pluginId !== plugin.pluginId), { pluginId: plugin.pluginId, enabled: true }];
        return { ok: true };
      },
      remove: async (provider: PluginMirrorProviderKind, pluginId: string): Promise<PluginCliOutcome> => {
        calls.push(`remove ${provider} ${pluginId}`);
        const list = state[provider];
        if (Array.isArray(list)) state[provider] = list.filter((entry) => entry.pluginId !== pluginId);
        return { ok: true };
      }
    }
  };
}

test("a machine installs what its computer has, removes only what it installed for it, and says where each stands", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "plugin-mirror-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { cli, calls } = fakeMachineCli({
    "claude-code": [{ pluginId: "already@claude-plugins-official", enabled: true }, { pluginId: "own-choice@claude-plugins-official", enabled: true }],
    "codex-cli": []
  }, { "broken@claude-plugins-official": "Plugin \"broken\" not found in any configured marketplace" });
  const reports: string[][] = [];
  let reloads = 0;
  const mirror = new MachinePluginMirror({
    cli, statePath: path.join(dir, "plugin-mirror.json"), retryMs: 60_000,
    onReports: (list) => reports.push(list.map((report) => `${report.pluginId}:${report.state}`)),
    onPluginsChanged: () => { reloads += 1; },
    log: () => undefined
  });
  t.after(() => mirror.close());
  await mirror.setWanted({
    "claude-code": [
      { pluginId: "already@claude-plugins-official" },
      { pluginId: "context7@claude-plugins-official", marketplaceSource: "anthropics/claude-plugins-official" },
      { pluginId: "broken@claude-plugins-official" }
    ]
  });
  assert.deepEqual(calls, [
    "install claude-code context7@claude-plugins-official from anthropics/claude-plugins-official",
    "install claude-code broken@claude-plugins-official"
  ]);
  assert.equal(reloads, 1);
  assert.deepEqual(mirror.currentReports().map((report) => [report.pluginId, report.state, report.message ?? ""]), [
    ["already@claude-plugins-official", "installed", ""],
    ["context7@claude-plugins-official", "installed", ""],
    ["broken@claude-plugins-official", "failed", "Plugin \"broken\" not found in any configured marketplace"]
  ]);
  assert.deepEqual(reports.at(-1), ["already@claude-plugins-official:installed", "context7@claude-plugins-official:installed", "broken@claude-plugins-official:failed"]);
  // Codex was not in the set: nothing happened to it.
  assert.equal(calls.some((call) => call.includes("codex-cli")), false);

  // The computer dropped two: the one the machine installed for it goes, the
  // User's own choice on the machine stays, and what was not in the set stays.
  calls.length = 0;
  await mirror.setWanted({ "claude-code": [{ pluginId: "already@claude-plugins-official" }] });
  assert.deepEqual(calls, ["remove claude-code context7@claude-plugins-official"]);
  assert.deepEqual(mirror.currentReports().map((report) => report.pluginId), ["already@claude-plugins-official"]);
  const kept = JSON.parse(await readFile(path.join(dir, "plugin-mirror.json"), "utf8")) as { owned: Record<string, string[]> };
  assert.deepEqual(kept.owned["claude-code"], []);
  // One that was on the machine before the computer wanted it stays when
  // the computer drops it too.
  calls.length = 0;
  await mirror.setWanted({ "claude-code": [] });
  assert.deepEqual(calls, []);

  // A computer from before says nothing about plugins: nothing changes.
  calls.length = 0;
  await mirror.setWanted(undefined);
  assert.deepEqual(calls, []);
});

test("a machine whose CLI cannot say what it has installs and removes nothing for it", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "plugin-mirror-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { cli, calls } = fakeMachineCli({ "codex-cli": new Error("Codex could not list its plugins: codex: command not found") });
  const mirror = new MachinePluginMirror({ cli, statePath: path.join(dir, "state.json"), retryMs: 60_000, onReports: () => undefined, onPluginsChanged: () => undefined, log: () => undefined });
  t.after(() => mirror.close());
  await mirror.setWanted({ "codex-cli": [{ pluginId: "github@openai-curated" }] });
  assert.deepEqual(calls, []);
  assert.deepEqual(mirror.currentReports(), [{ providerKind: "codex-cli", pluginId: "github@openai-curated", state: "failed", message: "Codex could not list its plugins: codex: command not found" }]);
});

function machine(overrides: Partial<MachineLinkStatus> = {}): MachineLinkStatus {
  return { machineId: "m1", name: "dev-box", connected: true, lastHello: { pluginMirrorSupported: true } as MachineLinkStatus["lastHello"], ...overrides };
}

test("this computer gives its machines its enabled plugins from reachable marketplaces, and says where each stands", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "plugin-desktop-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let machines: MachineLinkStatus[] = [];
  let published = 0;
  let localChanges = 0;
  const installed: InstalledPlugin[] = [
    { pluginId: "context7@claude-plugins-official", enabled: true, marketplaceSource: "anthropics/claude-plugins-official" },
    { pluginId: "off@claude-plugins-official", enabled: false, marketplaceSource: "anthropics/claude-plugins-official" },
    { pluginId: "mine@my-folder", enabled: true, localOnly: true }
  ];
  const mirror = new DesktopPluginMirror({
    cli: {
      installed: async (provider) => {
        if (provider === "codex-cli") throw new Error("Codex is not installed");
        return installed;
      },
      available: async () => [],
      install: async (_provider, plugin) => {
        installed.push({ pluginId: plugin.pluginId, enabled: true });
        return { ok: true };
      },
      remove: async () => ({ ok: true })
    },
    machines: () => machines,
    statePath: path.join(dir, "plugin-commands.json"),
    onSetChanged: () => { published += 1; },
    onLocalPluginsChanged: () => { localChanges += 1; },
    log: () => undefined,
    computerName: "This Mac"
  });
  assert.equal(mirror.current(), undefined);
  await mirror.refresh();
  // Codex could not be read: it is left out, so machines keep theirs.
  assert.deepEqual(mirror.current(), { "claude-code": [{ pluginId: "context7@claude-plugins-official", marketplaceSource: "anthropics/claude-plugins-official" }] });
  assert.equal(published, 1);
  await mirror.refresh();
  assert.equal(published, 1, "the same set is not given again");

  assert.equal(mirror.places("claude-code", "context7@claude-plugins-official"), undefined, "no machines, no places");
  machines = [
    machine(),
    machine({ machineId: "m2", name: "offline-box", connected: false }),
    machine({ machineId: "m3", name: "old-box", lastHello: { appVersion: "1.11.0" } as MachineLinkStatus["lastHello"] }),
    machine({ machineId: "m4", name: "done-box", plugins: [{ providerKind: "claude-code", pluginId: "context7@claude-plugins-official", state: "installed" }] }),
    machine({ machineId: "m5", name: "failed-box", plugins: [{ providerKind: "claude-code", pluginId: "context7@claude-plugins-official", state: "failed", message: "network down" }] })
  ];
  assert.deepEqual(mirror.places("claude-code", "context7@claude-plugins-official")?.map((place) => [place.name, place.state, place.message ?? ""]), [
    ["This Mac", "installed", ""],
    ["dev-box", "installing", ""],
    ["offline-box", "waiting", "Installs when offline-box is on."],
    ["old-box", "waiting", "Installs once old-box's program is updated."],
    ["done-box", "installed", ""],
    ["failed-box", "failed", "network down"]
  ]);
  assert.equal(mirror.places("claude-code", "mine@my-folder")?.[1]?.state, "unavailable");
  // A machine whose owner turned plugins off, or has not chosen yet, is not told to be installing one.
  const held = mirror.places("claude-code", "context7@claude-plugins-official", new Map([["m4", "off"], ["m5", "not-chosen"]]));
  assert.deepEqual(held?.map((place) => place.state), ["installed", "installing", "waiting", "waiting", "unavailable", "waiting"]);

  const sha = "a".repeat(64);
  assert.deepEqual(await mirror.install("claude-code", "xcode@claude-plugins-official", sha), { ok: true });
  assert.equal(localChanges, 1);
  assert.equal(published, 2);
  // The command the User allowed goes to the machines with the plugin.
  assert.deepEqual(mirror.current()?.["claude-code"]?.find((plugin) => plugin.pluginId === "xcode@claude-plugins-official"), { pluginId: "xcode@claude-plugins-official", acceptedCommandSha256: sha });
});

test("Settings → Plugins: installed ones get Remove and their places, offered ones Install, each once", () => {
  const item = (overrides: Partial<PluginCatalogItem>): PluginCatalogItem => ({
    id: overrides.name ?? "x", name: "x", displayName: "X", providerKind: "claude-code", sourceScope: "bundled", sourceLabel: "cache",
    installRecords: [], installedProviderKinds: [], invocation: { kind: "mcp-passive" }, providerAvailability: [], ...overrides
  });
  const decorated = withPluginInstalls({
    plugins: [
      item({ name: "context7", installedProviderKinds: ["claude-code"], installRecords: [{ providerKind: "claude-code", key: "context7@claude-plugins-official", enabled: true, sourceLabel: "Claude installed" }] }),
      item({ name: "finance", installedProviderKinds: ["claude-code"], installRecords: [{ providerKind: "claude-code", key: "finance@synced", enabled: true, sourceLabel: "Claude installed" }] }),
      item({ name: "slack" })
    ],
    diagnostics: { checkedSources: [], errors: [], updatedAt: "" }
  }, {
    installedOn: (provider) => provider === "claude-code"
      ? [{ pluginId: "context7@claude-plugins-official", enabled: true }, { pluginId: "frontend-design@anthropic-plugin-directory", enabled: true }]
      : [],
    availableOn: (provider) => provider === "claude-code"
      ? [{ pluginId: "slack@claude-plugins-official", name: "slack", marketplaceName: "claude-plugins-official" }, { pluginId: "linear@claude-plugins-official", name: "linear", description: "Issues", marketplaceName: "claude-plugins-official" }]
      : [],
    places: () => [{ name: "This Mac", state: "installed" }]
  });
  assert.deepEqual(decorated.plugins.map((plugin) => [plugin.name, plugin.installTarget?.pluginId ?? "", plugin.places?.length ?? 0]), [
    ["context7", "context7@claude-plugins-official", 1],
    // Synced from the account by the CLI itself: not this computer's to remove.
    ["finance", "", 0],
    ["slack", "slack@claude-plugins-official", 0],
    // Installed where the files read did not look (CLAUDE_CONFIG_DIR): still listed as installed.
    ["frontend-design", "frontend-design@anthropic-plugin-directory", 1],
    ["linear", "linear@claude-plugins-official", 0]
  ]);
  assert.deepEqual(decorated.plugins.find((plugin) => plugin.name === "frontend-design")?.installedProviderKinds, ["claude-code"]);
});

test("the plugin set and the machine's reports are checked where they cross devices", () => {
  assert.deepEqual(pluginMirrorSetFromWire({ "claude-code": [{ pluginId: "a@b" }] }), { "claude-code": [{ pluginId: "a@b" }] });
  // One entry a machine cannot use is left out; the rest still applies.
  assert.deepEqual(pluginMirrorSetFromWire({
    "gemini-cli": [{ pluginId: "x@y" }],
    "claude-code": [{ pluginId: "../etc@b" }, { pluginId: "a@b", acceptedCommandSha256: "nope", marketplaceSource: "o/r".repeat(1000) }]
  }), { "claude-code": [{ pluginId: "a@b" }] });
  assert.equal(pluginMirrorSetFromWire("all"), undefined);
  // A document with an odd plugin set is still read: its settings apply.
  assert.equal(isMachineSettingsDocument({ version: 1, settings: {}, projects: {}, plugins: { "codex-cli": "all" } }), true);
  assert.deepEqual(machinePluginReportsFromWire([
    { providerKind: "codex-cli", pluginId: "a@b", state: "installed" },
    { providerKind: "codex-cli", pluginId: "a@b", state: "exploded" },
    { providerKind: "codex-cli", pluginId: "no-at", state: "installed" }
  ]), [{ providerKind: "codex-cli", pluginId: "a@b", state: "installed" }]);
});

test("a live member CLI loads plugins changed since it started before its next turn, once", async () => {
  const { WarmAgents } = await import("./cliAgents/warm/warmAgents");
  const logs: string[] = [];
  const warm = new WarmAgents(
    { cliRuns: { writeDebugLog: async (event: string) => { logs.push(event); } }, warmAgentClose: { closingWarmAgents: new Set() } } as never,
    {}
  );
  const controls: Array<Record<string, unknown>> = [];
  let reconciles = 0;
  const claude = { providerKind: "claude-code", key: "c", control: async (request: Record<string, unknown>) => { controls.push(request); return {}; } } as never as import("./cliAgents/types").WarmAgentEntry;
  const codex = { providerKind: "codex-cli", key: "x", reloadPlugins: async () => { reconciles += 1; } } as never as import("./cliAgents/types").WarmAgentEntry;
  // Both started after the plugins they have (createTrackedWarmAgent records it).
  claude.pluginsGeneration = 0;
  codex.pluginsGeneration = 0;
  await warm.loadPlugins(claude);
  await warm.loadPlugins(codex);
  assert.deepEqual(controls, []);
  assert.equal(reconciles, 0);
  warm.pluginsChanged();
  await warm.loadPlugins(claude);
  await warm.loadPlugins(codex);
  await warm.loadPlugins(claude);
  assert.deepEqual(controls, [{ subtype: "reload_plugins" }]);
  assert.equal(reconciles, 1);
  // A CLI that refuses is told once; its turn runs on.
  const refusing = { providerKind: "codex-cli", key: "r", pluginsGeneration: 0, reloadPlugins: async () => { throw new Error("unknown method"); } } as never as import("./cliAgents/types").WarmAgentEntry;
  await warm.loadPlugins(refusing);
  await warm.loadPlugins(refusing);
  assert.equal(logs.filter((event) => event === "cli.plugins.reload-failed").length, 1);
});
