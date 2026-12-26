import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "diffreplay-update-"));
  const src = fileURLToPath(new URL("../", import.meta.url));
  const root = join(base, "modules", "diffreplay-cli");
  const pkg = JSON.parse(readFileSync(join(src, "package.json")));
  const manifest = join(root, "package.json");
  for (const dir of ["cli", "plugins/orca"])
    cpSync(join(src, dir), join(root, dir), { recursive: true });
  symlinkSync(join(src, "node_modules"), join(root, "node_modules"), "dir");
  writeFileSync(manifest, JSON.stringify({ ...pkg, version: "1.0.2" }));
  const profile = join(base, "profile.cjs");
  writeFileSync(
    profile,
    'require("node:os").homedir=()=>process.env.FIXTURE;require("node:module").syncBuiltinESMExports()',
  );
  const env = {
    FIXTURE: base,
    LATEST: pkg.version,
    PATH: base + ":" + process.env.PATH,
    DIFFREPLAY_HOME: join(base, "store"),
    NODE_OPTIONS: "--require=" + JSON.stringify(profile),
  };
  const stub = (name, source) =>
    writeFileSync(join(base, name), "#!" + process.execPath + "\n" + source, { mode: 0o755 });
  stub("codex", "console.log(JSON.stringify({installed:[]}))");
  stub("agy", 'console.log("[]")');
  stub(
    "npm",
    `
    const fs=require("node:fs"), path=require("node:path")
    const args=process.argv.slice(2), base=process.env.FIXTURE
    const modules=path.join(base,"modules"), pkg=path.join(modules,"diffreplay-cli/package.json")
    const version=process.env.LATEST
    if(args[0]==="view") console.log(process.env.VIEW_JSON ?? JSON.stringify(version))
    else if(args[0]==="root") console.log(modules)
    else if(args[0]==="install" && args.includes("--ignore-scripts") && args.includes("diffreplay-cli@"+version)) {
      fs.appendFileSync(path.join(base,"installed"),"install\\n")
      if(process.env.BROKEN)process.exit(0)
      fs.writeFileSync(pkg,JSON.stringify({...JSON.parse(fs.readFileSync(pkg)),version}))
    } else process.exit(2)
  `,
  );
  const cli = (args, status = 0) => {
    const result = spawnSync(
      process.execPath,
      [join(root, "cli/index.mjs"), "--lang", "zh", ...args],
      { env, cwd: base, encoding: "utf8", timeout: 30000 },
    );
    assert.equal(result.status, status, result.error?.message || result.stderr || result.stdout);
    return args.includes("--json") ? JSON.parse(result.stdout || result.stderr) : result.stdout;
  };
  return { base, cli, env, version: pkg.version, installed: join(base, "installed") };
}

test("check and targeted upgrades report verified versions and preserve linked extensions", () => {
  const { base, cli, version, installed } = fixture();
  cli(["install", "pi"]);
  const file = join(base, ".pi/agent/settings.json");
  const saved = readFileSync(file, "utf8");
  const check = cli(["update", "pi", "--check", "--json"]);
  assert.deepEqual(
    check.items.map((r) => [r.id, r.version, r.latest, r.canUpdate]),
    [
      ["cli", "1.0.2", version, true],
      ["pi", "1.0.2", version, true],
    ],
  );
  assert.equal(existsSync(installed), false);
  const result = cli(["update", "pi"]);
  assert.ok(result.includes("1.0.2 → " + version), result);
  assert.ok(result.includes("Pi"));
  assert.equal(readFileSync(file, "utf8"), saved);
  const after = cli(["update", "--json"]);
  assert.deepEqual(
    after.items.map((r) => [r.id, r.state]),
    [
      ["cli", "current"],
      ["pi", "current"],
    ],
  );
  assert.equal(after.version, version);
  assert.equal(readFileSync(installed, "utf8"), "install\n");
});

test("npm 12 single-result arrays work for both checks and updates; ambiguous responses are rejected", () => {
  const { cli, env, version, installed } = fixture();
  for (const response of ["[]", '["1.1.0","1.2.0"]', '[["1.1.0"]]', '["1.1.0-rc.1"]', "not-json"]) {
    env.VIEW_JSON = response;
    assert.ok(cli(["update", "cli", "--json"], 1).error);
  }
  env.VIEW_JSON = JSON.stringify([version]);
  const check = cli(["update", "cli", "--check", "--json"]);
  assert.equal(check.latest, version);
  assert.equal(check.items[0].state, "available");
  assert.equal(existsSync(installed), false);
  const result = cli(["update", "cli", "--json"]);
  assert.equal(result.items[0].state, "updated");
  assert.equal(result.items[0].previousVersion, "1.0.2");
  assert.equal(result.items[0].version, version);
});

test("failed verification, missing plugins and invalid versions never enable capture", () => {
  const { cli, env, installed } = fixture();
  const missing = cli(["update", "pi", "--json"], 1);
  assert.equal(missing.items[1].state, "missing");
  env.LATEST = "2.0.0-beta.1";
  assert.ok(cli(["update", "cli", "--json"], 1).error);
  assert.equal(existsSync(installed), false);
  env.LATEST = "1.0.10";
  env.BROKEN = "1";
  const failed = cli(["update", "cli", "--json"], 1);
  assert.equal(failed.version, "1.0.2");
  assert.equal(failed.items[0].state, "failed");
  assert.doesNotMatch(failed.message, /1\.0\.10/);
});
