import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { run } from "../plugins/orca/bridge.mjs";

const entry = fileURLToPath(new URL("../cli/index.mjs", import.meta.url));
const base = realpathSync(mkdtempSync(join(tmpdir(), "diffreplay-mcp-")));
process.env.DIFFREPLAY_HOME = join(base, "history");
const project = join(base, "project");
mkdirSync(project);
const cli = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [entry, "--json", "--project", project, ...args], {
      encoding: "utf8",
      stdio: "pipe",
      cwd: project,
    }),
  );

function client(t, write = false) {
  const child = spawn(
    process.execPath,
    [entry, "mcp", "--project", project, ...(write ? ["--allow-write"] : [])],
    {
      cwd: base,
      timeout: 30000,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stdin.on("error", () => {});
  t.after(() => child.stdin.end());
  let index = 0;
  const send = (body) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
  async function request(method, params = {}) {
    const id = ++index;
    send({ id, method, params });
    const message = JSON.parse((await lines.next()).value);
    assert.equal(message.jsonrpc, "2.0");
    assert.equal(message.id, id);
    return message;
  }
  async function start(protocolVersion = "2025-11-25") {
    const response = await request("initialize", {
      protocolVersion,
      clientInfo: { name: "fixture", version: "1" },
      capabilities: {},
    });
    assert.equal(response.result.protocolVersion, protocolVersion);
    send({ method: "notifications/initialized" });
  }
  return {
    start,
    request,
    call: async (name, args) =>
      (await request("tools/call", { name: "diffreplay_" + name, arguments: args })).result,
  };
}

test("MCP: legacy and stateless discovery expose only the chosen access level", async (t) => {
  const read = client(t);
  await read.start("2025-06-18");
  assert.deepEqual(
    (await read.request("tools/list")).result.tools.map((x) => x.name),
    ["diffreplay_search", "diffreplay_view", "diffreplay_audit"],
  );
  assert.equal((await read.request("tools/call", { name: "apply" })).error.code, -32602);
  const modern = client(t, true);
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "fixture", version: "2" },
  };
  const { result } = await modern.request("server/discover", { _meta: meta });
  assert.equal(result.resultType, "complete");
  assert.equal(result.ttlMs, 0);
  assert.equal(result.cacheScope, "private");
  assert.equal(result._meta["io.modelcontextprotocol/serverInfo"].name, "diffreplay");
  const { tools, ttlMs } = (await modern.request("tools/list", { _meta: meta })).result;
  assert.equal(ttlMs, 0);
  assert.equal(tools.length, 7);
  assert.ok(tools.every((tool) => tool.inputSchema.additionalProperties === false));
  assert.equal(tools.find((tool) => tool.annotations.destructiveHint).name, "diffreplay_apply");
  const bad = await modern.request("tools/list", {
    _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "unsupported" },
  });
  assert.equal(bad.error.code, -32022);
});

test("MCP: scoped search, denied writes, audit and a preview tied to one connection", async (t) => {
  const file = join(project, "retry.txt");
  const second = join(project, "retry-test.txt");
  const untouched = join(project, "notes.txt");
  writeFileSync(file, "before\n");
  writeFileSync(second, "test before\n");
  writeFileSync(untouched, "original\n");
  const { id } = await run(project, {
    op: "begin",
    platform: "cli",
    agent: "worker",
    backend: "codex",
    session: "session",
    turn: "first",
  });
  writeFileSync(file, "after\n");
  writeFileSync(second, "test after\n");
  writeFileSync(untouched, "keep\n");
  await run(project, {
    op: "end",
    id,
    status: "completed",
    paths: ["retry.txt", "retry-test.txt", "notes.txt"],
  });
  const read = client(t);
  await read.start();
  const search = await read.call("search", { file: "retry.txt", agent: "worker" });
  assert.ok(
    search.structuredContent?.items.some((item) => item.id === id),
    JSON.stringify(search),
  );
  const found = cli("search", "--file", "retry.txt", "--since", "2020-01-01", "--agent", "worker");
  assert.ok(found.items.some((item) => item.id === id));
  const version = await read.call("view", { turnId: id, path: "retry.txt", side: "before" });
  assert.match(version.content[0].text, /before/);
  const paths = ["retry.txt", "retry-test.txt"];
  const undo = {
    turnId: id,
    paths,
    reason: "user_request",
    explanation: "User requested undo of the retry change.",
  };
  assert.equal((await read.call("undo", undo)).isError, true);
  assert.equal((await read.call("view", { turnId: id, path: "../unrelated" })).isError, true);
  assert.equal((await read.call("search", { root: base, allowWrite: true })).isError, true);
  const audit = await read.call("audit", {});
  assert.ok(
    audit.structuredContent.items.some(
      (item) => item.status === "denied" && item.client === "fixture",
    ),
  );
  const writer = client(t, true),
    other = client(t, true);
  await writer.start();
  await other.start();
  const history = (await writer.call("view", { turnId: id, path: paths[0] })).structuredContent;
  assert.equal(history.diff.files[0].before, "before\n");
  assert.equal(history.diff.files[0].after, "after\n");
  assert.ok(!("token" in history || "token" in history.diff));
  assert.equal(cli("audit").items[0].tool, "view");
  assert.equal((await writer.call("undo", { ...undo, paths: [] })).isError, true);
  assert.equal((await writer.call("undo", { ...undo, path: "retry.txt" })).isError, true);
  assert.equal((await writer.call("undo", { ...undo, hunk: 1 })).isError, true);
  const plan = await writer.call("undo", undo);
  const token = plan.structuredContent?.token;
  assert.ok(token, JSON.stringify(plan));
  assert.deepEqual(plan.structuredContent.files.map((f) => f.path).sort(), [...paths].sort());
  const reversed = plan.structuredContent.files.find((f) => f.path === paths[0]);
  assert.equal(reversed.before, "after\n");
  assert.equal(reversed.after, "before\n");
  assert.equal((await other.call("apply", { token, confirm: true })).isError, true);
  assert.throws(() => cli("apply", token, "--confirm"));
  assert.equal((await writer.call("apply", { token })).isError, true);
  assert.equal(readFileSync(file, "utf8"), "after\n");
  const applied = await writer.call("apply", { token, confirm: true });
  assert.equal(applied.structuredContent?.count, 2, JSON.stringify(applied));
  assert.equal(readFileSync(file, "utf8"), "before\n");
  assert.equal(readFileSync(second, "utf8"), "test before\n");
  assert.equal(readFileSync(untouched, "utf8"), "keep\n");
  assert.equal((await writer.call("apply", { token, confirm: true })).isError, true);
  assert.ok(
    cli("audit").items.some((item) => item.operation === applied.structuredContent.operation),
  );
  const redo = await writer.call("redo", {
    operation: applied.structuredContent.operation,
    paths,
    reason: "redo_request",
    explanation: "User requested restoring the two retry changes.",
  });
  assert.equal(redo.structuredContent?.count, 2, JSON.stringify(redo));
});

test("Skill installs only in a chosen project, without overwriting or following symlinks", () => {
  const installed = cli("skill", "install");
  assert.equal(installed.path, join(project, ".agents/skills/diffreplay/SKILL.md"));
  assert.equal(installed.changed, true);
  assert.match(readFileSync(installed.path, "utf8"), /diffreplay_search/);
  assert.equal(cli("skill", "install").changed, false);
  writeFileSync(installed.path, "local edits");
  assert.throws(() => cli("skill", "install"));
  assert.equal(readFileSync(installed.path, "utf8"), "local edits");
  const redirected = join(base, "redirected");
  mkdirSync(redirected);
  symlinkSync(project, join(redirected, ".agents"));
  assert.throws(() =>
    execFileSync(process.execPath, [entry, "skill", "install", "--project", redirected], {
      stdio: "pipe",
    }),
  );
});
