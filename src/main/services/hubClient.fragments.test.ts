import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { BLOB_FRAGMENT_MAX_BYTES } from "../../shared/deviceEventBlobs";
import { createDeviceIdentity } from "./deviceIdentity";
import { blobReferenceOf, HubClient, HubHttpError } from "./hubClient";

/** A server a round trip away: each fragment answers after a pause, and the
 *  most requests it had at once is kept. */
function farServer(bytes: Buffer, refuse?: number) {
  const seen = { atOnce: 0, most: 0, gets: [] as number[], puts: new Map<number, Buffer>() };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const index = Number(url.searchParams.get("index"));
    seen.atOnce += 1;
    seen.most = Math.max(seen.most, seen.atOnce);
    await new Promise((resolve) => setTimeout(resolve, 20));
    seen.atOnce -= 1;
    if (init?.method === "PUT") {
      seen.puts.set(index, Buffer.from(init.body as Uint8Array));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    seen.gets.push(index);
    if (index === refuse) return new Response(JSON.stringify({ ok: false }), { status: 404 });
    return new Response(bytes.subarray(index * BLOB_FRAGMENT_MAX_BYTES, (index + 1) * BLOB_FRAGMENT_MAX_BYTES), { status: 200 });
  }) as typeof fetch;
  return { seen, fetchImpl };
}

const identity = createDeviceIdentity(new Date().toISOString());

test("a body's fragments come down several at a time and are put together in order", async () => {
  const bytes = randomBytes(BLOB_FRAGMENT_MAX_BYTES * 9 + 1234);
  const reference = blobReferenceOf(bytes);
  const { seen, fetchImpl } = farServer(bytes);
  const client = new HubClient({ url: "http://hub.test", identity: async () => identity, fetchImpl });
  assert.ok((await client.downloadBytes(reference)).equals(bytes));
  assert.ok(seen.most > 1 && seen.most <= 6, `at most six at once, more than one: ${seen.most}`);
});

test("a fragment the server lacks fails the body, and no further fragment is asked for", async () => {
  const bytes = randomBytes(BLOB_FRAGMENT_MAX_BYTES * 20);
  const { seen, fetchImpl } = farServer(bytes, 2);
  const client = new HubClient({ url: "http://hub.test", identity: async () => identity, fetchImpl });
  await assert.rejects(client.downloadBytes(blobReferenceOf(bytes)), (error: unknown) => error instanceof HubHttpError && error.status === 404);
  assert.ok(seen.gets.length < 20, `stopped asking after the refusal: ${seen.gets.length}`);
});

test("a body's fragments go up several at a time, each once", async () => {
  const bytes = randomBytes(BLOB_FRAGMENT_MAX_BYTES * 7 + 5);
  const { seen, fetchImpl } = farServer(bytes);
  const client = new HubClient({ url: "http://hub.test", identity: async () => identity, fetchImpl });
  const reference = await client.uploadBytes(bytes);
  assert.equal(seen.puts.size, reference.fragments);
  assert.ok(Buffer.concat([...seen.puts.keys()].sort((a, b) => a - b).map((index) => seen.puts.get(index)!)).equals(bytes));
  assert.ok(seen.most > 1 && seen.most <= 6, `at most six at once, more than one: ${seen.most}`);
});
