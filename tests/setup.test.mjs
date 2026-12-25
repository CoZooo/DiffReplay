import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { run } from "../plugins/hooks/bridge.mjs";

// Bind only these test modules' homedir import. Never open the real profile.
const base = mkdtempSync(join(tmpdir(), "diffreplay-settings-"));
process.env.DIFFREPLAY_HOME = join(base, "vault");
const bin = join(base, "bin");
mkdirSync(bin);
process.env.PATH = bin + ":" + process.env.PATH;
process.env.CODEX_HOME = join(base, ".codex");
function manager(exe, raw) {
  writeFileSync(
    join(bin, exe),
    "#!" +
      process.execPath +
      "\n" +
      "if(process.argv.slice(2).join(' ')!=='plugin list --json')process.exit(3)\n" +
      "process.stdout.write(" +
      JSON.stringify(raw) +
      ")\n",
    { mode: 0o700 },
  );
}
manager("codex", JSON.stringify({ installed: [], available: [] }));
manager("agy", "[]");
async function isolated(name, file) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const copy = source.replace(
    /import\s*\{\s*homedir\s*\}\s*from\s*["']node:os["'];/,
    "const homedir=()=>" + JSON.stringify(base) + ";",
  );
  assert.notEqual(source, copy);
  const path = join(base, name + ".mjs");
  writeFileSync(path, copy);
  return import(pathToFileURL(path).href);
}
const orca = await isolated("orca", "../plugins/orca/antigravity.mjs");
const paseo = await isolated("paseo", "../plugins/paseo/server/bridge.mjs");
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
test("one-click agy: existing foreign bundle retained, real managed commands run, Paseo fallback suppressed", async () => {
  const cwd = join(base, "workspace");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  const dir = join(base, ".gemini/config");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "hooks.json");
  const original = {
    "orca-status": { Stop: [{ type: "command", command: "other" }] },
  };
  writeFileSync(path, JSON.stringify(original));
  assert.equal((await orca.setup("antigravity", "status")).active, false);
  const active = await orca.setup("antigravity", "enable");
  assert.ok(active.active);
  await orca.setup("antigravity", "enable");
  const document = load(path);
  assert.deepEqual(document["orca-status"], original["orca-status"]);
  function emit(name, env = {}) {
    const event = document["diffreplay"][name][0];
    const command = event.hooks?.[0]?.command ?? event.command;
    return execFileSync("/bin/sh", ["-c", command], {
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf8",
      input: JSON.stringify({
        cwd,
        conversationId: "session",
        fullyIdle: true,
      }),
    });
  }
  emit("PreInvocation", { DIFFREPLAY_HOST_CAPTURE: "1" });
  assert.equal((await run(cwd, { op: "history" })).turns.length, 0);
  emit("PreInvocation");
  writeFileSync(join(cwd, "demo"), "demo");
  emit("Stop");
  assert.equal((await run(cwd, { op: "history" })).turns[0].count, 1);
  await orca.setup("antigravity", "disable");
  assert.deepEqual(load(path), original);
});
test("two hosts share one command set; disable only the requested owner", async () => {
  for (const [backend, location] of [
    ["claude", ".claude"],
    ["gemini", ".gemini"],
    ["qwen-code", ".qwen"],
    ["codex", ".codex"],
  ]) {
    const dir = join(base, location);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, backend === "codex" ? "hooks.json" : "settings.json");
    const original = {
      unrelated: 123,
      hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] },
    };
    writeFileSync(path, JSON.stringify(original));
    await orca.setup(backend, "enable");
    const first = load(path);
    assert.equal((await paseo.setup(backend, "status")).active, false);
    await paseo.setup(backend, "enable");
    assert.deepEqual(load(path), first);
    await orca.setup(backend, "disable");
    assert.equal((await paseo.setup(backend, "status")).active, true);
    await paseo.setup(backend, "disable");
    assert.deepEqual(load(path), original);
  }
});
test("invalid config, occupied bundle and manual changes fail closed", async () => {
  const path = join(base, ".gemini/config/hooks.json");
  for (const raw of ["not-json", JSON.stringify({ diffreplay: { Stop: [] } })]) {
    writeFileSync(path, raw);
    await assert.rejects(orca.setup("antigravity", "enable"));
    assert.equal(readFileSync(path, "utf8"), raw);
  }
  writeFileSync(path, "{}");
  await orca.setup("antigravity", "enable");
  const doc = load(path);
  doc["diffreplay"].Stop[0].command = "manually customized";
  writeFileSync(path, JSON.stringify(doc));
  await assert.rejects(orca.setup("antigravity", "disable"));
  assert.deepEqual(load(path), doc);
});

test("Codex plugin lists distinguish available, disabled, other marketplaces and unknown installs", async () => {
  const path = join(base, ".codex/hooks.json");
  const before = readFileSync(path, "utf8");
  const plugin = {
    pluginId: "diffreplay@cozooo",
    name: "diffreplay",
    version: "1.0.0",
    enabled: false,
    marketplaceName: "cozooo",
    installed: true,
    source: { path: "/dir" },
    marketplaceSource: { source: "/repo" },
  };
  const report = (installed, available = []) =>
    manager("codex", JSON.stringify({ installed, available }));
  report([{ ...plugin, name: "diffreplay-other", pluginId: "diffreplay-other@cozooo" }], [plugin]);
  assert.equal((await paseo.inspectNative("codex")).installed, false);
  report([plugin]);
  const off = await paseo.setup("codex", "enable");
  assert.ok(off.native && off.blocked && !off.nativeEnabled && !off.active);
  assert.equal(off.path, "/dir");
  assert.equal(off.marketplaceSource, "/repo");
  report([{ ...plugin, enabled: true }]);
  const on = await orca.setup("codex", "enable", "zh");
  assert.ok(on.nativeEnabled && on.verified && !on.managed && !on.active);
  assert.match(on.message, /插件已启用/);
  report([{ ...plugin, pluginId: "diffreplay@other", marketplaceName: "other" }]);
  assert.ok((await paseo.setup("codex", "enable")).conflict);
  manager("codex", "invalid output");
  const unknown = await paseo.setup("codex", "enable");
  assert.ok(unknown.unknown && unknown.blocked);
  assert.equal(readFileSync(path, "utf8"), before);
  report([]);
});

test("Concurrent owners recheck installation under a common lock and detach without removing native plugins", async () => {
  const path = join(base, ".gemini/config/hooks.json");
  const original = { unrelated: { Stop: [{ type: "command", command: "existing" }] } };
  // Use another isolated profile: the preceding corruption fixture intentionally
  // retains a manually changed configuration and mismatched marker.
  const settings = join(base, "secondary");
  process.env.DIFFREPLAY_HOME = settings;
  const second = await isolated("secondary", "../plugins/orca/antigravity.mjs");
  process.env.DIFFREPLAY_HOME = join(base, "vault");
  writeFileSync(path, JSON.stringify(original));
  manager("agy", "[]");
  await Promise.all([
    second.setup("antigravity", "enable"),
    second.setup("antigravity", "enable", "en", "cli"),
  ]);
  assert.equal(load(path).diffreplay.Stop.length, 1);
  const plugin = {
    name: "diffreplay",
    version: "1.0.0",
    enabled: true,
    hooks: ["diffreplay"],
    path: "/plugin",
  };
  manager("agy", JSON.stringify([plugin]));
  const shared = await second.withSetupLock("antigravity", (configure) =>
    configure("status", "en", "cli"),
  );
  assert.ok(shared.active && shared.managed && shared.shared && shared.nativeEnabled);
  const left = await second.setup("antigravity", "disable", "en", "cli");
  assert.ok(!left.active && left.managed && left.shared && left.native);
  const detached = await second.setup("antigravity", "disable");
  assert.ok(!detached.managed && detached.native);
  assert.deepEqual(load(path), original);
  assert.ok((await second.setup("antigravity", "enable")).blocked);
  assert.deepEqual(load(path), original);
  manager("agy", "[]");
});

test("Manual hook aliases and inline TOML are never overwritten; custom Codex homes are isolated", async () => {
  const profile = join(base, "custom-codex");
  mkdirSync(profile);
  process.env.CODEX_HOME = profile;
  const config = join(profile, "config.toml");
  const path = join(profile, "hooks.json");
  writeFileSync(config, '[[hooks.Stop]]\ncommand = "node /opt/tools/hook.mjs codex Stop"\n');
  const conflict = await orca.setup("codex", "status");
  assert.ok(conflict.manual && conflict.blocked);
  await assert.rejects(orca.setup("codex", "enable"));
  writeFileSync(config, '# command = "node /opt/tools/hook.mjs codex Stop"\n');
  const alias = JSON.stringify({
    hooks: { Stop: [{ hooks: [{ command: "node '/a b/hook.mjs' 'codex' Stop" }] }] },
  });
  writeFileSync(path, alias);
  await assert.rejects(paseo.setup("codex", "enable"));
  assert.equal(readFileSync(path, "utf8"), alias);
  writeFileSync(path, "{}");
  assert.ok((await paseo.setup("codex", "enable", "en", "cli")).active);
  const cmd = load(path).hooks.UserPromptSubmit[0].hooks[0].command;
  assert.match(cmd, /codex-[0-9a-f]{12}$/);
  const cwd = join(base, "custom-project");
  mkdirSync(cwd);
  execFileSync("/bin/sh", ["-c", cmd], {
    cwd,
    input: JSON.stringify({ cwd, session_id: "custom", turn_id: "1", prompt: "capture" }),
  });
  assert.equal((await run(cwd, { op: "history" })).turns.length, 1);
  process.env.CODEX_HOME = join(base, ".codex");
  assert.equal((await paseo.setup("codex", "status", "en", "cli")).managed, false);
});
