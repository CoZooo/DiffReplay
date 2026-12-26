import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../cli/index.mjs", import.meta.url));
const adapter = new URL("../cli/codex.mjs", import.meta.url);
const current = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
const controller = fileURLToPath(new URL("../plugins/orca/antigravity.mjs", import.meta.url));
const paseo = fileURLToPath(new URL("../plugins/paseo/server/bridge.mjs", import.meta.url));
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
    if(method==="plugin/installed"){
      if(data.legacy)return out({id,error:{code:-32601,message:"Unknown method"}});
      const marketplaces=data.installed.map(({marketplaceName:name,pluginId,version,marketplaceSource,...plugin})=>({
        name,plugins:[{...plugin,id:pluginId,localVersion:data.catalog||version}]
      }));
      out({id,result:{marketplaces,marketplaceLoadErrors:data.errors||[]}});
    }
    if(method==="hooks/list")out({id,result:{data:[{errors:[],hooks:
      ["preToolUse","postToolUse","userPromptSubmit","stop","interrupt","subagentStart","subagentStop"].map(eventName=>({
        source:"plugin",pluginId:"diffreplay@cozooo",eventName,enabled:true,trustStatus:data.trust,command:'node ".../hook.mjs" codex Event --native'
      }))}]}})
  });
}else if(group==="plugin" && what==="list"){
  if(!data.legacy&&verb!=="--marketplace")process.exit(2);
  out({installed:data.installed});
}
else if(what==="marketplace" && verb==="list")out({marketplaces:data.markets});
else if(what==="marketplace" && verb==="add"){
  data.markets.push({root,name:"cozooo",marketplaceSource:{source:root,sourceType:"local"}});
  save();out({marketplaceName:"cozooo",installedRoot:root});
}else if(what==="add"){
  const m=data.markets[0];
  data.adds++;
  if(data.failUpdate)process.exit(1);
  const version=data.catalog||"1.0.0";
  data.installed=[{pluginId:verb,name:"diffreplay",enabled:true,installed:true,version,marketplaceName:"cozooo",
    source:{path:path.join(m.root,"plugins/codex")},marketplaceSource:m.marketplaceSource}];
  const cache=path.join(process.env.CODEX_HOME,"plugins/cache/cozooo/diffreplay");
  if(fs.existsSync(cache))fs.renameSync(cache,cache+"-previous-"+data.adds);
  const folder=path.join(cache,version,".codex-plugin");
  fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,"plugin.json"),JSON.stringify({name:"diffreplay",version}));
  save();out({pluginId:verb,version});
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
  const cli = async (cmd, lang = "en") =>
    JSON.parse(
      (
        await exec(process.execPath, [entry, "--json", "--lang", lang, cmd, "codex"], {
          env,
          cwd: dir,
        })
      ).stdout,
    );
  const setup = (owner) =>
    exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import {setup} from "' +
          (owner === "paseo" ? paseo : controller) +
          '"; await setup("codex","enable","en","' +
          owner +
          '");',
      ],
      { env, cwd: dir },
    );
  const update = async () => {
    const { stdout } = await exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { manageCodex } from "${adapter.href}"; console.log(JSON.stringify(await manageCodex("update", "en")))`,
      ],
      { env, cwd: dir },
    );
    return JSON.parse(stdout);
  };
  return { env, dir, cli, setup, read, write, update };
}

test("Codex updates the installed cache even after npm refreshed the marketplace", async () => {
  const { cli, read, write, update } = fixture();
  assert.equal((await update()).native, false);
  await cli("install");
  write({ ...read(), catalog: current, failUpdate: true });
  const before = await cli("status");
  assert.equal(before.version, "1.0.0");
  assert.ok(before.canUpdate);
  const failed = await update();
  assert.ok(failed.failed && !failed.changed && failed.canUpdate);
  assert.equal(failed.version, "1.0.0");
  write({ ...read(), failUpdate: false });
  const after = await update();
  assert.ok(after.changed && after.canUpdate && after.canUninstall && !after.trusted);
  assert.match(after.message, /\/hooks/);
  assert.equal(after.version, current);
  assert.equal((await update()).changed, false);
  assert.equal(read().adds, 2);
  assert.equal(read().removes, 0);
});

test("Codex updates skip disabled, externally installed and unverified plugins", async () => {
  const external = fixture([official]);
  assert.equal((await external.update()).canUpdate, false);
  assert.equal(external.read().adds, 0);
  const { cli, read, write, update, env } = fixture();
  await cli("install");
  const state = { ...read(), catalog: current };
  write({ ...state, installed: [{ ...state.installed[0], enabled: false }] });
  assert.equal((await update()).canUpdate, false);
  assert.equal(read().installed[0].enabled, false);
  write(state);
  const folder = join(env.DIFFREPLAY_HOME, "companions");
  const receipt = readdirSync(folder).find((file) => file.startsWith("codex-native-"));
  writeFileSync(join(folder, receipt), "{}");
  assert.equal((await update()).canUpdate, false);
  assert.equal(read().adds, 1);
  assert.equal(read().removes, 0);
});

test("Codex never replaces an installed plugin with an older CLI copy", async () => {
  const { cli, read, write, update } = fixture();
  write({ ...read(), catalog: "999.0.0" });
  await cli("install");
  write({ ...read(), catalog: current });
  const result = await update();
  assert.equal(result.version, "999.0.0");
  assert.equal(result.changed, false);
  assert.equal(read().adds, 1);
});

test("Codex: an unavailable catalog does not hide locally managed hooks", async () => {
  const { setup, read, write, cli, dir } = fixture();
  await setup("orca");
  const hooks = join(dir, "hooks.json");
  const saved = readFileSync(hooks, "utf8");
  for (const [lang, message] of [
    ["zh", "Codex 插件未安装"],
    ["en", "Codex plugin not installed"],
  ]) {
    const status = await cli("status", lang);
    assert.equal(status.message, message);
    assert.equal(status.shared, true);
    assert.equal(status.unknown, false);
    assert.equal(status.canEnable, true);
    assert.equal(status.configPath, hooks);
  }
  write({ ...read(), errors: [{ message: "internal details" }] });
  const blocked = await cli("install", "zh");
  assert.ok(blocked.unknown && blocked.blocked && !blocked.changed);
  assert.match(blocked.message, /Codex.*插件列表/);
  assert.doesNotMatch(blocked.message, /Orca|hooks.json|internal details/);
  assert.equal(read().adds, 0);
  assert.equal(readFileSync(hooks, "utf8"), saved);
});

test("Codex: terminal plugin installs once alongside Paseo and leaves its hooks enabled", async () => {
  const { setup, read, write, cli, dir, env } = fixture();
  await setup("paseo");
  const records = join(env.DIFFREPLAY_HOME, "companions");
  const marker = readdirSync(records).find((name) => /^codex-[0-9a-f]+\.json$/.test(name));
  assert.ok(marker);
  const snapshot = () => [join(dir, "hooks.json"), join(records, marker)].map((path) =>
    readFileSync(path, "utf8"),
  );
  const before = snapshot();
  const status = await cli("status", "zh");
  assert.equal(status.message, "Codex 插件未安装");
  assert.ok(status.canEnable && !status.blocked && !status.canMigrate);
  const installs = await Promise.all([cli("install", "zh"), cli("install", "en")]);
  assert.equal(installs.filter((r) => r.changed).length, 1);
  assert.ok(installs.every((r) => r.native && r.shared && !r.trusted && !r.hookActive));
  assert.match(installs[0].message, /信任/);
  assert.equal(read().adds, 1);
  assert.deepEqual(snapshot(), before);
  write({ ...read(), trust: "trusted" });
  const trusted = await cli("status", "zh");
  assert.ok(trusted.trusted && trusted.canUninstall);
  assert.doesNotMatch(trusted.message, /只启用|冲突|hooks.json/);
  const settings = async () =>
    JSON.parse(
      (
        await exec(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            'import {setup} from "' +
              paseo +
              '"; console.log(JSON.stringify(await setup("codex","status","zh")))',
          ],
          { env, cwd: dir },
        )
      ).stdout,
    );
  const during = await settings();
  assert.ok(during.active && during.managed && during.native);
  assert.equal(during.message, "已启用");
  assert.equal((await cli("uninstall")).native, false);
  assert.ok((await settings()).active);
  assert.deepEqual(snapshot(), before);
});

test("Codex: disabled installs are detected on local and legacy interfaces", async () => {
  const { cli, read, write } = fixture([{ ...official, enabled: false }]);
  for (const legacy of [false, true]) {
    write({ ...read(), legacy });
    const status = await cli("install");
    assert.ok(status.native && !status.nativeEnabled && status.blocked);
    assert.equal(status.version, "1.0.0");
    assert.equal(read().adds, 0);
  }
});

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
  const { cli, read } = fixture(
    [official],
    [{ name: "cozooo", marketplaceSource: official.marketplaceSource }],
  );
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
