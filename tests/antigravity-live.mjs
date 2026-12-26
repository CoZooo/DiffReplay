// agy itself handles the ACP handshake. Hook inputs below are protocol fixtures:
// no login, prompt, provider call or running IDE is needed for these checks.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../plugins/hooks/bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "diffreplay-agy-"));
const cwd = join(dir, "repo");
const plugin = fileURLToPath(new URL("../plugins/antigravity/", import.meta.url));
const proxy = fileURLToPath(new URL("../plugins/hooks/acp.mjs", import.meta.url));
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

for (const layout of ["plugin", "zip", "repo"]) {
  test(`agy updates the official ${layout} layout without a CLI receipt and stays disabled`, (t) =>
    upgrade(t, layout),
  );
}

function upgrade(t, layout) {
  const repo = fileURLToPath(new URL("../", import.meta.url));
  const temp = realpathSync(mkdtempSync(join(dir, "update ")));
  const home = join(temp, ".gemini");
  const sentinel = join(home, "config/plugins/isolation-marker");
  mkdirSync(sentinel, { recursive: true });
  writeFileSync(
    join(sentinel, "plugin.json"),
    JSON.stringify({ name: "isolation-marker", version: "0.0.1" }),
  );
  const args = ["--gemini_dir", home, "--app_data_dir", "trial"];
  const isolated = {
    ...env,
    GEMINI_HOME: home,
    ANTIGRAVITY_GEMINI_DIR: home,
    DIFFREPLAY_HOME: join(temp, "vault"),
  };
  const agy = (...params) =>
    execFileSync("agy", [...args, "plugin", ...params], {
      cwd: temp,
      env: isolated,
      encoding: "utf8",
      timeout: 10000,
    });
  const list = () => JSON.parse(agy("list", "--json"));
  // plugin 子命令会忽略 GEMINI_HOME，先确认读到隔离目录，再执行安装。
  const rows = list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].path, sentinel);
  const previous = join(temp, "old", layout === "repo" ? "DiffReplay" : "antigravity");
  mkdirSync(previous, { recursive: true });
  try {
    execFileSync("git", ["rev-parse", "--verify", "v1.0.3^{commit}"], {
      cwd: repo,
      stdio: "pipe",
    });
  } catch {
    t.skip("v1.0.3 tag unavailable");
    return;
  }
  const archive = execFileSync(
    "git",
    ["archive", layout === "repo" ? "v1.0.3" : "v1.0.3:plugins/antigravity"],
    {
      cwd: repo,
      stdio: "pipe",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  execFileSync("tar", ["-x", "-C", previous], { input: archive });
  if (layout === "zip") {
    for (const notice of ["LICENSE", "NOTICE"])
      writeFileSync(
        join(previous, notice),
        execFileSync("git", ["show", "v1.0.3:" + notice], { cwd: repo }),
      );
  }
  if (layout === "repo") execFileSync("git", ["init", "-q"], { cwd: previous });
  agy("install", previous);
  agy("disable", "diffreplay");
  const config = join(home, "config/config.json");
  const disabled = readFileSync(config, "utf8");
  const bundled = join(temp, "plugins/antigravity");
  cpSync(plugin, bundled, { recursive: true });
  for (const rel of [
    "cli/agy.mjs",
    "cli/agy-releases.mjs",
    "cli/versions.mjs",
    "plugins/orca/antigravity.mjs",
  ])
    cpSync(join(repo, rel), join(temp, rel));
  const manifest = join(bundled, "plugin.json");
  const pkg = JSON.parse(readFileSync(manifest));
  if (pkg.version === JSON.parse(readFileSync(join(previous, "plugin.json"))).version) {
    const [major, minor, patch] = pkg.version.split(".");
    pkg.version = [major, minor, Number(patch) + 1].join(".");
    writeFileSync(manifest, JSON.stringify(pkg));
  }
  const path = join(temp, "bin");
  mkdirSync(path);
  writeFileSync(
    join(path, "agy"),
    "#!" +
      process.execPath +
      "\n" +
      'const r=require("node:child_process").spawnSync("agy",[' +
      "...JSON.parse(process.env.DR_AGY_ARGS),...process.argv.slice(2)]," +
      '{env:{...process.env,PATH:process.env.DR_AGY_PATH},stdio:"inherit"});process.exit(r.status??1);',
    { mode: 0o700 },
  );
  const preload = join(temp, "homedir.cjs");
  writeFileSync(
    preload,
    'require("node:os").homedir=()=>process.env.DR_AGY_PROFILE;require("node:module").syncBuiltinESMExports();',
  );
  const manage = (action) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--require",
          preload,
          "--input-type=module",
          "-e",
          'import {manageAgy} from "./cli/agy.mjs";console.log(JSON.stringify(await manageAgy(process.argv[1],"en")))',
          action,
        ],
        {
          cwd: temp,
          env: {
            ...isolated,
            DR_AGY_PATH: env.PATH,
            PATH: path + ":" + env.PATH,
            DR_AGY_PROFILE: temp,
            DR_AGY_ARGS: JSON.stringify(args),
          },
          timeout: 20000,
          encoding: "utf8",
        },
      ),
    );
  const original = manage("status");
  assert.equal(original.version, "1.0.3");
  assert.equal(original.canUpdate, true);
  assert.ok(!original.explicitOnly);
  if (layout === "repo") {
    const readme = join(original.configPath, "..", "plugins/diffreplay/README.md");
    const clean = readFileSync(readme);
    writeFileSync(readme, "edited locally");
    assert.equal(manage("update").changed, false);
    assert.equal(readFileSync(readme, "utf8"), "edited locally");
    writeFileSync(readme, clean);
  }
  const result = manage("update");
  assert.equal(result.version, pkg.version);
  assert.equal(result.nativeEnabled, false);
  assert.equal(result.changed, true);
  assert.ok(!result.explicitOnly);
  assert.equal(result.canUpdate, true);
  assert.equal(manage("update").changed, false);
  assert.equal(readFileSync(config, "utf8"), disabled);
  const [updated] = list().filter((item) => item.name === "diffreplay");
  assert.equal(updated.enabled, false);
  assert.deepEqual(updated.hooks, ["diffreplay"]);
  assert.deepEqual(updated.mcpServers, ["history"]);
  assert.deepEqual(updated.skills, ["diffreplay"]);
}

test("Antigravity validates both plugin layouts and their bundled read-only MCP servers", async (t) => {
  const previous = process.env.DIFFREPLAY_HOME;
  process.env.DIFFREPLAY_HOME = env.DIFFREPLAY_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_HOME;
    else process.env.DIFFREPLAY_HOME = previous;
  });
  const project = join(dir, "preview");
  mkdirSync(project);
  const { id } = await run(project, {
    op: "begin",
    platform: "cli",
    backend: "antigravity",
    agent: "fixture",
    session: "test",
    turn: "1",
  });
  writeFileSync(join(project, "preview.txt"), "preview\n");
  await run(project, { op: "end", id, paths: ["preview.txt"], status: "completed" });
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const folder of [plugin, root]) {
    const report = JSON.parse(
      execFileSync("agy", ["plugin", "validate", folder, "--strict", "--json"], {
        cwd,
        env: { ...process.env, ...env },
      }),
    );
    for (const key of ["hooks", "skills", "mcpServers"]) assert.equal(report.components[key], 1);
    const config = JSON.parse(readFileSync(join(folder, "mcp_config.json"), "utf8"));
    const { command, args } = config.mcpServers.history;
    const requests = [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {} } },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      { id: 3, method: "prompts/get", params: { name: "diffreplay" } },
      {
        id: 4,
        method: "tools/call",
        params: { name: "diffreplay_view", arguments: { turnId: id, path: "preview.txt" } },
      },
    ];
    const argv = args.map((arg) => arg.replace("${PLUGIN_ROOT}", () => folder));
    const output = execFileSync(command, argv, {
      input: requests.map((req) => JSON.stringify({ jsonrpc: "2.0", ...req }) + "\n").join(""),
      cwd: project,
      env: { ...env, PLUGIN_ROOT: folder },
      encoding: "utf8",
      timeout: 10000,
    });
    const [, list, prompt, view] = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).result);
    assert.deepEqual(list.tools.map((tool) => tool.name).sort(), [
      "diffreplay_audit",
      "diffreplay_search",
      "diffreplay_view",
    ]);
    assert.match(prompt.messages[0].content.text, /diffreplay_view/);
    assert.equal(view.structuredContent.diff.files[0].after, "preview\n");
  }
});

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
    else assert.deepEqual(JSON.parse(output), hookEventName === "Stop" ? { decision: "" } : {});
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
