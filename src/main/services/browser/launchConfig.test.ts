import assert from "node:assert/strict";
import test from "node:test";
import { chatToolPermissionCoveredByScopes, chatToolPermissionScope, type ChatToolPermissionScope } from "../../../shared/toolPermissionScope";
import { devServerCommandLine, launchConfigFor, parseLaunchConfig, withAutoVerify } from "./launchConfig";

const ROOT = "/project";
const one = (entry: Record<string, unknown>) => parseLaunchConfig(JSON.stringify({ configurations: [{ name: "web", ...entry }] }), ROOT).servers[0]!;

test("a launch.json as editors keep it is read: comments, trailing commas, the project's folder", () => {
  const { servers, autoVerify } = parseLaunchConfig(`{
    // the site
    "version": "0.0.1", /* kept */
    "autoVerify": false,
    "configurations": [
      { "name": "web", "runtimeExecutable": "npm", "runtimeArgs": ["run", "dev"], "port": 4000, "cwd": "\${workspaceFolder}/web", "env": { "DIR": "\${workspaceFolder}", "N": 1 }, },
      { "name": "api", "program": "server.js", "args": ["--url", "http://x // not a comment, }"], "autoPort": true }, // last
    ],
  }`, ROOT);
  assert.equal(autoVerify, false);
  assert.deepEqual(servers, [
    { name: "web", port: 4000, command: { file: "npm", args: ["run", "dev"], cwd: "/project/web", env: { DIR: "/project", N: "1" } } },
    { name: "api", port: 3000, autoPort: true, command: { file: "node", args: ["server.js", "--url", "http://x // not a comment, }"], cwd: "/project", env: {} } }
  ]);
  assert.equal(devServerCommandLine(servers[1]!), "node server.js --url 'http://x // not a comment, }'");
});

test("a server someone else runs is only opened, at its own port", () => {
  assert.deepEqual(one({ url: "https://staging.example.com/app" }), { name: "web", port: 3000, url: "https://staging.example.com/app" });
  assert.deepEqual(one({ url: "http://localhost:8080" }), { name: "web", port: 8080, url: "http://localhost:8080/" });
});

test("the command shown for approval names the variables the file sets, each value as it is", () => {
  const lines: Array<[env: Record<string, unknown>, line: string]> = [
    [{}, "npm run dev"],
    [{ PORT: 1, NODE_OPTIONS: "--require ./x.js" }, "PORT=1 NODE_OPTIONS='--require ./x.js' npm run dev"],
    [{ EMPTY: "", PATH: "./bin:$PATH" }, "EMPTY='' PATH='./bin:$PATH' npm run dev"],
    [{ QUOTED: `it's "$(id)" \`id\`` }, `QUOTED='it'\\''s "$(id)" \`id\`' npm run dev`]
  ];
  const saved: ChatToolPermissionScope[] = [{ kind: "commands", prefixes: ["npm run dev"] }];
  for (const [env, line] of lines) {
    const command = devServerCommandLine(one({ runtimeExecutable: "npm", runtimeArgs: ["run", "dev"], env }));
    assert.equal(command, line);
    // Allowed for the chat, the plain command never lets one with variables through.
    const plain = Object.keys(env).length === 0;
    assert.equal(chatToolPermissionScope("Bash", { command }) !== undefined, plain, line);
    assert.equal(chatToolPermissionCoveredByScopes("Bash", { command }, saved), plain, line);
  }
});

test("what is wrong with the file is said", () => {
  const wrong: Array<[string, RegExp]> = [
    ["{", /not valid JSON/],
    ["[]", /no "configurations" list/],
    [`{"configurations": {}}`, /no "configurations" list/],
    [`{"configurations": [{}]}`, /has no name/],
    [`{"configurations": [{"name": "a", "url": "http://x.dev"}, {"name": "a", "url": "http://y.dev"}]}`, /Two configurations are named "a"/]
  ];
  for (const [source, problem] of wrong) assert.throws(() => parseLaunchConfig(source, ROOT), problem, source);
  const entries: Array<[Record<string, unknown>, RegExp]> = [
    [{}, /web: "runtimeExecutable" or "url" is required/],
    [{ runtimeExecutable: "npm", port: 70_000 }, /"port" must be/],
    [{ runtimeExecutable: "npm", runtimeArgs: "run dev" }, /"runtimeArgs" must be a list/],
    [{ runtimeExecutable: "npm", env: { "A B": 1 } }, /no variable can have: "A B"/],
    [{ runtimeExecutable: "npm", env: { "A=1;B": 1 } }, /no variable can have/],
    [{ runtimeExecutable: "npm", cwd: "../other" }, /outside the project/],
    [{ runtimeExecutable: "npm", cwd: "/project-other" }, /outside the project/],
    [{ url: "file:///etc/hosts" }, /must start with http/],
    [{ url: "http://localhost:3000/admin" }, /must have no path/],
    [{ url: "http://localhost:3000", port: 4000 }, /different ports/]
  ];
  for (const [entry, problem] of entries) assert.throws(() => one(entry), problem, JSON.stringify(entry));
  assert.deepEqual(parseLaunchConfig("{}", ROOT), { servers: [], autoVerify: true });
});

test("turning autoVerify over leaves the rest of the file as written", () => {
  const source = `{\n  // mine\n  "configurations": []\n}`;
  const off = withAutoVerify(source, false);
  assert.equal(parseLaunchConfig(off, ROOT).autoVerify, false);
  assert.match(off, /\/\/ mine/);
  assert.equal(withAutoVerify(off, true), off.replace("false", "true"));
});

test("a first launch.json runs the project's own dev script, on the port it serves", () => {
  const made = (scripts: Record<string, string>, files: string[] = []) => {
    const server = parseLaunchConfig(launchConfigFor(JSON.stringify({ scripts }), files), ROOT).servers[0]!;
    return `${devServerCommandLine(server)} ${server.port}`;
  };
  assert.equal(made({ dev: "vite", start: "node ." }), "npm run dev 5173");
  assert.equal(made({ dev: "next dev -p 4100" }, ["pnpm-lock.yaml"]), "pnpm run dev 4100");
  assert.equal(made({ start: "PORT=8081 node ." }, ["yarn.lock"]), "yarn run start 8081");
  assert.equal(made({ dev: "astro dev" }, ["bun.lockb"]), "bun run dev 4321");
  assert.equal(made({ serve: "node ." }), "npm run serve 3000");
  assert.throws(() => launchConfigFor(`{"scripts":{"build":"tsc"}}`, []), /has no "dev", "start", "serve" script/);
});
