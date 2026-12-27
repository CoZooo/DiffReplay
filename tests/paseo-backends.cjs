// Offline SDK contract replay. Only the daemon event source and timeline are simulated.
// Exercise real TypeScript hooks, the bundled Python bridge, snapshots, and SQLite.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, writeFileSync, renameSync, symlinkSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, dirname, resolve } = require("node:path");
const { createRequire } = require("node:module");
const directory = resolve(__dirname, "../plugins/paseo");
const fromPlugin = createRequire(join(directory, "package.json"));
const catalog = fromPlugin("./providers.json");
const ts = fromPlugin("typescript");
const root = mkdtempSync(join(tmpdir(), "diffreplay-paseo-"));
process.env.DIFFREPLAY_HOME = join(root, "store");
const { run } = fromPlugin("./server/bridge.mjs");
process.env.DIFFREPLAY_BACKENDS = "";
process.env.DIFFREPLAY_OPENCODE = "0";
process.env.DIFFREPLAY_SAMPLE_MS = "0";

function load(path, intercept) {
  const source = readFileSync(path + ".ts", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  const exports = {};
  new Function("exports", "require", code)(exports, (name) => {
    if (!name.startsWith(".")) return fromPlugin(name);
    if (name.endsWith(".mjs")) {
      const module = require(resolve(dirname(path), name));
      return intercept && name.endsWith("bridge.mjs") ? { ...module, run: intercept } : module;
    }
    return load(resolve(dirname(path), name), intercept);
  });
  return exports;
}
const { registerHooks } = load(join(directory, "server/tracking"));
const { mutation } = load(join(directory, "server/evidence"));

test("Paseo Antigravity automatically gates only agy acp, both launch orders, and preserves native ownership after reload", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  f.agent.provider = "antigravity";
  const launch = await f.open({ reason: "create" });
  assert.equal(launch.env.DIFFREPLAY_HOST_CAPTURE, "1");
  assert.ok(launch.wrap, "expected an automatic ACP wrapper");
  assert.ok(launch.wrap.some((v) => v.startsWith(join(root, "store", "companions"))));
  const [exe, ...args] = launch.wrap;
  const original = ["a; b", "data with $HOME", "x' y"];
  const pass = execFileSync(
    exe,
    [...args, process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", ...original],
    { encoding: "utf8" },
  );
  assert.deepEqual(JSON.parse(pass), original);
  const script =
    "#!" +
    process.execPath +
    "\n" +
    [
      "const fs=require('node:fs');",
      "if(process.argv[2]!=='acp')process.exit(4);",
      "const line=JSON.parse(fs.readFileSync(0,'utf8'));",
      "fs.writeFileSync('result',String(line.id));",
      "console.log(JSON.stringify({jsonrpc:'2.0',id:line.id,result:{stopReason:'end_turn'}}));",
    ].join("\n");
  function invoke(name, id) {
    const file = join(root, name);
    writeFileSync(file, script, { mode: 0o700 });
    const raw = execFileSync(exe, [...args, file, "acp"], {
      cwd: f.agent.cwd,
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, ...launch.env },
      input:
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/prompt",
          id,
          params: { sessionId: "shared-session", prompt: [] },
        }) + "\r\n",
    });
    assert.equal(JSON.parse(raw).id, id);
  }
  f.write("result", "baseline");
  invoke("agy", 1);
  await f.begin("native1");
  await f.end("native1");
  await f.restart();
  assert.deepEqual((await f.open({ reason: "refresh" })).wrap, launch.wrap);
  f.write("result", "manual edit");
  await f.begin("native2");
  invoke("antigravity", 2);
  await f.end("native2");
  const records = await f.run({ op: "history" });
  assert.equal(records.turns.length, 2);
  assert.equal(
    records.checkpoints.some((cp) => cp.kind === "dispatch"),
    false,
  );
  assert.deepEqual(
    f.cards.map((card) => card.data.turnId),
    records.turns.map((t) => t.id).reverse(),
  );
  for (const [index, turn] of records.turns.entries()) {
    const [file] = (await f.run({ op: "diff", target: { turnId: turn.id }, detail: true })).files;
    assert.equal(file.before, index ? "baseline" : "manual edit");
    assert.equal(file.after, index ? "1" : "2");
  }
  assert.equal(await f.open({ purpose: "history" }), undefined);
  const other = ["/bin/echo", "existing"];
  assert.deepEqual((await f.open({ wrap: other })).wrap, other);
  f.provider.launchWrap = false;
  assert.equal((await f.open()).wrap, undefined);
  f.provider.launchWrap = true;
  f.prefs.antigravity = false;
  assert.equal((await f.open()).wrap, undefined);
  f.prefs.backends = "antigravity";
  const managed = await f.open();
  assert.equal(managed.wrap, undefined);
  assert.equal(managed.env.DIFFREPLAY_PLATFORM, "paseo");
  assert.equal(managed.env.DIFFREPLAY_HOST_CAPTURE, undefined);
});

function fixture(intercept, codexRoute = async () => false) {
  const cwd = mkdtempSync(join(root, "repo-"));
  execFileSync("git", ["-C", cwd, "init", "-q"]);
  const cards = [],
    listeners = new Map(),
    entries = [];
  const hooks = new Map();
  let mode;
  let calls = 0;
  const prefs = { antigravity: true, backends: "", mcp: true, mcpWrite: false };
  const provider = { provider: "antigravity", launchWrap: true };
  const server = {
    handle(contract, fn) {
      if (contract.name === "capture.mode") mode = (input) => fn(contract.input.parse(input));
    },
    registerSettings: () => ({ read: async () => ({ status: "ready", values: prefs }) }),
    addHook(name, fn) {
      hooks.set(name, fn);
      return () => hooks.delete(name);
    },
  };
  const agent = { id: "agent", workspaceId: "workspace", provider: "codex", cwd, parentAgentId: "parent" };
  const ref = {
    async refresh() {
      return { agent: { persistence: { provider: agent.provider, sessionId: "shared-session" } } };
    },
    timeline: {
      subscribe(fn) {
        const id = agent.id;
        listeners.set(id, fn);
        return Object.assign(() => listeners.delete(id), { ready: Promise.resolve() });
      },
      async append(row) {
        cards.push(row);
      },
      async refetch() {
        return { entries };
      },
    },
  };
  const register = intercept ? load(join(directory, "server/tracking"), intercept).registerHooks : registerHooks;
  let cleanup = register(server, codexRoute);
  const invoke = (name, payload) =>
    hooks.get(name)(payload, {
      paseo: {
        agents: { ref: () => ref },
        providers: { snapshot: async () => ({ entries: [provider] }) },
      },
    });
  return {
    provider,
    prefs,
    agent,
    cards,
    ref,
    entries,
    listeners,
    recording: (turnOnly) => mode({ turnOnly, lang: "en" }),
    stream(turnId, item, timestamp, seq) {
      listeners.get(agent.id)({
        agentId: agent.id,
        timestamp,
        seq,
        event: { type: "timeline", provider: agent.provider, turnId, item },
      });
    },
    run: (q) => run(cwd, q),
    create: (request) => invoke("agent.create.before", { request }),
    write: (file, text) => writeFileSync(join(cwd, file), text),
    open: (extra = {}) =>
      invoke("agent.open.before", {
        request: {
          agentId: agent.id,
          provider: agent.provider,
          cwd: agent.cwd,
          purpose: "interactive",
          reason: "resume",
          env: { EXISTING: "ok" },
          ...extra,
        },
      }),
    begin: (turnId) => invoke("agent.turn.before", { agent, turnId }),
    end: (turnId, kind = "completed", reason) =>
      invoke("agent.turn.after", { agent, turnId, outcome: { kind, reason } }),
    close: () => invoke("agent.close.after", { agent }),
    async restart() {
      await cleanup();
      assert.equal(listeners.size, 0);
      cleanup = register(server, codexRoute);
    },
    async stop() {
      await cleanup();
      assert.equal(listeners.size, 0);
    },
    emit(turnId, detail, name = "edit") {
      listeners.get(agent.id)({
        agentId: agent.id,
        event: {
          type: "timeline",
          provider: agent.provider,
          turnId: turnId ?? undefined,
          item: tool(name, detail, String(++calls)),
        },
      });
    },
  };
}

test("Paseo: launch project MCP with bundled skill, bounded access and no duplicate registrations", async (t) => {
  const f = fixture(undefined, async () => true);
  t.after(() => f.stop());
  const existing = { docs: { type: "http", url: "https://example.org/mcp" } };
  const request = {
    capabilities: { appendSystemPrompt: true, mcpServers: true },
    appendSystemPrompt: ["User instruction"],
    mcpServers: existing,
  };
  const manual = { type: "stdio", command: "diffreplay", args: ["mcp", "--project", f.agent.cwd] };
  for (const [name, spec] of [["diffreplay", manual], ["custom", manual], ["diffreplay_paseo", existing.docs]]) {
    const mcpServers = { ...existing, [name]: spec };
    const next = await f.create({ config: { mcpServers }, metadata: { owner: "unchanged" } });
    assert.deepEqual(next.config.mcpServers, mcpServers);
    assert.equal(next.metadata.owner, "unchanged");
    const resume = await f.open({ ...request, metadata: next.metadata });
    assert.deepEqual(resume.mcpServers, existing);
    assert.deepEqual((await f.open({ ...request, mcpServers })).mcpServers, mcpServers);
  }
  assert.equal(await f.create({ config: { mcpServers: existing } }), undefined);
  assert.equal(await f.open({ ...request, purpose: "history" }), undefined);
  for (const extra of [{ capabilities: { mcpServers: false } }, { background: true }]) {
    const launch = await f.open({ ...request, ...extra });
    assert.deepEqual(launch.mcpServers, existing);
    assert.deepEqual(launch.appendSystemPrompt, ["User instruction"]);
  }
  f.prefs.mcp = false;
  assert.deepEqual((await f.open(request)).mcpServers, existing);
  f.prefs.mcp = true;
  const launch = await f.open(request);
  const server = launch.mcpServers.diffreplay_paseo;
  assert.equal(server.type, "stdio");
  assert.equal(server.env.DIFFREPLAY_HOME, process.env.DIFFREPLAY_HOME);
  assert.deepEqual(server.args.slice(1), ["--project", f.agent.cwd, "--read-only"]);
  assert.equal(launch.mcpServers.docs, existing.docs);
  assert.equal(launch.appendSystemPrompt[0], "User instruction");
  const skill = JSON.parse(launch.appendSystemPrompt[1].match(/"[^"]+SKILL\.md"/)[0]);
  assert.match(readFileSync(skill, "utf8"), /diffreplay_search/);
  assert.equal(launch.env.DIFFREPLAY_HOST_CAPTURE, "1");
  const refresh = await f.open({ ...launch, reason: "refresh" });
  assert.deepEqual(refresh.appendSystemPrompt, launch.appendSystemPrompt);
  assert.deepEqual(refresh.mcpServers, launch.mcpServers);
  const query = (config) => {
    const messages = [
      {
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "paseo", version: "1" } },
      },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "diffreplay_search", arguments: { file: "demo.ts" } } },
      { method: "prompts/get", params: { name: "diffreplay" } },
    ];
    const result = execFileSync(config.command, config.args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, DIFFREPLAY_MCP_WRITE: "1", ...config.env },
      timeout: 10000,
      input: messages.map((q, id) => JSON.stringify({ ...q, id, jsonrpc: "2.0" })).join("\n") + "\n",
    });
    const replies = result.trim().split("\n").map((line) => JSON.parse(line).result);
    assert.equal(replies[2].structuredContent.total, 1);
    assert.ok(replies[3].messages[0].content.text.includes(readFileSync(skill, "utf8").trim()));
    return replies[1].tools.map((item) => item.name);
  };
  const turn = await f.run({
    op: "begin", platform: "paseo", backend: "codex", agent: "agent", session: "s", turn: "one",
  });
  f.write("demo.ts", "test");
  await f.run({ op: "end", id: turn.id, paths: ["demo.ts"], status: "completed" });
  const alias = join(root, "server alias.mjs");
  symlinkSync(server.args[0], alias);
  assert.deepEqual(query({ ...server, args: [alias, ...server.args.slice(1)] }).sort(),
    ["diffreplay_audit", "diffreplay_search", "diffreplay_view"]);
  f.prefs.mcpWrite = true;
  f.prefs.backends = "codex";
  const delegated = await f.open({ ...request, capabilities: { mcpServers: true, appendSystemPrompt: false } });
  assert.equal(delegated.env.DIFFREPLAY_PLATFORM, "paseo");
  assert.deepEqual(delegated.appendSystemPrompt, ["User instruction"]);
  assert.equal(delegated.mcpServers.diffreplay_paseo.args.at(-1), "--allow-write");
  assert.ok(query(delegated.mcpServers.diffreplay_paseo).includes("diffreplay_apply"));
});

test("Codex delegates only to a verified launch profile and falls back to Paseo when hooks stop", async (t) => {
  const checks = [];
  let trusted = true;
  const f = fixture(undefined, async (cwd) => {
    checks.push(cwd);
    if (trusted === null) throw Error("offline");
    return trusted;
  });
  t.after(() => f.stop());
  assert.equal((await f.open()).env.DIFFREPLAY_HOST_CAPTURE, "1");
  assert.deepEqual(checks, []);
  f.prefs.backends = "codex";
  const other = await f.open({ env: { CODEX_HOME: join(root, "separate") } });
  assert.equal(other.env.DIFFREPLAY_HOST_CAPTURE, "1");
  assert.deepEqual(checks, []);
  const launch = await f.open({ background: true, env: { DIFFREPLAY_HOST_CAPTURE: "1" } });
  assert.deepEqual(checks, [f.agent.cwd]);
  assert.equal(launch.env.DIFFREPLAY_HOST_CAPTURE, "0");
  assert.equal(launch.env.DIFFREPLAY_PLATFORM, "paseo");
  assert.equal(launch.env.DIFFREPLAY_AGENT, f.agent.id);
  assert.equal(launch.env.DIFFREPLAY_HOME, process.env.DIFFREPLAY_HOME);
  await f.begin("delegated");
  trusted = false;
  const turn = await f.run({
    op: "begin", platform: "paseo", agent: f.agent.id,
    backend: "codex", session: "session", turn: "hook",
  });
  f.write("generated", "from plugin");
  await f.run({ op: "end", id: turn.id, status: "completed" });
  await f.end("delegated");
  assert.equal(f.cards[0].data.turnId, turn.id);
  for (const [name, ready] of [["disabled", false], ["unavailable", null]]) {
    trusted = ready;
    assert.equal((await f.open()).env.DIFFREPLAY_HOST_CAPTURE, "1");
    await f.begin(name);
    f.write("generated", name);
    await f.end(name);
  }
  assert.deepEqual((await f.run({ op: "history" })).turns.map((row) => row.turn),
    ["unavailable", "disabled", "hook"]);
  assert.equal(f.cards.length, 3);
});

function tool(name, detail, callId = "call") {
  return { type: "tool_call", callId, name, status: "completed", error: null, detail };
}

test("Turn-only skips live and historical payloads, preserves attribution and previous Steps, resumes next turn", async (t) => {
  const f = fixture();
  t.after(async () => {
    await f.recording(false);
    await f.stop();
  });
  assert.equal((await f.recording()).turnOnly, false);
  await f.begin("first");
  f.entries.push({
    turnId: "first",
    item: { type: "assistant_message", text: "retained", messageId: "reply" },
  });
  await f.end("first");
  const first = (await f.run({ op: "steps" })).steps[0];
  assert.equal(first.summary, "retained");
  await f.recording(true);
  assert.equal((await f.recording()).turnOnly, true);
  let inspected = 0;
  const privateMessage = {
    type: "assistant_message",
    get text() {
      inspected++;
      return "not captured";
    },
  };
  await f.begin("off");
  f.write("file.txt", "body");
  f.stream("off", privateMessage);
  f.emit("off", { type: "write", filePath: "file.txt" }, "write");
  f.entries.push({ turnId: "off", item: privateMessage });
  await f.recording(false);
  f.stream("off", privateMessage);
  await f.end("off");
  const record = (await f.run({ op: "history" })).turns[0];
  assert.equal(record.turnOnly, true);
  assert.equal((await f.run({ op: "diff", target: { turnId: record.id } })).files[0].source, "agent");
  assert.equal((await f.run({ op: "steps", turnId: record.id })).total, 0);
  await f.begin("mid-turn");
  f.stream("mid-turn", { type: "assistant_message", text: "partial", messageId: "buffered" });
  await f.recording(true);
  await f.recording(false);
  f.stream("mid-turn", privateMessage);
  await f.end("mid-turn");
  assert.equal(inspected, 0);
  await f.begin("on-again");
  f.stream("on-again", { type: "assistant_message", text: "resumed", messageId: "new" });
  await f.end("on-again");
  const steps = await f.run({ op: "steps" });
  assert.equal(steps.total, 2);
  assert.ok(steps.steps.some((s) => s.id === first.id));
  assert.ok(steps.steps.some((s) => s.summary === "resumed"));
});

test("Step timeline retains paired tool snapshots, statuses, public messages and linked calls, not private context", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  const start = Date.now();
  const at = (ms) => new Date(start + ms).toISOString();
  const key = "native-steps";
  const input = { type: "user_message", messageId: "msg", text: "write file" };
  const reply = { type: "assistant_message", messageId: "response", text: "Ready" };
  const secret = "MUST_NOT_STORE";
  const shell = tool(
    "shell",
    { type: "shell", command: "printf hi", output: "hi", exitCode: 0 },
    "shell-call",
  );
  const edit = tool(
    "edit",
    { type: "edit", filePath: "result", oldString: "before", newString: "after" },
    "edit-call",
  );
  f.write("result", "before");
  await f.begin(key);
  f.stream(key, input, at(0), 1);
  f.stream(key, { type: "reasoning", text: secret }, at(1), 2);
  f.stream(key, { ...edit, status: "running" }, at(2), 3);
  async function waitFor(id, status) {
    for (let i = 0; i < 15; i++) {
      const { steps } = await f.run({ op: "steps" });
      const row = steps.find((s) => s.key === id && s.status === status);
      if (row) return row;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.fail("Missing live step " + id + " " + status);
  }
  const active = await waitFor("edit-call", "running");
  assert.ok(active.before);
  f.write("result", "after");
  f.stream(key, { ...edit, metadata: { secret } }, at(52), 4);
  const done = await waitFor("edit-call", "completed");
  assert.ok(done.after);
  assert.equal(done.duration, 50);
  f.stream(key, shell, at(60), 5);
  f.stream(
    key,
    tool(
      "external",
      {
        type: "unknown",
        input: { foo: "ok", systemPrompt: secret, token: "top-secret" },
        output: { answer: 42, trace: secret },
      },
      "raw",
    ),
    at(61),
    6,
  );
  f.stream(key, { ...reply, text: "Re" }, at(62), 7);
  f.stream(key, { ...reply, text: "ady" }, at(63), 8);
  f.entries.push(
    { turnId: key, item: input, timestamp: at(0) },
    { turnId: key, item: { type: "reasoning", text: secret } },
    { turnId: "another-turn", item: { ...reply, text: secret } },
    { turnId: key, item: shell, timestamp: at(60) },
    { turnId: key, item: { ...edit, metadata: { private: secret } }, timestamp: at(52) },
    {
      turnId: key,
      item: tool(
        "invoke_subagent",
        {
          type: "sub_agent",
          description: "Inspect",
          log: secret,
          actions: [{ index: 0, toolName: "check" }],
        },
        "child",
      ),
    },
    {
      turnId: key,
      item: tool("bash", { type: "shell", command: "false", exitCode: 1, output: "error" }, "fail"),
      timestamp: at(61),
    },
    { turnId: key, item: reply, timestamp: at(63) },
  );
  await f.end(key);
  await f.restart();
  const { steps, total } = await f.run({ op: "steps", turnId: active.turnId });
  assert.equal(total, 8);
  const details = await Promise.all(steps.map((s) => f.run({ op: "step", id: s.id })));
  const serialized = JSON.stringify(details);
  assert.ok(!serialized.includes(secret) && !serialized.includes("top-secret"));
  assert.equal(details.find((s) => s.kind === "assistant").text, "Ready");
  assert.equal(details.find((s) => s.parentKey === "child").name, "check");
  const imported = details.find((s) => s.key === "shell-call");
  assert.equal(imported.before, null);
  assert.equal(imported.duration, null);
  assert.equal(imported.command, "printf hi");
  assert.equal(imported.result, "hi");
  assert.equal((await f.run({ op: "steps", status: "failed", search: "false" })).total, 1);
  const target = { stepId: active.id };
  const delta = await f.run({ op: "diff", target, detail: true });
  assert.deepEqual(
    delta.files.map((s) => [s.path, s.before, s.after, s.source]),
    [["result", "before", "after", "agent"]],
  );
  const plan = await f.run({ op: "preview", action: "revert", target, path: "result", hunk: 0 });
  assert.equal(plan.files[0].after, "before");
});

test("Paseo settlement skips acknowledged rows, fills missing fields and retries failed writes", async (t) => {
  const live = [], imports = [];
  const f = fixture(async (cwd, q) => {
    if (q.op === "recordStep") {
      live.push(q.key);
      if (q.key === "retry") throw Error("lost live call");
    }
    if (q.op === "recordSteps") imports.push(...q.steps);
    return run(cwd, q);
  });
  t.after(() => f.stop());
  const warnings = [];
  t.mock.method(console, "warn", (s) => warnings.push(s));
  const turnId = "recover-tool";
  const user = { type: "user_message", messageId: "m", text: "check output" };
  const command = { type: "shell", command: "check", cwd: f.agent.cwd };
  const completed = { ...command, output: "x".repeat(12000), exitCode: 0 };
  const liveAt = "2025-01-01T10:15:00.000Z", importedAt = "2025-01-01T10:15:01.000Z";
  await f.begin(turnId);
  f.stream(turnId, user, liveAt);
  f.stream(turnId, user, liveAt);
  f.stream(turnId, { type: "assistant_message", messageId: "a", text: "partial" });
  f.stream(turnId, { ...tool("shell", command, "pair"), status: "running" }, liveAt);
  for (const id of ["pair", "complete", "retry"]) f.stream(turnId, tool("shell", completed, id), liveAt);
  f.stream(turnId, tool("shell", command, "incomplete"), liveAt);
  // The host projection may contain other calls with identical payloads.
  // Only the exact persisted calls are eligible for skipping.
  f.entries.push(
    ...["pair", "complete", "retry", "incomplete", "history"].map((id) =>
      ({ turnId, item: tool("shell", completed, id), timestamp: importedAt })),
    { turnId, item: user, timestamp: importedAt },
    { turnId, item: { type: "assistant_message", messageId: "a", text: "final" } },
  );
  await f.end(turnId);
  assert.ok(warnings.some((s) => s.includes("lost live call")));
  assert.equal(live.filter((key) => key === "user:m").length, 1);
  assert.deepEqual(imports.map((s) => s.key), ["retry", "incomplete", "history", "assistant:a"]);
  const delta = imports.find((s) => s.key === "incomplete");
  assert.equal(delta.command, undefined);
  assert.equal(delta.args, undefined);
  assert.equal(delta.result, completed.output);
  assert.equal(delta.exitCode, 0);
  const { steps } = await f.run({ op: "steps" });
  assert.equal(steps.length, 7);
  assert.equal(steps.find((s) => s.kind === "assistant").summary, "final");
  assert.equal(steps.find((s) => s.kind === "user").summary, user.text);
  for (const { id } of steps.filter((s) => s.kind === "tool")) {
    const stored = await f.run({ op: "step", id });
    assert.equal(stored.command, "check");
    assert.equal(stored.result, completed.output);
    assert.equal(stored.exitCode, 0);
  }
});

test("Paseo binds review reads and writes to the trusted Agent cwd and rejects cross-workspace IDs", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  const workspace = f.agent.cwd;
  const nested = mkdtempSync(join(workspace, "nested-"));
  execFileSync("git", ["-C", nested, "init", "-q"]);
  f.agent.cwd = nested;
  await f.begin("inner-turn");
  writeFileSync(join(nested, "inner.txt"), "nested workspace");
  await f.end("inner-turn");
  const card = f.cards[0].data;
  let review;
  const context = {
    paseo: {
      workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: workspace }) }) },
      agents: { ref: () => ({ refresh: async () => ({ agent: f.agent }) }) },
    },
  };
  const dispose = load(join(directory, "index.server")).default({
    addHook: () => () => {},
    registerSettings: () => ({ read: async () => ({ status: "ready", values: {} }) }),
    handle(contract, handler) {
      if (contract.name !== "review") return;
      review = (payload) => handler(contract.input.parse(payload), context);
    },
  });
  t.after(dispose);
  const scope = { workspaceId: card.workspaceId, agentId: f.agent.id };
  const request = { op: "diff", target: { turnId: card.turnId } };
  const diff = await review({ ...scope, request, cwd: workspace });
  assert.equal(diff.files[0].path, "inner.txt");
  const cp = await review({ ...scope, request: { op: "checkpoint", label: "inner" } });
  const unscoped = await review({ workspaceId: card.workspaceId, request: { op: "history" } });
  assert.equal(unscoped.checkpoints.length, 0);
  const scoped = await review({ ...scope, request: { op: "history" } });
  assert.equal(scoped.checkpoints[0].id, cp.id);
  assert.equal((await review({ ...scope, request: { op: "steps", turnId: card.turnId } })).total, 0);
  await assert.rejects(
    review({ ...scope, request: { op: "recordStep", turnId: card.turnId } }),
    /Unsupported request/,
  );
  await assert.rejects(review({ ...scope, workspaceId: "foreign", request }), /unavailable/);
  await assert.rejects(
    review({ ...scope, workspaceId: "foreign", request: { ...request, lang: "zh" } }),
    /此工作区中的 Agent 不可用/,
  );
  await assert.rejects(review({ ...scope, agentId: "other", request: { op: "checkpoint" } }), /unavailable/);
});

test("Paseo overview resolves paginated host workspaces, deduplicates paths and isolates preview tokens", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  const cwd = f.agent.cwd;
  const other = mkdtempSync(join(root, "other-"));
  const hidden = mkdtempSync(join(root, "hidden-"));
  const nested = mkdtempSync(join(cwd, "component-"));
  for (const dir of [cwd, other, hidden]) {
    const file = join(dir, "source.ts");
    writeFileSync(file, "before\n");
    const turn = await run(dir, {
      op: "begin",
      platform: "cli",
      agent: "codex",
      backend: "codex",
      session: "common",
      turn: "same",
    });
    writeFileSync(file, "after\n");
    await run(dir, { op: "end", id: turn.id, status: "completed", paths: ["source.ts"] });
  }
  const descriptor = (id, workspaceDirectory) => ({ id, name: id, workspaceDirectory, branch: "main" });
  const visible = [descriptor("first", cwd), descriptor("second", other)];
  const pages = [];
  const workspaces = {
    async list({ page }) {
      pages.push(page.cursor);
      return page.cursor
        ? {
            entries: [
              descriptor("duplicate", nested),
              visible[1],
              descriptor("missing", join(other, "missing-dir")),
            ],
            pageInfo: { nextCursor: null },
          }
        : {
            entries: [
              visible[0],
              { ...descriptor("internal", hidden), internal: true },
              descriptor("relative", "../secret"),
            ],
            pageInfo: { nextCursor: "next" },
          };
    },
    ref: (id) => ({ refresh: async () => visible.find((workspace) => workspace.id === id) }),
  };
  const handlers = {};
  const dispose = load(join(directory, "index.server")).default({
    addHook: () => () => {},
    registerSettings: () => ({ read: async () => ({ status: "ready", values: {} }) }),
    handle(contract, handler) {
      handlers[contract.name] = async (payload) =>
        contract.output.parse(await handler(contract.input.parse(payload), { paseo: { workspaces } }));
    },
  });
  t.after(dispose);
  await assert.rejects(handlers.overview({ lang: "en", roots: [hidden] }));
  const result = await handlers.overview({ lang: "en" });
  assert.deepEqual(pages, [undefined, "next"]);
  assert.deepEqual(result.map((r) => r.workspaceId).sort(), ["first", "missing", "second"]);
  assert.equal(result.find((w) => w.workspaceId === "missing").available, false);
  assert.equal(result.find((w) => w.workspaceId === "first").turns, 1);
  const target = { turnId: result.find((w) => w.workspaceId === "first").lastTurn.id };
  for (const request of [
    { op: "diff", target: { workspace: true } },
    { op: "preview", action: "revert", target },
  ]) {
    await assert.rejects(handlers.review({ workspaceId: "first", request }));
  }
  const preview = await handlers.review({
    workspaceId: "first",
    request: { op: "preview", action: "revert", target, path: "source.ts" },
  });
  assert.ok(preview.token);
  await assert.rejects(
    handlers.review({
      workspaceId: "second",
      request: {
        op: "apply",
        token: preview.token,
        confirm: true,
      },
    }),
  );
  assert.equal(readFileSync(join(other, "source.ts"), "utf8"), "after\n");
  visible.shift();
  await assert.rejects(
    handlers.review({ workspaceId: "first", request: { op: "diff", target } }),
    /unavailable/,
  );
});

test("Paseo core, bundled, ACP, development and custom IDs: distinct backend histories despite shared session and Turn IDs", async () => {
  const { BUILTIN_PROVIDER_IDS } = fromPlugin("@getpaseo/protocol/provider-manifest");
  assert.deepEqual(catalog.core, BUILTIN_PROVIDER_IDS);
  const ids = new Set([...catalog.core, ...catalog.bundled, ...catalog.acp]);
  assert.equal(ids.size, 47);
  const f = fixture();
  for (const provider of [...ids, ...catalog.dev, "acp-private", "codex-profile", "custom-plugin"]) {
    f.agent.provider = provider;
    await f.begin("turn");
    f.write("result", provider);
    f.emit("turn", { type: "write", filePath: "result" }, "write");
    await f.end("turn");
  }
  const history = await f.run({ op: "history" });
  assert.equal(history.turns.length, ids.size + catalog.dev.length + 3);
  assert.equal(f.cards.length, history.turns.length);
  assert.equal(new Set(history.turns.map((t) => t.backend)).size, history.turns.length);
  for (const t of history.turns) {
    assert.equal(t.session, "shared-session");
    assert.equal(t.parent, "parent");
    assert.equal(t.count, 1);
    assert.equal(t.status, "completed");
  }
  const review = await f.run({
    op: "diff",
    target: { platform: "paseo", backend: "pi", session: "shared-session" },
    detail: true,
  });
  assert.equal(review.files[0].source, "agent");
  assert.equal(review.files[0].after, "pi");
  await f.stop();
});

test("Paseo file history previews either side of an earlier turn across successive renames without touching siblings", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  const file = (name) => join(f.agent.cwd, name);
  const git = (...args) => execFileSync("git", ["-C", f.agent.cwd, ...args], { encoding: "utf8" });
  f.write("a.txt", "initial");
  f.write("sibling.txt", "untouched");
  git("add", "-A");
  await f.begin("edit");
  f.write("a.txt", "first edit");
  git("add", "-A");
  await f.end("edit");
  for (const [source, dest] of [
    ["a.txt", "b.txt"],
    ["b.txt", "c.txt"],
  ]) {
    await f.begin(dest);
    renameSync(file(source), file(dest));
    git("add", "-A");
    await f.end(dest);
  }
  await f.begin("later");
  f.write("c.txt", "latest index");
  git("add", "-A");
  f.write("c.txt", "latest disk");
  f.write("sibling.txt", "later");
  await f.end("later");
  const { turns } = await f.run({ op: "history", path: "c.txt", followRenames: true });
  assert.deepEqual(
    turns.map((r) => r.turn),
    ["later", "c.txt", "b.txt", "edit"],
  );
  assert.deepEqual(turns[1].fileVersions, [{ beforePath: "b.txt", afterPath: "c.txt" }]);
  const request = { op: "preview", action: "restoreFile", turnId: turns[3].id, path: "c.txt" };
  const disk = await f.run({ ...request, side: "before" });
  assert.equal(disk.versionPath, "a.txt");
  assert.equal(disk.resolvedPath, "c.txt");
  assert.deepEqual(
    disk.files.map((r) => [r.path, r.after]),
    [["c.txt", "initial"]],
  );
  assert.equal(readFileSync(file("c.txt"), "utf8"), "latest disk");
  const result = await f.run({ op: "apply", token: disk.token, confirm: true });
  assert.equal(readFileSync(file("c.txt"), "utf8"), "initial");
  assert.equal(git("show", ":c.txt"), "latest index");
  assert.equal(readFileSync(file("sibling.txt"), "utf8"), "later");
  const undo = await f.run({ op: "preview", action: "redo", operation: result.operation });
  await f.run({ op: "apply", token: undo.token, confirm: true });
  assert.equal(readFileSync(file("c.txt"), "utf8"), "latest disk");
  const after = await f.run({ ...request, side: "after" });
  assert.equal(after.files[0].after, "first edit");
  await assert.rejects(f.run({ ...request, side: "after", layer: "staged" }));
  assert.equal(git("show", ":c.txt"), "latest index");
});

test("Paseo tool contract: multi-file patch, moves, Codex path-only, ACP fallbacks, no evidence from failed tools, reads, Shell or titles", () => {
  const unifiedDiff = [
    "diff --git a/old file.txt b/new file.txt",
    "rename from old file.txt",
    "rename to new file.txt",
    "diff --git a/source.ts b/source.ts",
    "--- a/source.ts",
    "+++ b/source.ts",
    "@@ -1,1 +1,1 @@",
    "-before",
    "+diff --git a/not-evidence b/not-evidence",
    "diff --git a/next b/next",
    "--- /dev/null",
    "+++ b/next",
  ].join("\n");
  const edit = tool("apply_patch", { type: "edit", filePath: "old file.txt", unifiedDiff });
  assert.deepEqual(mutation(edit), ["old file.txt", "new file.txt", "source.ts", "next"]);
  const patch = tool("apply_patch", {
    type: "unknown",
    input: {},
    output: {
      files: [
        { path: "a", kind: "modify" },
        { path: "b", kind: "update" },
      ],
    },
  });
  assert.deepEqual(mutation(patch), ["a", "b"]);
  const open = tool("patch", { type: "edit", filePath: "a" });
  open.metadata = {
    files: [
      { file: "b", status: "modified" },
      { file: "c", status: "added" },
    ],
  };
  assert.deepEqual(mutation(open), ["a", "b", "c"]);
  const del = tool("delete", { type: "edit", filePath: "x", newString: "" });
  del.metadata = { kind: "delete", title: "Delete x" };
  assert.deepEqual(mutation(del), ["x"]);
  del.detail.filePath = del.metadata.title;
  assert.deepEqual(mutation(del), []);
  assert.deepEqual(mutation({ ...edit, status: "failed" }), []);
  assert.deepEqual(mutation(tool("bash", { type: "shell", command: "echo > unrelated" })), []);
  assert.equal(mutation(tool("read", { type: "read", filePath: "x" })), null);
  assert.equal(mutation({ ...patch, name: "search" }), null);
  assert.equal(mutation({ ...patch, mcp: { server: "remote", tool: "apply_patch" } }), null);
});

test("Paseo steering keeps the original baseline; interruptions seal only the previous turn", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  f.write("file", "original");
  await f.begin("first");
  f.write("file", "draft");
  f.stream("first", { type: "user_message", clientMessageId: "more", text: "continue" });
  assert.equal(f.cards.length, 0);
  f.write("file", "revised");
  await f.end("first");
  await f.begin("second");
  f.stream("second", { ...tool("edit", { type: "edit", filePath: "file" }), status: "running" });
  f.write("file", "partial");
  f.entries.push({ turnId: "next", item: { type: "user_message", messageId: "new", text: "new request" } });
  await f.end("second", "canceled", "interrupted");
  await f.begin("next");
  f.write("file", "new request");
  await f.end("second", "canceled", "interrupted");
  await f.end("next");
  const { turns } = await f.run({ op: "history" });
  assert.deepEqual(turns.map(r => [r.turn, r.status]), [
    ["next", "completed"], ["second", "interrupted"], ["first", "completed"],
  ]);
  assert.deepEqual(f.cards.map(c => [c.data.turnId, c.data.status]),
    turns.slice().reverse().map(r => [r.id, r.status]));
  const { steps } = await f.run({ op: "steps", turnId: turns[1].id });
  assert.deepEqual(steps.map(s => [s.kind, s.status]), [["tool", "interrupted"]]);
  const versions = [];
  for (const { data } of f.cards) {
    const { files } = await f.run({ op: "diff", target: { turnId: data.turnId }, detail: true });
    versions.push([files[0].before, files[0].after]);
  }
  assert.deepEqual(versions, [["original", "revised"], ["revised", "partial"], ["partial", "new request"]]);
});

test("Paseo skips cards for empty turns but keeps their history and binary changes", async (t) => {
  const f = fixture();
  t.after(() => f.stop());
  await f.begin("read");
  f.stream("read", { type: "user_message", clientMessageId: "one", text: "review only" });
  await f.end("read");
  await f.begin("empty");
  await f.end("empty", "canceled", "Interrupted");
  assert.equal(f.cards.length, 0);
  assert.equal((await f.run({ op: "steps", kind: "user" })).total, 1);
  for (const [id, reason] of [
    ["acp", "Interrupted after cancel timeout"],
    ["opencode", "OpenCode interrupted execution"],
    ["stop", "canceled"],
  ]) {
    await f.begin(id);
    f.write(id + ".bin", Buffer.from([0, 1]));
    await f.end(id, "canceled", reason);
  }
  assert.deepEqual(f.cards.map(({ data: c }) => [c.status, c.count, c.additions, c.deletions]), [
    ["interrupted", 1, 0, 0], ["interrupted", 1, 0, 0], ["canceled", 1, 0, 0],
  ]);
  const { turns } = await f.run({ op: "history" });
  assert.deepEqual(turns.slice(3).map(r => [r.turn, r.status]), [["empty", "interrupted"], ["read", "completed"]]);
});

test("Paseo nullable IDs, tools, failed and interrupted turns survive reload; stale events cannot claim another turn", async () => {
  process.env.DIFFREPLAY_SAMPLE_MS = "100";
  const f = fixture();
  process.env.DIFFREPLAY_SAMPLE_MS = "0";
  f.agent.provider = "private-acp";
  await f.begin(null);
  f.write("changed", "body");
  f.write("manual", "draft");
  f.emit("another", { type: "write", filePath: "manual" });
  f.emit(null, { type: "edit", filePath: "changed" });
  f.entries.push({ item: tool("write", { type: "write", filePath: "manual" }) });
  await f.end(null, "failed");
  const history = await f.run({ op: "history" });
  assert.equal(history.turns[0].status, "failed");
  assert.ok(history.checkpoints.some((cp) => cp.kind === "sample"));
  const files = (await f.run({ op: "diff", target: { turnId: history.turns[0].id } })).files;
  assert.deepEqual(
    files.map((f) => [f.path, f.source]),
    [
      ["changed", "agent"],
      ["manual", "unknown"],
    ],
  );
  await f.begin("resume");
  f.write("changed", "new");
  await f.restart();
  f.entries.push({ turnId: "resume", item: tool("write", { type: "write", filePath: "changed" }) });
  await f.end("resume", "canceled");
  await f.begin("interrupted");
  f.write("changed", "c");
  await f.restart();
  await f.begin("next");
  f.write("changed", "d");
  await f.end("stale");
  await f.close();
  const turns = (await f.run({ op: "history" })).turns;
  assert.deepEqual(
    turns.map((t) => t.status),
    ["interrupted", "interrupted", "canceled", "failed"],
  );
  const resumed = await f.run({ op: "diff", target: { turnId: turns[2].id }, detail: true });
  assert.equal(resumed.files[0].source, "agent");
  assert.equal(resumed.files[0].after, "new");
  await f.stop();
});

test("Paseo delegated Codex Interrupt saves one interrupted turn and ignores empty replacements", async (t) => {
  const { normalize } = require("../plugins/codex/scripts/events.mjs");
  const f = fixture(undefined, async () => true);
  t.after(() => f.stop());
  f.prefs.backends = "codex";
  const { env } = await f.open();
  for (const id of ["edit", "empty"]) {
    await f.begin("host-" + id);
    const payload = { cwd: f.agent.cwd, session_id: "session", turn_id: id };
    const send = (name) => f.run(normalize("codex", name, payload, env).req);
    await send("UserPromptSubmit");
    if (id === "edit") f.write("file", "partial");
    await send("Interrupt");
    await f.end("host-" + id, "canceled", "interrupted");
  }
  const { turns } = await f.run({ op: "history" });
  assert.deepEqual(turns.map(r => [r.turn, r.status]), [["empty", "interrupted"], ["edit", "interrupted"]]);
  assert.deepEqual(f.cards.map(c => [c.data.turnId, c.data.status]), [[turns[1].id, "interrupted"]]);
});

test("Paseo companion routing uses exact IDs and appends only the delegated turn", async () => {
  process.env.DIFFREPLAY_BACKENDS = "claude, private-acp, *";
  process.env.DIFFREPLAY_OPENCODE = "1";
  const f = fixture();
  process.env.DIFFREPLAY_BACKENDS = "";
  process.env.DIFFREPLAY_OPENCODE = "0";
  f.agent.provider = "claude-custom";
  assert.equal((await f.open()).env.DIFFREPLAY_HOST_CAPTURE, "1");
  for (const provider of ["opencode", "private-acp", "claude"]) {
    f.agent.provider = provider;
    const result = await f.open();
    assert.deepEqual(result.env, {
      EXISTING: "ok",
      DIFFREPLAY_PLATFORM: "paseo",
      DIFFREPLAY_AGENT: "agent",
      DIFFREPLAY_BACKEND: provider,
    });
  }
  await f.begin("host");
  const turn = await f.run({
    op: "begin",
    platform: "paseo",
    agent: f.agent.id,
    backend: "claude",
    session: "session",
    turn: "backend",
  });
  f.write("generated", "x");
  await f.run({ op: "end", id: turn.id, status: "completed" });
  await f.end("host");
  assert.equal((await f.run({ op: "history" })).turns.length, 1);
  assert.equal(f.cards[0]?.data.turnId, turn.id);
  await f.stop();
});
