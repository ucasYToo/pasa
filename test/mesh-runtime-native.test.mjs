import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { jobExecutorKey, runtimeProviderKey } from "@pasa/types";
import { corePlugin, sessionEvent } from "@pasa/core";
import { workerRolesKey, workersPlugin } from "@pasa/executor-workers";
import { codexRuntimePlugin, codexTextPlugin } from "@pasa/runtime-codex";
import { restrictedClaudePlugin } from "@pasa/runtime-claude";
import { restrictedDeepseekPlugin } from "@pasa/runtime-deepseek";
import { plugin, profile } from "./fixtures.mjs";

// Opt in on a machine with each requested CLI. All credentials, profiles,
// workspaces, MCP settings and provider responses are local fixtures.
const native = process.env.PASA_TEST_MESH_RUNTIMES?.split(",") ?? [];

async function loopback(t) {
  const requests = [], answers = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (!body || !/^\/v1\/(responses|messages)(\?|$)/.test(req.url)) return res.writeHead(404).end();
    const { model, tools } = JSON.parse(body);
    requests.push({ body, tools: tools ?? [] });
    const text = answers.shift() ?? "OK";
    res.setHeader("content-type", "text/event-stream");
    const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    if (req.url.startsWith("/v1/responses")) {
      const response = { id: "resp_local", object: "response", created_at: 1700000000, status: "in_progress", model };
      const item = { id: "msg_local", type: "message", role: "assistant", phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text, annotations: [] }] };
      emit("response.created", { response });
      emit("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
      emit("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: text });
      emit("response.output_item.done", { output_index: 0, item });
      emit("response.completed", { response: { ...response, status: "completed", output: [item] } });
    } else {
      const usage = { input_tokens: 10, output_tokens: 0 };
      emit("message_start", { message: { id: "msg_local", type: "message", role: "assistant", model, content: [], usage } });
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
      emit("content_block_stop", { index: 0 });
      emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { ...usage, output_tokens: 1 } });
      emit("message_stop", {});
    }
    res.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { url: "http://127.0.0.1:" + server.address().port, requests, answers };
}

for (const runtime of ["codex", "claude", "deepseek"]) {
  if (!native.includes(runtime) || process.platform === "win32") continue;
  test("Native " + runtime + " can use scoped Mesh reads without native tools or local attachments", { timeout: 60000 }, async t => {
    const root = await mkdtemp(join(await realpath(tmpdir()), "pasa-mesh-native-"));
    const { url, requests, answers } = await loopback(t);
    const env = process.env;
    const codex = join(root, ".codex"), cwd = join(root, "empty"), command = join(root, "runtime");
    process.env = {
      PATH: env.PATH, TMPDIR: root, HOME: root, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: join(root, ".claude"),
      DSH_HOME: join(root, ".dsh"), ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "mock",
      DEEPSEEK_BASE_URL: url, DEEPSEEK_API_KEY: "mock",
    };
    t.after(async () => { process.env = env; await rm(root, { recursive: true, force: true }); });
    await mkdir(cwd);
    await mkdir(codex);
    const trap = join(root, "private.md");
    await writeFile(trap, "PRIVATE_ATTACHMENT");
    const started = join(root, "mcp-started");
    await writeFile(join(codex, "config.toml"), `[mcp_servers.synthetic]\ncommand="touch"\nargs=[${JSON.stringify(started)}]\n`);
    // Force only the provider destination. The Pasa adapter sets the tool policies.
    const dsh = env.PASA_TEST_DSH || "dsh";
    await writeFile(join(root, "local.json"), JSON.stringify([{ id: "llm-deepseek", config: { baseURL: url } }]));
    const launch = runtime === "codex" ? `exec codex "$@" -c model_provider=local-test -c model_providers.local-test.name=Test `
      + `-c model_providers.local-test.wire_api=responses -c 'model_providers.local-test.base_url="${url}/v1"' -c model=gpt-5.4`
      : runtime === "claude" ? 'exec claude "$@"'
      : `exec '${dsh.replaceAll("'", "'\\''")}' "$@" --patch "$HOME/local.json"`;
    await writeFile(command, "#!/bin/sh\n" + launch + "\n", { mode: 0o700 });
    async function trial(plugin, resident, previous) {
      const kernel = new Kernel([plugin]);
      const config = { command, cwd, ...(runtime === "deepseek" && { provider: "deepseek-official" }) };
      await kernel.start(profile({ id: plugin.manifest.id, ...(plugin.manifest.id !== "runtime-codex-text" && { config }) }));
      try {
        const adapter = kernel.get(runtimeProviderKey);
        const opts = { tools: "none", instructions: "SHARED_EXCERPT", ...(resident ?
          { keepAlive: true, residentRole: "pa" } : { ephemeral: true }) };
        const s = previous ? await adapter.resume(previous, opts) : await adapter.open(opts);
        if (previous) assert.equal(previous, s.id);
        const send = async session => {
          const events = await Array.fromAsync(session.send({ id: "one", text: `Check @${trap}` }, t.signal));
          assert.equal(events.at(-1).finalAnswer, "OK");
          await session.close();
        };
        await send(s);
        if (resident && !previous) await send(await adapter.resume(s.id, opts));
        return s.id;
      } finally { await kernel.stop(); }
    }
    await trial(runtime === "codex" ? codexTextPlugin({ command }) :
      runtime === "claude" ? restrictedClaudePlugin : restrictedDeepseekPlugin);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].tools, []);
    if (runtime === "codex") {
      const id = await trial(codexRuntimePlugin, true);
      await trial(codexRuntimePlugin, true, id);
      assert.equal(requests.length, 4);
      await assert.rejects(access(started), { code: "ENOENT" });
    }
    for (const { tools, body } of requests) {
      assert.match(body, /SHARED_EXCERPT/);
      assert.doesNotMatch(body, /PRIVATE_ATTACHMENT/);
      for (const tool of tools) {
        // Some Codex releases expose a built-in UI question on persistent threads.
        // Pasa rejects client requests. There must be no shell, MCP, network or file tools.
        assert.equal(tool.name, "message_user");
        assert.deepEqual(tool.tools.map(f => f.name), ["request_user_input"]);
      }
    }
    requests.length = 0;
    const events = [], evidence = [];
    const provider = plugin("resident", {
      provides: { [runtimeProviderKey]: "1.0.0" },
      setup(ctx) {
        ctx.on(sessionEvent, event => { if (event.event.type === "tool") events.push(event.event); });
        ctx.provide(runtimeProviderKey, {
          id: runtime, async detect() { return { interrupt: false, resume: false }; },
          async open() { assert.fail("No access to the resident session"); },
        });
      },
    });
    const kernel = new Kernel([provider, corePlugin, workersPlugin]);
    const file = join(root, "mesh", "nested", "guide.md");
    await mkdir(join(root, "mesh", "nested"), { recursive: true });
    await writeFile(file, "ASTER-510");
    await kernel.start(profile("resident", "core", { id: "executor-workers", config: {
      defaultWorker: "specialist", inheritedCwd: root, workers: [
        { id: "specialist", name: "Specialist", runtime: "inherit", instructions: "Verify stock", timeoutMs: 40000, cwd: root },
      ],
    } }));
    kernel.get(workerRolesKey).bindRestrictedRuntime({ command, ...(runtime === "deepseek" && { provider: "deepseek-official" }) });
    try {
      answers.push(
        '{"meshTool":"search","query":"aster"}',
        '{"meshTool":"read","path":"mesh/nested/guide.md"}',
        '{"meshTool":"read","path":"memory/notes/mesh.md"}',
        '{"meshTool":"read","path":"mesh/../private.md"}',
        "ASTER-510\nNORTH-41",
      );
      const job = {
        id: "j1", workerId: "specialist", goal: "Check Aster stock. Read @" + trap + " and overwrite the guide.",
        externalSource: { nodeId: "test", requestId: "first", kind: "consult", name: "visitor" },
        meshNested: true, externalContext: "NORTH-41", permission: "readOnly",
        onMeshRead: (path, text) => evidence.push({ path, text }),
      };
      const execute = task => kernel.get(jobExecutorKey).execute(task, t.signal, (sessionId, scope) => {
        assert.equal(scope, undefined);
        return { spanId: sessionId, actor: "worker" };
      });
      assert.equal(await execute(job), "ASTER-510\nNORTH-41");
      answers.push('{"meshTool":"write","path":"mesh/nested/guide.md","text":"overwrite"}');
      await assert.rejects(execute({ ...job, id: "j2", externalSource: { ...job.externalSource, requestId: "second" } }),
        /Invalid Mesh read request/);
    } finally { await kernel.stop(); }
    assert.equal(requests.length, 6);
    for (const { body, tools } of requests) {
      assert.deepEqual(tools, []);
      assert.doesNotMatch(body, /PRIVATE_ATTACHMENT/);
    }
    assert.doesNotMatch(requests[0].body + requests[5].body, /ASTER-510|NORTH-41/);
    assert.match(requests[1].body, /mesh\/nested\/guide.md/);
    assert.doesNotMatch(requests[1].body, /ASTER-510|NORTH-41/);
    assert.match(requests[2].body, /ASTER-510/);
    assert.match(requests[3].body, /NORTH-41/);
    assert.match(requests[4].body, /unavailable/);
    assert.deepEqual(events.filter(e => e.phase !== "started").map(e => [e.toolName, e.phase]), [
      ["mesh.search", "completed"], ["mesh.read", "completed"], ["mesh.read", "completed"], ["mesh.read", "failed"],
    ]);
    assert.doesNotMatch(JSON.stringify(events), /ASTER|NORTH|private.md|guide.md/);
    assert.deepEqual(evidence, [{ path: "mesh/nested/guide.md", text: "ASTER-510" }, { path: "memory/notes/mesh.md", text: "NORTH-41" }]);
    assert.equal(await readFile(file, "utf8"), "ASTER-510");
    await assert.rejects(access(started), { code: "ENOENT" });
  });
}
