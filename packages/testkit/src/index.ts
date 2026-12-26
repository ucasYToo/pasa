import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { RuntimeEvent, RuntimeProvider } from "@pasa/types";

const turn = { id: "contract-turn", text: "Pasa contract test" };

async function collect(stream: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

export function testRuntimeProvider(
  name: string,
  start: (test: TestContext) => Promise<RuntimeProvider>,
): void {
  test(`${name}: detects capabilities and produces a normalized, completed turn`, async (t) => {
    const runtime = await start(t);
    const capabilities = await runtime.detect();
    assert.ok(capabilities, "Configured runtime is available");
    assert.equal(typeof capabilities.interrupt, "boolean");
    assert.equal(typeof capabilities.resume, "boolean");

    const session = await runtime.open();
    t.after(() => session.close());
    assert.ok(session.id.length);
    assert.equal(typeof session.interrupt === "function", capabilities.interrupt);
    assert.equal(typeof runtime.resume === "function", capabilities.resume);

    const events = await collect(session.send(turn));
    assert.equal(events.pop()?.type, "completed");
    assert.ok(events.length);
    for (const event of events) {
      assert.equal(event.type, "text");
      assert.equal(typeof event.text, "string");
    }

    await session.close();
    await assert.rejects(collect(session.send(turn)));
  });

  test(`${name}: cancelling one session leaves another session usable`, async (t) => {
    const runtime = await start(t);
    const first = await runtime.open();
    t.after(() => first.close());
    const second = await runtime.open();
    t.after(() => second.close());
    assert.notEqual(first.id, second.id);

    const controller = new AbortController();
    const iterator = first.send(turn, controller.signal)[Symbol.asyncIterator]();
    t.after(async () => { await iterator.return?.(); });
    assert.equal((await iterator.next()).value?.type, "text");
    controller.abort();
    assert.deepEqual(await iterator.next(), { value: { type: "interrupted" }, done: false });
    assert.equal((await iterator.next()).done, true);
    assert.equal((await collect(second.send(turn))).at(-1)?.type, "completed");
  });

  test(`${name}: implements interruption and resume when advertised`, async (t) => {
    const runtime = await start(t);
    const capabilities = await runtime.detect();
    assert.ok(capabilities);
    const session = await runtime.open();
    t.after(() => session.close());

    if (capabilities.interrupt) {
      assert.ok(session.interrupt);
      const iterator = session.send(turn)[Symbol.asyncIterator]();
      t.after(async () => { await iterator.return?.(); });
      assert.equal((await iterator.next()).value?.type, "text");
      await session.interrupt();
      assert.deepEqual(await iterator.next(), { value: { type: "interrupted" }, done: false });
      assert.equal((await iterator.next()).done, true);
    } else {
      assert.equal(session.interrupt, undefined);
    }

    await session.close();
    if (capabilities.resume) {
      assert.ok(runtime.resume);
      const resumed = await runtime.resume(session.id);
      t.after(() => resumed.close());
      assert.equal(resumed.id, session.id);
      assert.equal((await collect(resumed.send(turn))).at(-1)?.type, "completed");
    } else {
      assert.equal(runtime.resume, undefined);
    }
  });
}
