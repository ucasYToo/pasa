import { definePlugin, runtimeProviderKey } from "@pasa/types";

export function plugin(id, { setup = () => {}, schema, ...manifest } = {}) {
  return definePlugin({ manifest: { id, version: "1.0.0", apiVersion: "^1.0.0", ...manifest }, schema, setup });
}

export function profile(...entries) {
  return {
    schemaVersion: 1,
    plugins: entries.map((entry) => typeof entry === "string" ? { id: entry } : entry),
  };
}

export function userMessage(text, fallback = text) {
  const match = /^<system-reminder>\n[^<>]*\n<\/system-reminder>\n<user-message>([^<>]*)<\/user-message>$/.exec(text);
  return match ? match[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") : fallback;
}

export function paJobs(jobs, version = 2) {
  return { type: "completed", structuredReply: { version, text: "我来安排。", jobs } };
}

// Keep the fake runtime's real turn, cancellation and teardown. Script only its PA final.
export function scriptedPA(base, decide) {
  function wrap(session) {
    return {
      id: session.id, close: () => session.close(), interrupt: session.interrupt?.bind(session),
      async *send(turn, signal) {
        for await (const event of session.send(turn, signal)) {
          if (event.type === "completed" && turn.trace?.actor === "pa") {
            yield decide(userMessage(turn.text)) ?? event;
          } else yield event;
        }
      },
    };
  }
  return {
    manifest: base.manifest,
    prepare(config) {
      const setup = base.prepare(config);
      return ctx => setup({
        ...ctx,
        provide(key, provider) {
          if (key !== runtimeProviderKey) return ctx.provide(key, provider);
          ctx.provide(key, {
            ...provider, open: async (...args) => wrap(await provider.open(...args)),
            ...(provider.resume && { resume: async (...args) => wrap(await provider.resume(...args)) }),
          });
        },
      });
    },
  };
}
