import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "../main/services/storage";
import { AlertSettings } from "./hubAlerts/alertSettings";
import { addressAllowed, readAllowedAddresses } from "./hubServer/allowedAddresses";
import { composeHub } from "./main";

function vapid() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: point.toString("base64url"), privateJwk: privateKey.export({ format: "jwk" }) };
}

/** A hub on this computer answering only `allowed`, on plain HTTP as port 80
 *  runs in production and on HTTPS. */
async function hubAllowing(t: test.TestContext, allowed: string[]) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-allowed-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const acme = path.join(dir, "acme");
  await mkdir(path.join(acme, ".well-known", "acme-challenge"), { recursive: true });
  await writeFile(path.join(acme, ".well-known", "acme-challenge", "token-12345"), "token-12345.thumbprint");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=127.0.0.1", "-days", "1",
    "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")], { stdio: "ignore" });
  const composed = composeHub({ storage, hubId: "hub-allowed-test", version: "test", keys: vapid(), log: () => undefined, acmeWebroot: acme, allowedAddresses: allowed });
  const http = await composed.server.listenHttp(0, "127.0.0.1", { openOnly: true });
  const https = await composed.server.listenHttps(0, { cert: path.join(dir, "cert.pem"), key: path.join(dir, "key.pem") }, "127.0.0.1");
  t.after(async () => {
    await composed.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    http: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    httpsPort: (https.address() as AddressInfo).port
  };
}

/** The status, or the error that ended the connection without one. */
async function httpStatus(url: string): Promise<number | string> {
  try {
    return (await fetch(url)).status;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ?? "failed";
  }
}

/** A path sent as written (fetch would resolve its dot segments first). */
function rawStatus(base: string, pathText: string): Promise<number | string> {
  const url = new URL(base);
  return new Promise((resolve) => {
    const call = httpRequest({ host: url.hostname, port: url.port, path: pathText }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    call.on("error", () => resolve("closed"));
    call.end();
  });
}

function httpsStatus(port: number): Promise<number | string> {
  return new Promise((resolve) => {
    const call = httpsRequest({ host: "127.0.0.1", port, path: "/v1/health", rejectUnauthorized: false }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    call.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "failed"));
    call.end();
  });
}

test("an address not on the list gets nothing but the certificate check, on either port", async (t) => {
  const hub = await hubAllowing(t, ["10.9.8.7/32"]);
  assert.equal(await httpStatus(`${hub.http}/v1/health`), "UND_ERR_SOCKET", "the connection ends without an answer");
  assert.equal(await httpStatus(`${hub.http}/v1/push/vapid`), "UND_ERR_SOCKET");
  for (const sneaky of ["/.well-known/acme-challenge/../../v1/health", "/.well-known/acme-challenge/%2e%2e/%2e%2e/v1/push/vapid", "/.well-known/acme-challenge/token-12345?x=/v1/health"]) {
    assert.equal(await rawStatus(hub.http, sneaky), "closed", `${sneaky} reaches nothing`);
  }
  const check = await fetch(`${hub.http}/.well-known/acme-challenge/token-12345`);
  assert.equal(await check.text(), "token-12345.thumbprint", "Let's Encrypt still reads its check");
  assert.equal(await httpsStatus(hub.httpsPort), "ECONNRESET", "ended before TLS");
});

test("an address on the list is answered as before", async (t) => {
  const hub = await hubAllowing(t, ["127.0.0.0/8"]);
  assert.equal(await httpStatus(`${hub.http}/v1/health`), 200);
  assert.equal(await httpsStatus(hub.httpsPort), 200);
});

test("addresses match by range, an IPv4 address written the IPv6 way included", () => {
  const list = ["203.0.113.7/32", "198.51.100.0/24"];
  assert.ok(addressAllowed(list, "203.0.113.7"));
  assert.ok(addressAllowed(list, "::ffff:198.51.100.200"));
  assert.ok(!addressAllowed(list, "203.0.113.8"));
  assert.ok(!addressAllowed(list, "198.51.101.1"));
  assert.ok(!addressAllowed(list, "2001:db8::1"), "IPv6 is never on an IPv4 list");
  assert.ok(!addressAllowed(list, undefined));
  assert.ok(addressAllowed(["0.0.0.0/0"], "8.8.8.8"));
});

test("no file lets any address in; a damaged one lets none in", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-allowed-file-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "allowed-addresses.json");
  const logged: string[] = [];
  const log = (event: string) => { logged.push(event); };
  assert.equal(readAllowedAddresses(file, log), undefined);
  await writeFile(file, JSON.stringify({ addresses: ["203.0.113.7/32"] }));
  assert.deepEqual(readAllowedAddresses(file, log), ["203.0.113.7/32"]);
  await writeFile(file, "{\"addresses\": [\"203.0.113.7/32; reboot\"]}");
  assert.deepEqual(readAllowedAddresses(file, log), []);
  assert.deepEqual(logged, ["hub.allowed-addresses.unreadable"]);
});

test("with a list, a call is confirmed by answering it: Twilio's key press comes from elsewhere", () => {
  const settings = { version: 1, waitMinutes: 5 } as Parameters<AlertSettings["callMode"]>[0];
  const mode = (addressesLimited: boolean) => new AlertSettings({} as never, { options: { publicUrlOverride: "https://203.0.113.9", addressesLimited } } as never).callMode(settings);
  assert.equal(mode(false), "keypad");
  assert.equal(mode(true), "answer");
});
