import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withUpdateLock } from "../plugins/orca/antigravity.mjs";
import { tr } from "../plugins/orca/bridge.mjs";
import { manage } from "./manage.mjs";
import { backends, language } from "./text.mjs";
import { stable, isNewer } from "./versions.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const local = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const registry = "https://registry.npmjs.org/";
const names = {
  cli: "Diff Replay CLI",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "OMP",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  "qwen-code": "Qwen Code",
};
const text = (key, lang) => tr("manage." + key, {}, lang);
const linked = new Set(["opencode", "pi", "omp"]);
const native = new Set(["codex", "antigravity"]);

async function npm(args) {
  const { stdout } = await run("npm", [...args, "--registry", registry], {
    cwd: homedir(),
    timeout: 120000,
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

async function latestVersion(lang) {
  let output;
  try {
    output = await npm([
      "view",
      "diffreplay-cli@latest",
      "version",
      "--json",
      "--prefer-online",
      "--fetch-retries=1",
      "--fetch-timeout=12000",
    ]);
  } catch (cause) {
    throw Error(text("registry", lang), { cause });
  }
  let value;
  try {
    value = JSON.parse(output);
  } catch (cause) {
    throw Error(language(lang)("update.invalidVersion"), { cause });
  }
  // npm 12 把单个查询结果也放进数组；多个结果不能用来确定更新目标。
  const version = Array.isArray(value) && value.length === 1 ? value[0] : value;
  if (!stable(version)) throw Error(language(lang)("update.invalidVersion"));
  return version;
}

async function installed(dir) {
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  if (pkg.name !== "diffreplay-cli" || !stable(pkg.version)) throw Error();
  return pkg.version;
}

async function upgradeCli(version) {
  const dir = join(await npm(["root", "--global"]), "diffreplay-cli");
  const before = await installed(dir).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (before && isNewer(before, version)) throw Error();
  if (before !== version) {
    await npm([
      "install",
      "--global",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "diffreplay-cli@" + version,
    ]);
  }
  if ((await installed(dir)) !== version) throw Error();
  return realpath(dir);
}

function row(id, version, latest, state, message) {
  return { id, name: names[id], version, latest, state, canUpdate: state === "available", message };
}

async function inspect(id, latest, lang) {
  let status;
  try {
    status = await manage(id, "status", lang);
  } catch (error) {
    return row(id, undefined, latest, "unknown", error.message);
  }
  const item = (state, message, version) => row(id, version, latest, state, message);
  const version = stable(status.version) ? status.version : undefined;
  if (status.unknown)
    return item(status.reason === "missingCli" ? "missing" : "unknown", status.message);
  if (status.manual || status.conflict) return item("external", status.message, version);
  if (native.has(id)) {
    if (!status.native && !status.hookActive) return item("missing");
    const entry = !status.canUpdate
      ? item("external", status.message || text("external", lang), version)
      : !version
        ? item("unknown", text("retry", lang))
        : item(isNewer(latest, version) ? "available" : "current", undefined, version);
    if (id !== "codex" || !status.nativeEnabled) return entry;
    if (status.duplicate) {
      entry.hookStatus = "duplicate";
      entry.message = language(lang)("update.duplicate");
    } else if (!status.hooksComplete) {
      entry.hookStatus = "incomplete";
      entry.message = language(lang)("update.incomplete");
    } else if (!status.trusted) {
      entry.hookStatus = "untrusted";
      entry.message = status.message;
    } else if (!status.hookActive) {
      entry.hookStatus = "ok";
    }
    return entry;
  } else if (!status.active) {
    return status.managed ? item("external", status.message, version) : item("missing");
  }
  const current = version || (linked.has(id) && !status.needsRefresh ? local : undefined);
  const newer = isNewer(latest, current) || (status.needsRefresh && !isNewer(current, latest));
  return item(newer ? "available" : "current", undefined, current);
}

const needsWork = (item) => item.canUpdate || item.hookStatus === "duplicate";

async function refresh(id, lang) {
  const before = await inspect(id, local, lang);
  if (!needsWork(before)) return before;
  const change = await manage(id, "update", lang);
  const after = await inspect(id, local, lang);
  const merged = change.hooksMerged && ["ok", "untrusted"].includes(after.hookStatus);
  const versionOK = !before.canUpdate || (after.state === "current" && after.version === local);
  if (change.failed || !versionOK || (before.hookStatus === "duplicate" && !merged)) {
    const reason = change.failed ? change.message : after.message || text("retry", lang);
    return { ...after, state: "failed", canUpdate: false, message: reason };
  }
  if (merged) {
    if (after.hookStatus === "ok") after.message = undefined;
    after.hookStatus = "merged";
  } else if (native.has(id) && !after.message) after.message = change.message;
  return after;
}

// npm 会替换正在运行的包。用新进程加载新版安装器，避免将旧插件再次写回。
async function fromNewCli(dir, id, lang, explicit) {
  const { stdout } = await run(
    process.execPath,
    [join(dir, "cli/updates.mjs"), id, lang, explicit ? "one" : "all"],
    { cwd: homedir(), timeout: 100000 },
  );
  return JSON.parse(stdout);
}

async function execute({ check, target, lang }) {
  if ((await installed(root)) !== local) throw Error(text("reload", lang));
  const published = await latestVersion(lang);
  const latest = isNewer(published, local) ? published : local;
  const cli = row("cli", local, latest, local === latest ? "current" : "available");
  const items = [cli];
  const ids = target ? (target === "cli" ? [] : [target]) : backends;
  for (const id of ids) {
    const item = await inspect(id, latest, lang);
    if (target || item.state !== "missing") items.push(item);
  }
  const report = (key) => ({
    version: cli.version,
    latest,
    items,
    message: text(key, lang) + "  Diff Replay CLI " + cli.version,
  });
  if (check) return report("checked");
  if (target && target !== "cli" && !needsWork(items[1])) return report("checked");

  const pending = items.slice(1).filter(needsWork);
  let dir;
  const onlyMerge = target === "codex" && !items[1].canUpdate;
  if (cli.canUpdate && !onlyMerge) {
    try {
      dir = await upgradeCli(latest);
      Object.assign(cli, row("cli", latest, latest, "updated"), { previousVersion: local });
    } catch {
      Object.assign(cli, row("cli", local, latest, "failed", text("failed", lang)));
      for (const item of pending)
        Object.assign(item, row(item.id, item.version, latest, "failed", text("blocked", lang)));
      return report("partial");
    }
  }
  for (const item of pending) {
    const { id, version } = item;
    try {
      const result = dir
        ? await fromNewCli(dir, id, lang, !!target)
        : await refresh(id, lang);
      if (result.id !== id) throw Error();
      if (!item.canUpdate && result.hookStatus === "merged" && result.state !== "failed") {
        Object.assign(item, result, { latest });
      } else if (item.canUpdate && result.state === "current" && result.version === latest) {
        Object.assign(item, row(id, latest, latest, "updated", result.message), {
          previousVersion: version,
          hookStatus: result.hookStatus,
        });
      } else {
        delete item.hookStatus;
        Object.assign(
          item,
          row(
            id,
            result.version ?? version,
            latest,
            "failed",
            result.message || text("retry", lang),
          ),
        );
      }
    } catch (error) {
      delete item.hookStatus;
      Object.assign(
        item,
        row(id, version, latest, "failed", dir ? text("retry", lang) : error.message),
      );
    }
  }
  if (items.some((item) => item.state === "failed" || item.state === "unknown"))
    return report("partial");
  if (cli.state === "updated") return report("updated");
  if (pending.length) return report("restart");
  return report(items.some((item) => item.canUpdate) ? "checked" : "current");
}

export async function update({ check = false, target, lang = "en" } = {}) {
  if (
    typeof check !== "boolean" ||
    (target !== undefined && target !== "cli" && !backends.includes(target))
  )
    throw Error(tr("setup.invalid", {}, lang));
  const task = () => execute({ check, target, lang });
  return check ? task() : withUpdateLock(task, lang);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , id, lang, mode] = process.argv;
  if (!backends.includes(id) || !["one", "all"].includes(mode))
    throw Error(tr("setup.invalid", {}, lang));
  try {
    console.log(JSON.stringify(await refresh(id, lang)));
  } catch (error) {
    console.log(JSON.stringify(row(id, undefined, local, "failed", error.message)));
  }
}
