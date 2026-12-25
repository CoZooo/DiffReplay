// agy itself handles the ACP handshake. Hook inputs below are protocol fixtures:
// no login, prompt, provider call or running IDE is needed for these checks.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../plugins/hooks/bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "diffreplay-agy-"));
const cwd = join(dir, "repo");
const plugin = fileURLToPath(
  new URL("../plugins/antigravity/", import.meta.url),
);
const proxy = fileURLToPath(
  new URL("../plugins/hooks/acp.mjs", import.meta.url),
);
const profile = join(dir, "profile");
const env = {
  PATH: process.env.PATH,
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true",
  GEMINI_HOME: profile,
  ANTIGRAVITY_GEMINI_DIR: profile,
  XDG_CACHE_HOME: join(dir, "cache"),
  XDG_CONFIG_HOME: join(dir, "config"),
  XDG_STATE_HOME: join(dir, "state"),
  XDG_DATA_HOME: join(dir, "data"),
  DIFFREPLAY_HOME: join(dir, "history"),
};
mkdirSync(cwd);
mkdirSync(profile);
execFileSync("git", ["init", "-q"], { cwd });

test(
  "Antigravity CLI: initialize through ACP proxy without login",
  { timeout: 12000 },
  async (t) => {
    const child = spawn(
      process.execPath,
      [
        proxy,
        "--backend",
        "antigravity",
        "--",
        "agy",
        "acp",
        "--stdio",
        "--disable-telemetry",
        "--gemini-dir",
        profile,
        "--app-data-dir",
        "cli",
        "--log-file",
        join(dir, "acp.log"),
      ],
      { cwd, env },
    );
    const done = once(child, "close");
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout });
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1, clientCapabilities: {} },
      }) + "\n",
    );
    let handshake;
    for await (const line of lines) {
      const frame = JSON.parse(line);
      if (frame.id === 1) {
        handshake = frame.result;
        child.stdin.end();
      }
    }
    assert.equal((await done)[0], 0);
    assert.equal(handshake.protocolVersion, 1);
    assert.match(handshake.agentInfo.name, /Antigravity/);
    assert.equal(handshake.agentCapabilities.loadSession, true);
    t.diagnostic("agy " + handshake.agentInfo.version);
  },
);

test("Antigravity hook manifest: review child write and defer Stop until fully idle", async (t) => {
  const previous = process.env.DIFFREPLAY_HOME;
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME;
    else process.env.DIFFREPLAY_HOME = previous;
  });
  const config = JSON.parse(readFileSync(join(plugin, "hooks.json"), "utf8"));
  function invoke(hookEventName, data) {
    const [entry] = config["diffreplay"][hookEventName];
    const { command } = entry.hooks?.[0] ?? entry;
    const [bin, ...args] = command.split(" ");
    const output = execFileSync(bin, args, {
      cwd: plugin,
      env,
      input: JSON.stringify({
        hookEventName,
        cwd,
        conversationId: "child",
        rootConversationId: "main",
        workspacePaths: [cwd],
        ...data,
      }),
      encoding: "utf8",
    });
    // A PreToolUse JSON response may change the host's permission decision.
    if (hookEventName === "PreToolUse") assert.equal(output, "");
    else
      assert.deepEqual(
        JSON.parse(output),
        hookEventName === "Stop" ? { decision: "" } : {},
      );
  }
  const path = join(cwd, "new.txt");
  const toolCall = { id: "write-1", name: "write_file", args: { Path: path } };
  invoke("PreInvocation", { invocationNum: 0, initialNumSteps: 1 });
  invoke("PreToolUse", { toolCall });
  writeFileSync(path, "native file\n");
  invoke("PostToolUse", { toolCall, error: "", output: "ok" });
  invoke("PreInvocation", { invocationNum: 1, initialNumSteps: 3 });
  invoke("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false });
  assert.equal((await run(cwd, { op: "history" })).turns[0].status, "active");
  invoke("Stop", { terminationReason: "USER_CANCELED", fullyIdle: true });
  const { turns } = await run(cwd, { op: "history" });
  assert.equal(turns.length, 1);
  const [turn] = turns;
  const { steps } = await run(cwd, { op: "steps", turnId: turn.id });
  assert.equal(steps.length, 1);
  const tool = await run(cwd, { op: "step", id: steps[0].id });
  assert.equal(tool.name, "write_file");
  assert.equal(tool.args.Path, path);
  assert.equal(tool.result, "ok");
  assert.equal(tool.status, "completed");
  assert.equal(tool.count, 1);
  assert.deepEqual(
    [turn.backend, turn.session, turn.parent, turn.status],
    ["antigravity", "child", "main", "canceled"],
  );
  const { files } = await run(cwd, {
    op: "diff",
    target: { turnId: turn.id },
    detail: true,
  });
  assert.deepEqual(
    files.map((f) => [f.path, f.source, f.after]),
    [["new.txt", "agent", "native file\n"]],
  );
});
