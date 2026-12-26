import assert from "node:assert/strict";
import test from "node:test";
import { requestId } from "../packages/channel-web/public/browser-id.js";
import { clubSubmission } from "../packages/channel-web/public/club-model.js";

test("browser request IDs prefer the native UUID generator", t => {
  const id = "dcfb1538-394f-4d29-a4bb-23673d97eb17";
  t.mock.getter(globalThis, "crypto", () => ({ randomUUID: () => id }));
  assert.equal(requestId(), id);
});

test("remote HTTP submissions get v4 IDs without randomUUID and retries reuse their ID", t => {
  let reads = 0;
  const browserCrypto = {
    getRandomValues(bytes) {
      assert.ok(bytes instanceof Uint8Array);
      assert.equal(bytes.length, 16);
      return bytes.fill(reads++ === 0 ? 0 : 255);
    },
  };
  t.mock.getter(globalThis, "crypto", () => browserCrypto);
  const first = clubSubmission("Review the draft");
  assert.equal(first.id, "00000000-0000-4000-8000-000000000000");
  assert.equal(clubSubmission(first.text, undefined, first), first);
  const second = clubSubmission("Review the plan", undefined, first);
  assert.equal(second.id, "ffffffff-ffff-4fff-bfff-ffffffffffff");
  assert.equal(reads, 2);
});
