import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { DevServers } from "./devServers";
import { LAUNCH_CONFIG_FILE } from "./launchConfig";

const SERVE = `require("node:http").createServer((_, answer) => answer.end("hello")).listen(process.env.PORT, () => console.log("\\u001b[32mup on\\u001b[0m " + process.env.PORT));`;

async function busyPort(t: TestContext): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function project(t: TestContext, configurations: unknown[]): Promise<{ root: string; servers: DevServers }> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "dev-servers-")));
  const servers = new DevServers(() => undefined);
  t.after(async () => {
    await servers.stopAll(root);
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, ".claude"));
  await writeFile(path.join(root, LAUNCH_CONFIG_FILE), JSON.stringify({ configurations }));
  return { root, servers };
}

const node = (name: string, code: string, port: number, more = {}) => ({ name, runtimeExecutable: process.execPath, runtimeArgs: ["-e", code], port, ...more });

test("a server starts once, serves its page, keeps its output and is gone when stopped", async (t) => {
  const port = await freePort();
  const { root, servers } = await project(t, [node("web", SERVE, port)]);
  const entry = await servers.find(root, "web");
  const [started, again] = await Promise.all([servers.start(root, entry), servers.start(root, entry)]);
  assert.equal(started.url, `http://localhost:${port}/`);
  assert.equal(again.url, started.url);
  assert.equal(await started.ready, true);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "hello");
  assert.equal(servers.readLogs(root, "web").trim(), `up on ${port}`, "once, and without the terminal's colours");
  assert.equal((await servers.list(root)).servers[0]?.status, "running");
  await servers.stop(root, "web");
  assert.equal((await servers.list(root)).servers[0]?.status, "stopped");
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
});

test("a busy port is said, or another is taken where the entry lets it", async (t) => {
  const port = await busyPort(t);
  const { root, servers } = await project(t, [node("fixed", SERVE, port), node("moves", SERVE, port, { autoPort: true })]);
  await assert.rejects(async () => servers.start(root, await servers.find(root, "fixed")), new RegExp(`Port ${port} is already in use`));
  const { url, ready } = await servers.start(root, await servers.find(root, "moves"));
  await ready;
  assert.notEqual(url, `http://localhost:${port}/`);
  assert.equal(await (await fetch(url)).text(), "hello");
});

test("a server that ends by itself says so, keeps its last words and can be started again", async (t) => {
  const { root, servers } = await project(t, [node("broken", `console.error("no config"); process.exit(3);`, await freePort())]);
  const { ready } = await servers.start(root, await servers.find(root, "broken"));
  assert.equal(await ready, false);
  assert.match(servers.failure(root, "broken") ?? "", /exit code 3/);
  assert.match(servers.readLogs(root, "broken"), /no config/);
  assert.equal(servers.isRunning(root, "broken"), false);
  await (await servers.start(root, await servers.find(root, "broken"))).ready;
  assert.match(servers.failure(root, "broken") ?? "", /exit code 3/);
});

test("a server started again while it stops is a new one; one stopped before it answered is not up", async (t) => {
  const { root, servers } = await project(t, [node("web", SERVE, await freePort()), node("mute", "setInterval(() => {}, 1000)", await freePort())]);
  const entry = await servers.find(root, "web");
  await (await servers.start(root, entry)).ready;
  const stopped = servers.stop(root, "web");
  assert.equal(servers.isRunning(root, "web"), false, "its command is approved again");
  const { url, ready } = await servers.start(root, entry);
  await stopped;
  assert.equal(await ready, true);
  assert.equal(await (await fetch(url)).text(), "hello");

  const mute = await servers.start(root, await servers.find(root, "mute"));
  await servers.stop(root, "mute");
  assert.equal(await mute.ready, false);
});

test("a project without the file gets one from its package.json, never over one that is there", async (t) => {
  const { root, servers } = await project(t, []);
  await writeFile(path.join(root, "package.json"), `{"scripts":{"dev":"vite"}}`);
  await assert.rejects(servers.createConfig(root), /EEXIST/);
  await rm(path.join(root, LAUNCH_CONFIG_FILE));
  assert.deepEqual(await servers.list(root), { servers: [] });
  await assert.rejects(servers.find(root, "dev"), /has no .*launch\.json/);
  await servers.createConfig(root);
  assert.match(await readFile(path.join(root, LAUNCH_CONFIG_FILE), "utf8"), /5173/);
  await servers.setAutoVerify(root, false);
  assert.equal((await servers.list(root)).servers[0]?.autoVerify, false);
});
