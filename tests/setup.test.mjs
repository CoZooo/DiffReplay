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
    const path = join(
      dir,
      backend === "codex" ? "hooks.json" : "settings.json",
    );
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
  for (const raw of [
    "not-json",
    JSON.stringify({ "diffreplay": { Stop: [] } }),
  ]) {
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
