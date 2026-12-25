// Only fixture-owned, isolated hooks; never use the real Codex profile.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { mkdir, mkdtemp, realpath, writeFile, readFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../plugins/hooks/profiles.mjs";
import { run } from "../plugins/hooks/bridge.mjs";

async function list({ cwd, env }) {
  const child = spawn("codex", ["app-server"], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 12000,
  });
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  send({
    id: 1,
    method: "initialize",
    params: {
      clientInfo: { name: "fixture", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    },
  });
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const m = JSON.parse(line);
      if (m.error) throw new Error(m.error.message);
      if (m.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
      }
      if (m.id === 2) return m.result;
    }
    throw new Error("No hooks/list response");
  } finally {
    child.stdin.end();
  }
}

async function capture(t, mode) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "cd-codex-")));
  const cwd = join(base, "repo"),
    dir = join(base, "codex");
  await mkdir(cwd);
  await mkdir(dir);
  const exec = promisify(execFile);
  await exec("git", ["init", "-q"], { cwd });
  const paseo = mode === "paseo";
  const env = {
    PATH: process.env.PATH,
    CODEX_HOME: dir,
    DIFFREPLAY_HOME: join(base, "vault"),
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    ...(mode === "manual" || paseo
      ? { DIFFREPLAY_PLATFORM: "paseo", DIFFREPLAY_AGENT: "fixture" }
      : {}),
  };
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME;
  const plugin = mode !== "manual";
  const hookPath = join(dir, "hooks.json");
  let managedHooks;
  if (paseo) {
    const bridge = new URL("../plugins/paseo/server/bridge.mjs", import.meta.url);
    const { stdout } = await exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { setup } from ${JSON.stringify(bridge.href)};
         console.log(JSON.stringify(await setup("codex", "enable", "en")));`,
      ],
      { cwd, env, timeout: 20000 },
    );
    assert.equal(JSON.parse(stdout).active, true);
    managedHooks = await readFile(hookPath);
  }
  const cli = async (action) =>
    JSON.parse(
      (
        await exec(
          process.execPath,
          [fileURLToPath(new URL("../cli/index.mjs", import.meta.url)), action, "codex", "--json"],
          { cwd, env, timeout: 20000 },
        )
      ).stdout,
    );
  if (plugin) {
    const root = fileURLToPath(new URL("../", import.meta.url));
    const install = async (...args) =>
      JSON.parse(
        (await exec("codex", ["plugin", ...args, "--json"], { cwd, env, timeout: 12000 })).stdout,
      );
    if (mode === "native" || paseo) {
      const state = await cli("install");
      assert.equal(state.native, true);
      assert.equal(state.nativeEnabled, true);
      assert.equal(state.trusted, false);
      assert.equal(state.canUninstall, true);
      assert.match(state.message, /\/hooks/);
      if (paseo) {
        assert.equal(state.shared, true);
        assert.equal(state.hookActive, false);
        assert.deepEqual(await readFile(hookPath), managedHooks);
      }
    } else {
      assert.equal((await install("marketplace", "add", root)).marketplaceName, "cozooo");
      assert.equal((await install("add", "diffreplay@cozooo")).pluginId, "diffreplay@cozooo");
      const existing = await cli("install");
      assert.equal(existing.native, true);
      assert.equal(existing.canUninstall, false);
    }
    assert.equal((await install("list")).installed.length, 1);
  }
  const hooks = paseo ? JSON.parse(managedHooks.toString()) : config("codex");
  if (!paseo && mode !== "native") await writeFile(hookPath, JSON.stringify(hooks));
  const listing = await list({ cwd, env });
  const expected = new Set(Object.values(hooks.hooks).map((group) => group[0].hooks[0].command));
  const records = listing.data[0].hooks;
  const native = records.filter((h) => h.pluginId === "diffreplay@cozooo");
  assert.equal(native.length, plugin ? expected.size : 0);
  for (const h of native) {
    assert.equal(h.source, "plugin");
    assert.equal(h.trustStatus, "untrusted");
    assert.match(h.command, /\/scripts\/hook\.mjs" codex \w+ --native$/);
  }
  assert.deepEqual(
    new Set(records.filter((h) => !h.pluginId).map((h) => h.command)),
    mode === "native" ? new Set() : expected,
  );
  assert.equal(records.length, expected.size * (mode === "both" || paseo ? 2 : 1));
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith("/responses")) return res.writeHead(404).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    if (process.env.DIFFREPLAY_TRACE)
      console.log(
        request.tools?.map((t) => [t.type, t.name]),
        request.input.filter((i) => i.call_id).slice(-2),
      );
    const tool = !request.input.some((i) => i.call_id === "call_patch");
    const item = tool
      ? {
          type: "function_call",
          id: "fc_patch",
          name: "exec_command",
          call_id: "call_patch",
          arguments: JSON.stringify({
            cmd: "echo 'from Codex' > result.txt",
            login: false,
          }),
        }
      : {
          type: "message",
          id: "msg_done",
          role: "assistant",
          content: [{ type: "output_text", text: "Done" }],
        };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type, fields) =>
      res.write("data: " + JSON.stringify({ type, ...fields }) + "\n\n");
    const response = {
      id: tool ? "resp_1" : "resp_2",
      object: "response",
      model: request.model,
    };
    emit("response.created", { response });
    emit("response.output_item.added", { item, output_index: 0 });
    emit("response.output_item.done", { item, output_index: 0 });
    emit("response.completed", {
      response: { ...response, status: "completed", output: [item] },
    });
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const settings = [
    'model_provider = "fixture"',
    'model = "gpt-5.4"',
    "[model_providers.fixture]",
    'name = "Fixture"',
    'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
    'wire_api = "responses"',
    "request_max_retries = 0",
    "stream_max_retries = 0",
    ...(plugin ? [await readFile(join(dir, "config.toml"), "utf8")] : []),
    // A plugin has both declaration and content hashes. For these fresh
    // fixture-only profiles, model the user's /hooks review of both pieces.
    ...records.flatMap((h) => {
      const [declaration, content] = h.currentHash.split("/");
      return [
        "[hooks.state." + JSON.stringify(h.key) + "]",
        "trusted_hash = " + JSON.stringify(declaration),
        ...(content ? ["trusted_content_hash = " + JSON.stringify(content)] : []),
      ];
    }),
  ];
  await writeFile(join(dir, "config.toml"), settings.join("\n"));
  const verified = (await list({ cwd, env })).data[0].hooks;
  assert.equal(verified.length, records.length);
  assert.ok(verified.every((h) => h.trustStatus === "trusted"));
  if (plugin) assert.equal((await cli("status")).trusted, true);
  const task = exec(
    "codex",
    ["exec", "--ephemeral", "--json", "--sandbox", "workspace-write", "fixture"],
    { cwd, env, timeout: 20000 },
  );
  task.child.stdin.end();
  const { stderr, stdout } = await task;
  if (process.env.DIFFREPLAY_TRACE) console.log(stdout.slice(-1450));
  const { turns } = await run(cwd, { op: "history" });
  assert.equal(turns.length, 1, base + " " + stderr.slice(-500));
  assert.equal(turns[0].status, "completed");
  if (paseo) {
    assert.equal(turns[0].platform, "paseo");
    assert.equal(turns[0].agent, "fixture");
  }
  assert.equal(await readFile(join(cwd, "result.txt"), "utf8"), "from Codex\n");
  const { steps } = await run(cwd, { op: "steps", turnId: turns[0].id });
  const calls = steps.filter((s) => s.kind === "tool");
  assert.equal(calls.length, 1);
  assert.equal(steps.filter((s) => s.kind === "user").length, 1);
  assert.equal(steps.filter((s) => s.kind === "assistant").length, 1);
  const call = await run(cwd, { op: "step", id: calls[0].id });
  assert.match(call.command, /from Codex/);
  assert.equal(call.args.command, call.command);
  assert.notEqual(call.result, null);
  assert.equal(call.count, 1);
  assert.equal(call.status, "completed");
  assert.ok(call.before && call.after && call.ended >= call.started);
  const diff = await run(cwd, { op: "diff", target: { turnId: turns[0].id } });
  assert.equal(
    diff.files.find((f) => f.path === "result.txt")?.source,
    "unknown",
    JSON.stringify({ base, turns, diff }),
  );
  if (paseo) {
    const removed = await cli("uninstall");
    assert.equal(removed.native, false);
    assert.equal(removed.shared, true);
    assert.deepEqual(await readFile(hookPath), managedHooks);
    const remaining = (await list({ cwd, env })).data[0].hooks;
    assert.deepEqual(new Set(remaining.map((h) => h.command)), expected);
  }
}

for (const mode of ["manual", "native", "both", "paseo"]) {
  test("Codex " + mode + " hooks and local Responses API", { timeout: 60000 }, (t) =>
    capture(t, mode),
  );
}
