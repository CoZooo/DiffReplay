import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../cli/index.mjs", import.meta.url));

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "replay agy "));
  const env = {
    PATH: base + ":" + process.env.PATH,
    DIFFREPLAY_HOME: join(base, "vault"),
    FIXTURE: base,
  };
  const preload = join(base, "homedir.cjs");
  writeFileSync(
    preload,
    'require("node:os").homedir=()=>process.env.FIXTURE;require("node:module").syncBuiltinESMExports();',
  );
  const config = join(base, ".gemini/config");
  mkdirSync(config, { recursive: true });
  const bundled = join(base, "plugins/antigravity");
  const installed = join(config, "plugins/diffreplay");
  cpSync(fileURLToPath(new URL("../plugins/antigravity", import.meta.url)), bundled, {
    recursive: true,
  });
  for (const rel of [
    "cli/agy.mjs",
    "cli/agy-releases.mjs",
    "cli/versions.mjs",
    "plugins/orca/antigravity.mjs",
  ])
    cpSync(fileURLToPath(new URL("../" + rel, import.meta.url)), join(base, rel));
  const version = (value) => {
    const manifest = join(bundled, "plugin.json");
    writeFileSync(
      manifest,
      JSON.stringify({ ...JSON.parse(readFileSync(manifest)), version: value }),
    );
  };
  const file = join(config, "hooks.json");
  const state = join(base, "state.json");
  const set = (rows) => writeFileSync(state, JSON.stringify(rows));
  set([]);
  writeFileSync(
    join(base, "agy"),
    "#!" +
      process.execPath +
      "\n" +
      `
const fs=require("fs"),path=require("path");
const data=path.join(process.env.FIXTURE,"state.json");
const rows=JSON.parse(fs.readFileSync(data));
const [plugin,action,arg]=process.argv.slice(2);
if (plugin!=="plugin")process.exit(1);
if (action==="list" && arg==="--json"){console.log(JSON.stringify(rows));process.exit(0)}
fs.appendFileSync(path.join(process.env.FIXTURE,"commands"),action+"\\n");
if(action==="install"){
 const required=["scripts/hook.mjs","mcp_config.json","scripts/mcp.mjs","skills/diffreplay/SKILL.md"];
 if(!required.every(name=>fs.existsSync(path.join(arg,name))))process.exit(3);
 if(fs.existsSync(path.join(process.env.FIXTURE,"fail")))process.exit(4);
 const dest=path.join(process.env.FIXTURE,".gemini/config/plugins/diffreplay");
 fs.cpSync(arg,dest,{recursive:true});
 const version=JSON.parse(fs.readFileSync(path.join(dest,"plugin.json"))).version;
 rows.splice(0,rows.length,{name:"diffreplay",enabled:rows[0]?.enabled??true,hooks:["diffreplay"],version,path:dest,source:"antigravity"});
 if(version==="1.2.0"&&fs.existsSync(path.join(process.env.FIXTURE,"interrupt"))){
   fs.writeFileSync(data,JSON.stringify(rows));
   process.exit(6);
 }
} else if(arg!=="diffreplay"||rows.length!==1)process.exit(2);
else if(action==="uninstall")rows.length=0;
else if(action==="disable" || action==="enable")rows[0].enabled=action==="enable";
else process.exit(5);
fs.writeFileSync(data,JSON.stringify(rows));
`,
    { mode: 0o755 },
  );
  async function cli(action) {
    const { stdout } = await exec(
      process.execPath,
      ["--require", preload, entry, action, "antigravity", "--json"],
      { env, cwd: base },
    );
    return JSON.parse(stdout);
  }
  async function manage(action) {
    const { stdout } = await exec(
      process.execPath,
      [
        "--require",
        preload,
        "--input-type=module",
        "-e",
        'import {manageAgy} from "./cli/agy.mjs";console.log(JSON.stringify(await manageAgy(process.argv[1],"en")))',
        action,
      ],
      { env, cwd: base },
    );
    return JSON.parse(stdout);
  }
  return {
    base,
    bundled,
    cli,
    installed,
    manage,
    version,
    file,
    env,
    set,
    commands: () =>
      existsSync(join(base, "commands"))
        ? readFileSync(join(base, "commands"), "utf8").trim().split("\n")
        : [],
  };
}
test("an agy refresh preserves disabled state, skips downgrades and serializes concurrent retries", async () => {
  const { manage, version, commands, file } = fixture();
  version("1.1.0");
  assert.equal((await manage("enable")).canUpdate, true);
  await manage("disable");
  version("1.2.0");
  const updates = await Promise.all([manage("update"), manage("update")]);
  assert.equal(updates.filter((row) => row.changed).length, 1);
  assert.ok(
    updates.every(
      (row) => row.version === "1.2.0" && row.canUpdate && !row.nativeEnabled && !row.explicitOnly,
    ),
  );
  version("1.1.0");
  assert.equal((await manage("update")).changed, false);
  assert.deepEqual(commands(), ["install", "disable", "install"]);
  assert.equal(existsSync(file), false);
});
test("agy update refuses lookalikes, foreign sources, local edits and user hooks", async () => {
  const { manage, version, commands, set, installed, file } = fixture();
  version("1.1.0");
  await manage("enable");
  version("1.2.0");
  const row = {
    name: "diffreplay",
    enabled: true,
    hooks: ["diffreplay"],
    version: "1.1.0",
    path: installed,
  };
  for (const source of [undefined, "other"]) {
    set([{ ...row, source }]);
    assert.equal((await manage("update")).canUpdate, false);
  }
  set([{ ...row, source: "antigravity" }]);
  writeFileSync(
    file,
    JSON.stringify({ other: { Stop: [{ command: "node /tmp/hook.mjs antigravity Stop" }] } }),
  );
  assert.equal((await manage("update")).changed, false);
  writeFileSync(file, "{}");
  writeFileSync(join(installed, "scripts/hook.mjs"), "user changes");
  assert.equal((await manage("update")).canUpdate, false);
  assert.deepEqual(commands(), ["install"]);
  const external = fixture();
  external.version("1.1.0");
  cpSync(external.bundled, external.installed, { recursive: true });
  external.set([{ ...row, source: "antigravity", path: external.installed }]);
  external.version("1.2.0");
  const report = await external.manage("update");
  assert.equal(report.canUpdate, false);
  assert.equal(report.changed, false);
  assert.deepEqual(external.commands(), []);
});
test("agy update restores the original plugin if native install fails after replacement", async () => {
  const { manage, version, base, installed, commands } = fixture();
  version("1.1.0");
  await manage("enable");
  version("1.2.0");
  const original = readFileSync(join(installed, "plugin.json"), "utf8");
  writeFileSync(join(base, "interrupt"), "");
  await assert.rejects(manage("update"), /previous plugin is still installed/);
  const status = await manage("status");
  assert.equal(status.version, "1.1.0");
  assert.equal(status.canUpdate, true);
  assert.equal(status.nativeEnabled, true);
  assert.equal(readFileSync(join(installed, "plugin.json"), "utf8"), original);
  assert.deepEqual(commands(), ["install", "install", "install"]);
});
test("two CLI installs create one agy plugin, with no duplicate user hooks", async () => {
  const { cli, commands, file } = fixture();
  const both = await Promise.all([cli("install"), cli("install")]);
  assert.ok(both.every((row) => row.native && row.active && row.canUninstall));
  assert.deepEqual(commands(), ["install"]);
  assert.equal(existsSync(file), false);
  assert.equal((await cli("disable")).nativeEnabled, false);
  assert.equal((await cli("enable")).nativeEnabled, true);
  assert.equal((await cli("uninstall")).native, false);
  assert.deepEqual(commands(), ["install", "disable", "enable", "uninstall"]);
});
test("recognize independently installed plugins, block collisions and preserve manual hooks", async () => {
  const { cli, commands, set, file } = fixture();
  set([{ name: "diffreplay", enabled: true, hooks: ["diffreplay"] }]);
  assert.equal((await cli("install")).canDisable, true);
  assert.deepEqual(commands(), []);
  set([{ name: "diffreplay", enabled: true, hooks: ["foreign"] }]);
  assert.equal((await cli("uninstall")).canUninstall, false);
  set([]);
  const original =
    '{"user":{"PreInvocation":[{"command":"node /tmp/hook.mjs antigravity PreInvocation"}]}}';
  writeFileSync(file, original);
  assert.equal((await cli("install")).blocked, true);
  assert.deepEqual(commands(), []);
  assert.equal(readFileSync(file, "utf8"), original);
});
test("managed agy migration is explicit and only removes its own hooks after verification", async () => {
  const { base, cli, file, env } = fixture();
  const record = join(env.DIFFREPLAY_HOME, "companions");
  mkdirSync(record, { recursive: true });
  const fragment = { diffreplay: { Stop: [{ command: "node /tmp/hook.mjs antigravity Stop" }] } };
  const foreign = { unrelated: { Stop: [{ command: "echo done" }] } };
  writeFileSync(file, JSON.stringify({ ...fragment, ...foreign }));
  writeFileSync(join(record, "antigravity.json"), JSON.stringify({ hosts: ["cli"], fragment }));
  assert.equal((await cli("install")).canMigrate, true);
  assert.equal((await cli("migrate")).nativeEnabled, true);
  assert.deepEqual(JSON.parse(readFileSync(file)), foreign);
  assert.equal((await cli("status")).hookActive, false);
  const failed = fixture();
  mkdirSync(join(failed.env.DIFFREPLAY_HOME, "companions"), { recursive: true });
  writeFileSync(
    join(failed.env.DIFFREPLAY_HOME, "companions/antigravity.json"),
    JSON.stringify({ hosts: ["cli"], fragment }),
  );
  writeFileSync(failed.file, JSON.stringify(fragment));
  writeFileSync(join(failed.base, "fail"), "");
  await assert.rejects(failed.cli("migrate"));
  assert.deepEqual(JSON.parse(readFileSync(failed.file)), fragment);
});
