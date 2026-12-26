import { activityViewKey, createServiceKey, defineEvent, definePlugin, traceEvent } from "@pasa/types";

const service = createServiceKey<{ read(): number }>("test.counter");
const event = defineEvent<{ count: number }>("test.counted", 1);

definePlugin({
  manifest: { id: "type-test", version: "1.0.0", apiVersion: "^1.0.0" },
  schema: {
    parse(input) {
      if (typeof input !== "number") throw new TypeError("Expected a number");
      return { count: input };
    },
  },
  async setup(context, { count }) {
    context.provide(service, { read: () => count });
    const value: number = context.get(service).read();
    context.on(event, (payload) => { payload.count.toFixed(); });
    await context.emit(event, { count: value });

    // @ts-expect-error The service key fixes the return type of read.
    context.provide(service, { read: () => "wrong" });
    // @ts-expect-error The event key fixes the payload of emit.
    await context.emit(event, { count: "wrong" });
    // @ts-expect-error A listener must accept the event key's payload.
    context.on(event, (payload: { count: string }) => { payload.count.trim(); });

    context.on(traceEvent, (record) => {
      // @ts-expect-error The default trace omits request contents.
      record.prompt;
    });
    for (const item of context.get(activityViewKey).list()) {
      if (item.origin === "external") {
        // @ts-expect-error Observed sessions are not job handles.
        item.jobId;
      }
    }
  },
});
