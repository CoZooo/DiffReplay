import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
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
 if(rows.length || !fs.existsSync(path.join(arg,"scripts/hook.mjs")))process.exit(3);
 if(fs.existsSync(path.join(process.env.FIXTURE,"fail")))process.exit(4);
 rows.push({name:"diffreplay",enabled:true,hooks:["diffreplay"],version:"1.0.0"});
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
  return {
    base,
    cli,
    file,
    env,
    set,
    commands: () =>
      existsSync(join(base, "commands"))
        ? readFileSync(join(base, "commands"), "utf8").trim().split("\n")
        : [],
  };
}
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
