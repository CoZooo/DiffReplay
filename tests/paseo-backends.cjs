// Offline SDK contract replay. Only the daemon event source and timeline are simulated.
// Exercise real TypeScript hooks, the bundled Python bridge, snapshots, and SQLite.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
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

function load(path) {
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
    if (name.endsWith(".mjs")) return require(resolve(dirname(path), name));
    return load(resolve(dirname(path), name));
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

function fixture() {
  const cwd = mkdtempSync(join(root, "repo-"));
  execFileSync("git", ["-C", cwd, "init", "-q"]);
  const cards = [],
    listeners = new Map(),
    entries = [];
  const hooks = new Map();
  let calls = 0;
  const prefs = { antigravity: true, backends: "" };
  const provider = { provider: "antigravity", launchWrap: true };
  const server = {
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
  let cleanup = registerHooks(server);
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
    run: (q) => run(cwd, q),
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
    end: (turnId, kind = "completed") => invoke("agent.turn.after", { agent, turnId, outcome: { kind } }),
    close: () => invoke("agent.close.after", { agent }),
    async restart() {
      await cleanup();
      assert.equal(listeners.size, 0);
      cleanup = registerHooks(server);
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

function tool(name, detail, callId = "call") {
  return { type: "tool_call", callId, name, status: "completed", error: null, detail };
}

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
  await assert.rejects(review({ ...scope, workspaceId: "foreign", request }), /unavailable/);
  await assert.rejects(
    review({ ...scope, workspaceId: "foreign", request: { ...request, lang: "zh" } }),
    /此工作区中的 Agent 不可用/,
  );
  await assert.rejects(review({ ...scope, agentId: "other", request: { op: "checkpoint" } }), /unavailable/);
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
