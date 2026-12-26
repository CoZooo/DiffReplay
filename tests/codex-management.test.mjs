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
    if(method==="hooks/list"){
      const hooks = data.installed.filter(plugin=>plugin.enabled).flatMap(plugin=>{
        const file=path.join(process.env.CODEX_HOME,"plugins/cache/cozooo/diffreplay",plugin.version,"scripts/hook.mjs");
        return ["preToolUse","postToolUse","userPromptSubmit","stop","interrupt","subagentStart","subagentStop"]
          .filter(eventName=>eventName!==data.omit).map(eventName=>({
            source:"plugin",pluginId:plugin.pluginId,eventName,enabled:true,trustStatus:data.trust,
            command:'node "' + file + '" codex ' + eventName[0].toUpperCase()+eventName.slice(1) + ' --native'
          }))
      })
      out({id,result:{data:[{errors:[],hooks}]}})
    }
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
  const setup = async (owner, action = "enable") => {
    const { stdout } = await exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {setup} from "${owner === "paseo" ? paseo : controller}";
        console.log(JSON.stringify(await setup("codex",process.argv[1],"en",process.argv[2])))`,
        action,
        owner,
      ],
      { env, cwd: dir },
    );
    return JSON.parse(stdout);
  };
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

async function duplicateRegistration({ version = current, cliOwner = false } = {}) {
  const { env, dir, cli, setup, read, write } = fixture();
  const profile = join(dir, "profile.cjs");
  writeFileSync(
    profile,
    'require("node:os").homedir=()=>process.env.CODEX_HOME;require("node:module").syncBuiltinESMExports()',
  );
  env.NODE_OPTIONS = "--require=" + JSON.stringify(profile);
  const stub = (name, source) =>
    writeFileSync(join(dir, "bin", name), "#!" + process.execPath + "\n" + source, { mode: 0o700 });
  stub("agy", 'console.log("[]")');
  stub(
    "npm",
    `if(process.argv[2]!=="view")process.exit(3);console.log(JSON.stringify([${JSON.stringify(current)}]))`,
  );
  const hooks = join(dir, "hooks.json");
  const original = { hooks: { Stop: [{ hooks: [{ type: "command", command: "third-party" }] }] } };
  writeFileSync(hooks, JSON.stringify(original));
  await setup("paseo");
  await setup("orca");
  if (cliOwner) await setup("cli");
  const records = join(env.DIFFREPLAY_HOME, "companions");
  const marker = join(records, readdirSync(records).find((name) => /^codex-[0-9a-f]+\.json$/.test(name)));
  const snapshot = () => [hooks, marker].map((path) => readFileSync(path, "utf8"));
  // 先模拟插件尚未加载完钩子，再让完整注册和旧版用户钩子同时可见。
  write({ ...read(), catalog: version, omit: "postToolUse" });
  await cli(cliOwner ? "migrate" : "install");
  write({ ...read(), catalog: current, omit: undefined, trust: cliOwner ? "untrusted" : "trusted" });
  assert.equal(JSON.parse(snapshot()[0]).hooks.Stop.length, 2);
  const invoke = async (...args) => {
    const { stdout } = await exec(process.execPath, [entry, ...args, "--json"], { env, cwd: dir });
    return JSON.parse(stdout);
  };
  const updateCli = async (...args) =>
    (await invoke("update", ...args)).items.find((item) => item.id === "codex");
  const assertMerged = () => {
    const [doc, record] = snapshot().map((raw) => JSON.parse(raw));
    assert.deepEqual(doc, original);
    assert.deepEqual(record.hosts, ["orca", "paseo"]);
    assert.equal(record.usePlugin, true);
  };
  return { hooks, snapshot, read, write, invoke, updateCli, assertMerged };
}

for (const target of [[], ["codex"]]) {
  test(`Codex: update ${target[0] ?? "all"} repairs same-version hooks once; --check stays read-only`, async () => {
    const { snapshot, read, updateCli, assertMerged } = await duplicateRegistration();
    const before = snapshot();
    const check = await updateCli(...target, "--check");
    assert.equal(check.state, "current");
    assert.equal(check.canUpdate, false);
    assert.equal(check.hookStatus, "duplicate");
    assert.deepEqual(snapshot(), before);
    const result = await updateCli(...target);
    assert.equal(result.hookStatus, "merged");
    assert.equal(result.state, "current");
    assert.equal(result.version, current);
    assert.equal(result.canUpdate, false);
    assert.equal(result.previousVersion, undefined);
    assertMerged();
    const after = snapshot();
    const repeated = await updateCli(...target);
    assert.equal(repeated.state, "current");
    assert.ok(!["duplicate", "merged"].includes(repeated.hookStatus));
    assert.deepEqual(snapshot(), after);
    assert.equal(read().adds, 1);
    assert.equal(read().removes, 0);
  });
}

test("Codex: updating only the CLI or another backend leaves duplicate hooks alone", async () => {
  const { invoke, snapshot, read, updateCli } = await duplicateRegistration();
  const before = snapshot();
  assert.equal(await updateCli("cli"), undefined);
  assert.deepEqual(snapshot(), before);
  assert.equal((await invoke("install", "pi")).active, true);
  assert.equal(await updateCli("pi"), undefined);
  assert.deepEqual(snapshot(), before);
  assert.equal(read().adds, 1);
});

test("Codex: an upgrade reports both the new version and the hook merge", async () => {
  const { snapshot, read, updateCli, assertMerged } = await duplicateRegistration({ version: "1.0.0" });
  const before = snapshot();
  const check = await updateCli("codex", "--check");
  assert.equal(check.state, "available");
  assert.equal(check.canUpdate, true);
  assert.equal(check.hookStatus, "duplicate");
  assert.deepEqual(snapshot(), before);
  const result = await updateCli("codex");
  assert.equal(result.state, "updated");
  assert.equal(result.hookStatus, "merged");
  assert.equal(result.previousVersion, "1.0.0");
  assert.equal(result.version, current);
  assertMerged();
  assert.equal(read().adds, 2);
});

test("Codex: updates skip untrusted CLI migrations, incomplete plugins and user edits", async () => {
  const pending = await duplicateRegistration({ cliOwner: true });
  const previous = pending.snapshot();
  const untrusted = await pending.updateCli();
  assert.equal(untrusted.hookStatus, "untrusted");
  assert.match(untrusted.message, /\/hooks/);
  assert.deepEqual(pending.snapshot(), previous);
  const { hooks, snapshot, read, write, updateCli } = await duplicateRegistration();
  write({ ...read(), omit: "preToolUse" });
  const before = snapshot();
  const incomplete = await updateCli();
  assert.equal(incomplete.hookStatus, "incomplete");
  assert.match(incomplete.message, /\/hooks/);
  assert.deepEqual(snapshot(), before);
  write({ ...read(), omit: undefined });
  const doc = JSON.parse(before[0]);
  doc.hooks.PreToolUse[0].hooks[0].command += " --custom";
  writeFileSync(hooks, JSON.stringify(doc));
  const edited = snapshot();
  assert.notEqual((await updateCli()).hookStatus, "merged");
  assert.deepEqual(snapshot(), edited);
  assert.equal(read().adds, 1);
});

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

test("Codex: one native registration serves both hosts and restores only remaining owners", async () => {
  const { setup, read, write, cli, dir, env, update } = fixture();
  const hooks = join(dir, "hooks.json");
  const other = { hooks: [{ type: "command", command: "other-tool" }] };
  const original = { extra: true, hooks: { PreToolUse: [other] } };
  writeFileSync(hooks, JSON.stringify(original));
  const toml = join(dir, "config.toml");
  const config = '[hooks.state."test-hook"]\ntrusted_hash = "untouched"\n';
  writeFileSync(toml, config);
  await setup("paseo");
  await setup("orca");
  const records = join(env.DIFFREPLAY_HOME, "companions");
  const marker = readdirSync(records).find((name) => /^codex-[0-9a-f]+\.json$/.test(name));
  assert.ok(marker);
  const owners = () => JSON.parse(readFileSync(join(records, marker))).hosts;
  const before = JSON.parse(readFileSync(hooks));
  assert.equal(before.hooks.PreToolUse.length, 2);
  const status = await cli("status", "zh");
  assert.equal(status.message, "Codex 插件未安装");
  assert.ok(status.canEnable && !status.blocked && !status.canMigrate);
  const installs = await Promise.all([cli("install", "zh"), cli("install", "en")]);
  assert.equal(installs.filter((r) => r.changed).length, 1);
  assert.ok(installs.every((r) => r.native && r.shared && !r.trusted && !r.hookActive));
  assert.match(installs[0].message, /信任/);
  assert.equal(read().adds, 1);
  assert.deepEqual(JSON.parse(readFileSync(hooks)), original);
  assert.deepEqual(owners(), ["orca", "paseo"]);
  assert.equal(readFileSync(toml, "utf8"), config);
  write({ ...read(), trust: "trusted" });
  const trusted = await cli("status", "zh");
  assert.ok(trusted.trusted && trusted.canUninstall);
  assert.doesNotMatch(trusted.message, /只启用|冲突|hooks.json/);
  const during = await setup("paseo", "status");
  assert.ok(during.active && during.managed && during.native);
  assert.ok((await setup("orca", "status")).active);
  await setup("paseo", "disable");
  assert.deepEqual(owners(), ["orca"]);
  assert.deepEqual(JSON.parse(readFileSync(hooks)), original);
  write({ ...read(), catalog: current, trust: "untrusted" });
  const upgraded = await update();
  assert.ok(upgraded.changed && upgraded.nativeEnabled && !upgraded.trusted);
  assert.deepEqual(JSON.parse(readFileSync(hooks)), original);
  assert.deepEqual(owners(), ["orca"]);
  const added = { hooks: [{ type: "command", command: "added-while-native" }] };
  writeFileSync(hooks, JSON.stringify({ ...original, hooks: { ...original.hooks, Stop: [added] } }));
  assert.equal((await cli("uninstall")).native, false);
  assert.ok((await setup("orca", "status")).active);
  assert.equal((await setup("paseo", "status")).active, false);
  assert.deepEqual(owners(), ["orca"]);
  before.hooks.Stop.unshift(added);
  assert.deepEqual(JSON.parse(readFileSync(hooks)), before);
  assert.equal(readFileSync(toml, "utf8"), config);
});

test("Codex: status never repairs old duplicate registrations; install or migrate does", async () => {
  for (const action of ["install", "migrate"]) {
    const { setup, read, write, cli, dir, env } = fixture();
    await setup("paseo");
    const hooks = join(dir, "hooks.json");
    const records = join(env.DIFFREPLAY_HOME, "companions");
    const marker = join(records, readdirSync(records).find((file) => /^codex-[0-9a-f]+\.json$/.test(file)));
    const oldHooks = readFileSync(hooks);
    const oldMarker = readFileSync(marker);
    await cli("install");
    writeFileSync(hooks, oldHooks);
    writeFileSync(marker, oldMarker);
    write({ ...read(), trust: "trusted" });
    await cli("status");
    await setup("paseo", "status");
    assert.deepEqual(readFileSync(hooks), oldHooks);
    assert.deepEqual(readFileSync(marker), oldMarker);
    const repaired = await cli(action);
    assert.ok(repaired.native && repaired.trusted && repaired.shared && !repaired.hookActive);
    assert.deepEqual(JSON.parse(readFileSync(hooks)).hooks, {});
    assert.deepEqual(JSON.parse(readFileSync(marker)).hosts, ["paseo"]);
    assert.equal(read().adds, 1);
    assert.equal((await cli("install")).changed, false);
  }
});

test("Codex: a host joining a native plugin never installs a user hook on removal", async () => {
  const { setup, cli, dir } = fixture();
  const hooks = join(dir, "hooks.json");
  const existing = JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "existing" }] }] } });
  writeFileSync(hooks, existing);
  await cli("install");
  const joined = await setup("paseo");
  assert.ok(joined.active && joined.native);
  assert.equal(readFileSync(hooks, "utf8"), existing);
  await cli("uninstall");
  assert.equal((await setup("paseo", "status")).active, false);
  assert.equal(readFileSync(hooks, "utf8"), existing);
});

test("Codex: never recreate hooks for a host that stopped using them", async () => {
  const { setup, cli, dir } = fixture();
  await setup("paseo");
  await cli("install");
  await setup("paseo", "disable");
  const hooks = join(dir, "hooks.json");
  const before = readFileSync(hooks);
  assert.deepEqual(JSON.parse(before).hooks, {});
  const removed = await cli("uninstall");
  assert.ok(!removed.native && !removed.shared);
  assert.deepEqual(readFileSync(hooks), before);
  assert.equal((await setup("paseo", "status")).active, false);
});

test("Codex: an unverified marketplace cannot displace an existing host hook", async () => {
  const { cli, setup, dir, read, write } = fixture();
  await setup("orca");
  const path = join(dir, "hooks.json");
  const before = readFileSync(path);
  const foreign = { sourceType: "local", source: "/tmp/foreign" };
  write({
    ...read(),
    trust: "trusted",
    installed: [{ ...official, marketplaceSource: foreign }],
    markets: [{ name: "cozooo", marketplaceSource: foreign }],
  });
  const state = await cli("install");
  assert.ok(!state.canUninstall && !state.changed);
  assert.deepEqual(readFileSync(path), before);
});

test("Codex: incomplete native hooks and edited user entries never authorize removal", async () => {
  const { setup, read, write, cli, dir } = fixture();
  await setup("paseo");
  const hooks = join(dir, "hooks.json");
  const original = readFileSync(hooks, "utf8");
  write({ ...read(), omit: "postToolUse", trust: "trusted" });
  assert.equal((await cli("install")).trusted, false);
  assert.equal(readFileSync(hooks, "utf8"), original);
  const edited = JSON.parse(original);
  edited.hooks.Stop[0].hooks[0].command += " --custom";
  writeFileSync(hooks, JSON.stringify(edited));
  write({ ...read(), omit: undefined });
  assert.ok((await cli("install")).manual);
  assert.deepEqual(JSON.parse(readFileSync(hooks)), edited);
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

test("Codex: explicitly migrate CLI hooks after trust and resume Orca after uninstall", async () => {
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
  assert.deepEqual(JSON.parse(readFileSync(hooks)).hooks, {});
  assert.ok((await setup("orca", "status")).active);
  assert.equal(read().adds, 1);
  await cli("uninstall");
  assert.deepEqual(JSON.parse(readFileSync(hooks)), JSON.parse(contents));
  assert.equal((await cli("status")).hookActive, false);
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
