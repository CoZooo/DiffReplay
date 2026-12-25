import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { parse as jsonc } from "jsonc-parser";

const dir = mkdtempSync(join(tmpdir(), "dt-managed-"));
const entry = fileURLToPath(new URL("../cli/index.mjs", import.meta.url));
// Bind only the disposable test process to the profile. Fail if the fixture
// does not resolve to that directory, before any setup action.
const env = { PATH: process.env.PATH, DIFFREPLAY_HOME: join(dir, "history") };
const stub = join(dir, "profile.cjs");
writeFileSync(
  stub,
  'const os=require("node:os");os.homedir=()=>' +
    JSON.stringify(dir) +
    ';require("node:module").syncBuiltinESMExports();',
);
const cli = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, ["--require", stub, entry, "--json", ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
      stdio: "pipe",
    }),
  );
const read = (path) => readFileSync(path, "utf8");

test("JSONC, YAML and Pi extensions preserve unrelated entries, comments and custom settings", () => {
  for (const [backend, path, key, initial, decode] of [
    [
      "opencode",
      ".config/opencode/opencode.jsonc",
      "plugins",
      '{\n// retained\n"plugins":["prior"],"extra":true,}',
      jsonc,
    ],
    ["pi", ".pi/agent/settings.json", "extensions", '{"extra":true}', JSON.parse],
    [
      "omp",
      ".omp/agent/config.yml",
      "extensions",
      "# retained\nextra: true\nextensions:\n  - prior\n",
      parse,
    ],
  ]) {
    const config = join(dir, path);
    mkdirSync(join(config, ".."), { recursive: true });
    writeFileSync(config, initial);
    assert.equal(cli("status", backend).active, false);
    assert.equal(cli("install", backend).active, true);
    assert.ok(cli("install", backend).managed);
    const entries = decode(read(config))[key];
    assert.equal(entries.length, backend === "pi" ? 1 : 2);
    assert.ok(entries.at(-1).includes("/plugins/"));
    assert.equal(cli("uninstall", backend).active, false);
    const result = decode(read(config));
    assert.ok(result.extra);
    assert.deepEqual(result[key], backend === "pi" ? [] : ["prior"]);
    if (backend !== "pi") assert.match(read(config), /retained/);
  }
});

test("managed CLI hooks accept standalone turns and leave hosted turns to the host", () => {
  const root = join(dir, "project");
  mkdirSync(root);
  const path = join(dir, ".claude/settings.json");
  assert.equal(cli("install", "claude").active, true);
  const hooks = JSON.parse(read(path)).hooks;
  const emit = (name, extra = {}) =>
    execFileSync("/bin/sh", ["-c", hooks[name][0].hooks[0].command], {
      cwd: root,
      env: { ...env, ...extra },
      input: JSON.stringify({ cwd: root, session_id: "abc", turn_id: "p1", prompt: "save" }),
    });
  emit("UserPromptSubmit", { DIFFREPLAY_PLATFORM: "paseo" });
  assert.equal(cli("history", "-p", root).turns.length, 0);
  emit("UserPromptSubmit");
  writeFileSync(join(root, "result"), "ok");
  emit("Stop");
  assert.equal(cli("history", "-p", root).turns[0].count, 1);
  assert.equal(cli("uninstall", "claude").active, false);
  assert.deepEqual(JSON.parse(read(path)).hooks, {});
});
