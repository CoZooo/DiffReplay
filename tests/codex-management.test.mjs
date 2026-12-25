import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../cli/index.mjs", import.meta.url));
const controller = fileURLToPath(new URL("../plugins/orca/antigravity.mjs", import.meta.url));
const pluginId = "diffreplay@cozooo";
const official = {
  pluginId,
  marketplaceName: "cozooo",
  name: "diffreplay",
  installed: true,
  enabled: true,
  version: "1.0.0",
  marketplaceSource: { sourceType: "git", source: "https://github.com/CoZooo/DiffReplay.git" },
  source: { source: "local", path: "/tmp/market/plugins/codex" },
};

// Exercise the real CLI, installer, config lock and ownership records. Keep
// both Codex's command API and its app-server protocol local and offline.
const mock = `
const fs=require("node:fs");
const path=require("node:path");
const file=path.join(process.env.CODEX_HOME,"fixture.json");
const save=()=>fs.writeFileSync(file,JSON.stringify(data));
const data=JSON.parse(fs.readFileSync(file));
const out=value=>console.log(JSON.stringify(value));
const [group,what,verb,root]=process.argv.slice(2);
if(group==="app-server"){
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const {id,method}=JSON.parse(line);
    if(method==="initialize")out({id,result:{}});
    if(method==="hooks/list")out({id,result:{data:[{errors:[],hooks:
      ["preToolUse","postToolUse","userPromptSubmit","stop","interrupt","subagentStart","subagentStop"].map(eventName=>({
        source:"plugin",pluginId:"diffreplay@cozooo",eventName,enabled:true,trustStatus:data.trust,command:'node ".../hook.mjs" codex Event --native'
      }))}]}})
  });
}else if(group==="plugin" && what==="list")out({installed:data.installed});
else if(what==="marketplace" && verb==="list")out({marketplaces:data.markets});
else if(what==="marketplace" && verb==="add"){
  data.markets.push({root,name:"cozooo",marketplaceSource:{source:root,sourceType:"local"}});
  save();out({marketplaceName:"cozooo",installedRoot:root});
}else if(what==="add"){
  const m=data.markets[0];
  data.adds++;
  data.installed=[{pluginId:verb,name:"diffreplay",enabled:true,installed:true,version:"1.0.0",marketplaceName:"cozooo",
    source:{path:path.join(m.root,"plugins/codex")},marketplaceSource:m.marketplaceSource}];
  const cache=path.join(process.env.CODEX_HOME,"plugins/cache/cozooo/diffreplay/1.0.0/.codex-plugin");
  fs.mkdirSync(cache,{recursive:true});fs.writeFileSync(path.join(cache,"plugin.json"),"{}");
  save();out({pluginId:verb});
}else if(what==="remove"){
  data.removes++;data.installed=[];save();out({pluginId:verb});
}else process.exit(1);
`;

function fixture(installed = [], markets = []) {
  const dir = mkdtempSync(join(tmpdir(), "codex-cli-installer-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), "#!" + process.execPath + "\n" + mock, { mode: 0o700 });
  const env = {
    PATH: bin + ":" + process.env.PATH,
    CODEX_HOME: dir,
    DIFFREPLAY_HOME: join(dir, "vault"),
  };
  const file = join(dir, "fixture.json");
  const read = () => JSON.parse(readFileSync(file));
  const write = (data) => writeFileSync(file, JSON.stringify(data));
  write({ adds: 0, removes: 0, trust: "untrusted", installed, markets });
  const cli = async (cmd) =>
    JSON.parse(
      (await exec(process.execPath, [entry, "--json", cmd, "codex"], { env, cwd: dir })).stdout,
    );
  const setup = (owner) =>
    exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import {setup} from "' +
          controller +
          '"; await setup("codex","enable","en","' +
          owner +
          '");',
      ],
      { env, cwd: dir },
    );
  return { env, dir, cli, setup, read, write };
}

test("Codex: two concurrent CLI installs register one native plugin and never trust its hooks", async () => {
  const { cli, read } = fixture();
  for (const record of await Promise.all([cli("install"), cli("install")])) {
    assert.equal(record.native, true);
    assert.equal(record.trusted, false);
    assert.equal(record.active, false);
    assert.equal(record.canUninstall, true);
    assert.match(record.message, /\/hooks/);
  }
  assert.equal(read().adds, 1);
  assert.equal((await cli("uninstall")).native, false);
  assert.equal(read().removes, 1);
});

test("Codex: leave unrelated marketplaces and local installs alone, recognize only exact GitHub source", async () => {
  for (const entry of [
    { ...official, marketplaceSource: { source: "https://github.com/CoZooo/DiffReplay-copy.git" } },
    { ...official, pluginId: "diffreplay@another", marketplaceName: "another" },
    { ...official, marketplaceSource: { sourceType: "local", source: "/tmp/foreign" } },
  ]) {
    const { cli, read } = fixture([entry]);
    assert.equal((await cli("install")).canUninstall, false);
    assert.equal((await cli("uninstall")).native, true);
    assert.equal(read().adds + read().removes, 0);
  }
  const other = fixture(
    [],
    [{ name: "cozooo", root: "/tmp/foreign", marketplaceSource: { sourceType: "local" } }],
  );
  await assert.rejects(other.cli("install"));
  assert.equal(other.read().adds, 0);
  const { cli, read } = fixture([official]);
  assert.equal((await cli("status")).canUninstall, true);
  assert.equal((await cli("uninstall")).native, false);
  assert.equal(read().removes, 1);
});

test("Codex: preserve CLI hooks until explicit migration and actual plugin trust; leave another host enabled", async () => {
  const { cli, setup, dir, read, write } = fixture();
  await setup("cli");
  await setup("orca");
  const hooks = join(dir, "hooks.json");
  const contents = readFileSync(hooks, "utf8");
  assert.equal((await cli("install")).canMigrate, true);
  assert.equal(read().adds, 0);
  const waiting = await cli("migrate");
  assert.equal(waiting.native, true);
  assert.equal(waiting.canMigrate, true);
  assert.equal(waiting.trusted, false);
  assert.equal(readFileSync(hooks, "utf8"), contents);
  write({ ...read(), trust: "trusted" });
  const ready = await cli("migrate");
  assert.equal(ready.canMigrate, false);
  assert.equal(ready.trusted, true);
  assert.equal(readFileSync(hooks, "utf8"), contents);
  assert.equal(read().adds, 1);
});

test("Codex: migration removes only the CLI-owned registration after review", async () => {
  const { cli, setup, dir, read, write } = fixture();
  const hooks = join(dir, "hooks.json");
  const existing = {
    hooks: { Stop: [{ hooks: [{ type: "command", command: "fixture --keep" }] }] },
  };
  writeFileSync(hooks, JSON.stringify(existing));
  await setup("cli");
  const waiting = await cli("migrate");
  assert.equal(waiting.canMigrate, true);
  assert.equal(waiting.hookActive, true);
  write({ ...read(), trust: "trusted" });
  const ready = await cli("migrate");
  assert.equal(ready.canMigrate, false);
  assert.equal(ready.hookActive, false);
  assert.equal(ready.active, true);
  assert.deepEqual(JSON.parse(readFileSync(hooks, "utf8")), existing);
});
