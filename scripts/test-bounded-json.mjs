#!/usr/bin/env node

import assert from "node:assert/strict";
import {
  BoundedResourceError,
  readBoundedJsonResponse,
  readBoundedResponseBytes
} from "./bounded-json.mjs";

const valid = await readBoundedJsonResponse(
  new Response('{"safe":true}', { headers: { "content-length": "13" } }),
  32,
  "fixture"
);
assert.deepEqual(valid, { safe: true });

await assert.rejects(
  readBoundedJsonResponse(
    new Response("{}", { headers: { "content-length": "1000" } }),
    32,
    "declared fixture"
  ),
  BoundedResourceError
);

await assert.rejects(
  readBoundedResponseBytes(new Response("x".repeat(33)), 32, "streamed fixture"),
  /exceeded 32 bytes/
);

await assert.rejects(
  readBoundedJsonResponse(new Response(new Uint8Array([0xff])), 32, "UTF-8 fixture"),
  /valid UTF-8 JSON/
);

await assert.rejects(
  readBoundedJsonResponse(new Response("not JSON"), 32, "JSON fixture"),
  /valid UTF-8 JSON/
);

await assert.rejects(
  readBoundedResponseBytes(
    new Response("ok", { headers: { "content-length": "-1" } }),
    32,
    "negative length fixture"
  ),
  /invalid content length/
);

await assert.rejects(
  readBoundedResponseBytes(
    new Response("ok", { headers: { "content-length": "not-a-number" } }),
    32,
    "non-numeric length fixture"
  ),
  /invalid content length/
);

await assert.rejects(
  readBoundedResponseBytes(
    { headers: new Headers(), body: null },
    32,
    "null body fixture"
  ),
  /readable response body/
);

const exactLimit = await readBoundedResponseBytes(new Response("x".repeat(32)), 32, "exact fixture");
assert.equal(exactLimit.byteLength, 32);

const multiChunkStream = new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode('{"part":'));
    controller.enqueue(new TextEncoder().encode('"ok"}'));
    controller.close();
  }
});
assert.deepEqual(
  await readBoundedJsonResponse(new Response(multiChunkStream), 32, "streamed JSON fixture"),
  { part: "ok" }
);

console.log("Bounded browser resource reader passed 10 checks.");
