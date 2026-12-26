// Embedded by build.mjs. Neither ADE guarantees a persistent source path.
import { homedir } from "node:os";
import { join, dirname, delimiter, resolve } from "node:path";
import { access, readFile, writeFile, mkdir, lstat, rename, open, realpath } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { execFile, execFileSync, spawn as startProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const hostPlatform = "__PLATFORM__";
const revision = "__REVISION__";
const rootDir = join(process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"), "companions");
const privateDir = join(rootDir, revision);
const destinations = {
  antigravity: ".gemini/config/hooks.json",
  gemini: ".gemini/settings.json",
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  "qwen-code": ".qwen/settings.json",
};
const codexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
const configFile = (backend) =>
  backend === "codex" ? join(codexHome(), "hooks.json") : join(homedir(), destinations[backend]);
const profileKey = (backend) =>
  backend === "codex" && codexHome() !== join(homedir(), ".codex")
    ? backend + "-" + createHash("sha256").update(codexHome()).digest("hex").slice(0, 12)
    : backend;
const execute = promisify(execFile);
const inspectors = new Map();
const backendNames = {
  codex: "Codex",
  antigravity: "Antigravity",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  "qwen-code": "Qwen Code",
};

async function executableFor(backend) {
  const binary = backend === "codex" ? "codex" : "agy";
  const paths = new Set([
    ...(process.env.PATH || "").split(delimiter),
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ]);
  for (const directory of paths) {
    if (!directory.startsWith("/")) continue;
    const exe = join(directory, binary);
    try {
      await access(exe, 1);
      return exe;
    } catch {}
  }
}

// Use the same profile and cwd for plugin discovery and the separate hook trust check.
export async function codexRequest(executable, method, timeout = 8000, cwd = homedir()) {
  const proc = startProcess(executable, ["app-server"], {
    cwd: homedir(),
    env: { ...process.env, CODEX_HOME: codexHome() },
    stdio: ["pipe", "pipe", "ignore"],
    timeout,
  });
  proc.stdin.on("error", () => {});
  proc.on("error", () => {});
  const send = (data) => proc.stdin.write(JSON.stringify(data) + "\n");
  try {
    send({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "diffreplay", version: "1" },
        capabilities: { experimentalApi: true },
      },
    });
    for await (const line of createInterface({ input: proc.stdout })) {
      const message = JSON.parse(line);
      if (message.id === 1 && message.result) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method, params: { cwds: [cwd] } });
      } else if (message.id === 2) {
        return message.result;
      } else if (message.id === 1 && message.error) break;
    }
  } catch {
    // Older Codex versions may not implement this request.
  } finally {
    proc.stdin.end();
    proc.kill();
  }
}

const codexEvents = [
  "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "Interrupt", "SubagentStart", "SubagentStop",
];
const trustedHook = (hook) => ["trusted", "managed"].includes(hook.trustStatus);
async function nativeHooks(row) {
  if (!Array.isArray(row?.hooks) || row.errors?.length) return [];
  const hooks = row.hooks.filter(h => h?.source === "plugin" && h.pluginId === "diffreplay@cozooo");
  if (hooks.length !== codexEvents.length) return [];
  const scripts = new Set();
  for (const event of codexEvents) {
    const hook = hooks.find(h => h.eventName === event[0].toLowerCase() + event.slice(1));
    const suffix = '/scripts/hook.mjs" codex ' + event + ' --native';
    if (!hook?.enabled || typeof hook.command !== "string" ||
        !hook.command.startsWith('node "') || !hook.command.endsWith(suffix)) return [];
    const dir = hook.command.slice(6, -suffix.length);
    if (!/\/plugins\/cache\/cozooo\/diffreplay\/\d+\.\d+\.\d+$/.test(dir)) return [];
    if (hook.sourcePath && hook.sourcePath !== join(dir, "hooks", "hooks.json")) return [];
    scripts.add(dir);
  }
  if (scripts.size !== 1) return [];
  const cache = join(codexHome(), "plugins/cache/cozooo/diffreplay");
  const path = dirname([...scripts][0]);
  return path === cache || path === await realpath(cache).catch(() => null) ? hooks : [];
}

async function codexCoverage(native) {
  if (!native.verified || !native.enabled) return {};
  const info = await codexRequest(native.executable, "hooks/list");
  const hooks = await nativeHooks(info?.data?.[0]);
  return { complete: !!hooks.length, trusted: !!hooks.length && hooks.every(trustedHook) };
}

export async function codexRoute(cwd) {
  // 只按当前工作区生效的命令判断。没有受信任的完整记录链时由宿主接管。
  try {
    const executable = await executableFor("codex");
    if (!executable || !cwd?.startsWith("/")) return false;
    const info = await codexRequest(executable, "hooks/list", 1100, cwd);
    const row = info?.data?.[0];
    if (!Array.isArray(row?.hooks) || row.errors?.length) return false;
    const hooks = await nativeHooks(row);
    if (hooks.length && hooks.every(trustedHook)) return true;
    const marker = parseConfig(await read(join(rootDir, profileKey("codex") + ".json")));
    if (!marker.hosts?.includes(hostPlatform) || !marker.fragment) return false;
    return codexEvents.every(event => {
      const command = marker.fragment.hooks?.[event]?.[0]?.hooks?.[0]?.command;
      return command && row.hooks.some(h => h.source === "user" && h.enabled && trustedHook(h) &&
        h.eventName === event[0].toLowerCase() + event.slice(1) && h.command === command);
    });
  } catch {
    return false;
  }
}

async function pluginCommand(executable, args, codex) {
  const { stdout } = await execute(executable, ["plugin", ...args, "--json"], {
    cwd: homedir(),
    timeout: 6000,
    maxBuffer: 4 * 1024 * 1024,
    env: codex
      ? { ...process.env, CODEX_HOME: codexHome() }
      : { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
  });
  return JSON.parse(stdout);
}

// The full CLI list can wait for remote catalogs. Check all installed plugins
// locally, including disabled ones and collisions in other marketplaces.
async function codexPlugins(executable) {
  const result = await codexRequest(executable, "plugin/installed", 4000);
  if (result == null) return (await pluginCommand(executable, ["list"], true)).installed;
  if (!Array.isArray(result.marketplaces) || result.marketplaceLoadErrors?.length) return null;
  const rows = [];
  for (const market of result.marketplaces) {
    if (typeof market?.name !== "string" || !Array.isArray(market.plugins)) return null;
    for (const plugin of market.plugins) {
      if (typeof plugin?.id !== "string" || typeof plugin.installed !== "boolean") return null;
      if (plugin.installed)
        rows.push({
          ...plugin,
          pluginId: plugin.id,
          marketplaceName: market.name,
          version: plugin.localVersion ?? plugin.version,
        });
    }
  }
  return rows;
}

export async function inspectNative(backend) {
  const none = { installed: false, enabled: false };
  if (!["antigravity", "codex"].includes(backend)) return none;
  const executable = await executableFor(backend);
  if (!executable) return { ...none, unknown: true, reason: "missingCli" };
  const codex = backend === "codex";
  try {
    const rows = codex
      ? await codexPlugins(executable)
      : await pluginCommand(executable, ["list"], false);
    if (!Array.isArray(rows)) return { ...none, executable, unknown: true, reason: "invalidList" };
    const matches = rows.filter(
      (r) =>
        r.installed !== false &&
        (r.name === "diffreplay" || (codex && r.pluginId?.split("@")[0] === "diffreplay")),
    );
    if (!matches.length) return { ...none, executable };
    const row = matches[0];
    const verified =
      matches.length === 1 &&
      (codex
        ? row.pluginId === "diffreplay@cozooo" && row.marketplaceName === "cozooo"
        : Array.isArray(row.hooks) && row.hooks.includes("diffreplay"));
    let marketplaceSource = row.marketplaceSource?.source;
    if (codex && verified && !marketplaceSource) {
      // The installed-plugin response doesn't prove ownership of its marketplace.
      // A missing source must not grant uninstall rights.
      const details = await pluginCommand(executable, ["marketplace", "list"], true).catch(
        () => null,
      );
      const markets = details?.marketplaces?.filter((m) => m.name === row.marketplaceName);
      if (markets?.length === 1) marketplaceSource = markets[0].marketplaceSource?.source;
    }
    return {
      executable,
      installed: true,
      enabled: row.enabled === true,
      verified,
      conflict: !verified,
      version: row.version,
      path: codex ? row.source?.path : row.path,
      ...(codex
        ? {
            pluginId: row.pluginId,
            marketplaceName: row.marketplaceName,
            marketplaceSource,
          }
        : { agySource: row.source }),
    };
  } catch (error) {
    const reason = error.killed
      ? "timeout"
      : error instanceof SyntaxError
        ? "invalidList"
        : "unknown";
    return { ...none, executable, unknown: true, reason };
  }
}

function nativeFor(backend, fresh) {
  if (!["antigravity", "codex"].includes(backend)) return Promise.resolve({});
  const prev = inspectors.get(backend);
  const path = configFile(backend);
  if (!fresh && prev?.path === path && prev.until > Date.now()) return prev.result;
  const result = inspectNative(backend);
  inspectors.set(backend, { path, until: Date.now() + 2000, result });
  return result;
}

async function read(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw new SetupError("setup.special", { path });
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function atomic(path, content, previous) {
  const tmp = path + ".diffreplay-" + randomUUID();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const file = await open(tmp, "wx", 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
  if ((await read(path)) !== previous) throw new SetupError("setup.changed");
  await rename(tmp, path);
}

export async function materialize() {
  const files = JSON.parse(inflateSync(Buffer.from("__COMPANIONS__", "base64")).toString());
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  for (const [name, source] of Object.entries(files)) {
    const path = join(privateDir, name);
    if (dirname(path) !== privateDir) await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const current = await read(path);
    if (current === source) continue;
    if (current !== null) throw new SetupError("setup.modified", { path });
    try {
      await writeFile(path, source, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST" || (await read(path)) !== source) throw error;
    }
  }
  return join(privateDir, "acp.mjs");
}

export async function materializeAgent() {
  await materialize();
  return {
    server: join(privateDir, "mcp.mjs"),
    skill: join(privateDir, "skills", "diffreplay", "SKILL.md"),
  };
}

function findNode() {
  const folders = [
    ...(process.env.PATH || "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ];
  for (const directory of new Set(folders)) {
    if (!directory.startsWith("/")) continue;
    const cmd = join(directory, "node");
    try {
      const version = execFileSync(cmd, ["--version"], {
        encoding: "utf8",
        timeout: 1000,
        env: { PATH: process.env.PATH },
      }).trim();
      if (/^v\d+\./.test(version) && Number(version.split(".")[0].slice(1)) >= 20) return cmd;
    } catch {}
  }
  throw new SetupError("setup.noNode");
}

// Helper failures carry a key until the calling host supplies its language.
class SetupError extends Error {
  constructor(key, params = {}) {
    super(tr(key, params));
    this.key = key;
    this.params = params;
  }
}

// The lock covers the entire check → install → recheck sequence, including
// native plugin installs. flock is released when the process or pipe exits.
const setupLock = `
import fcntl,os,signal,sys
fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
signal.alarm(20)
fcntl.flock(fd, fcntl.LOCK_EX)
signal.alarm(0)
print("locked", flush=True)
sys.stdin.read()
`;
export async function withSetupLock(backend, callback, lang) {
  if (!Object.hasOwn(destinations, backend)) throw Error(tr("setup.invalid", {}, lang));
  return withLock(backend, callback, lang);
}
export function withUpdateLock(callback, lang) {
  return withLock("updates", callback, lang);
}
async function withLock(backend, callback, lang) {
  await mkdir(rootDir, { recursive: true, mode: 0o700 });
  const guard = startProcess(
    process.env.DIFFREPLAY_PYTHON || "python3",
    ["-I", "-B", "-c", setupLock, join(rootDir, profileKey(backend) + ".lock")],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  guard.stdin.on("error", () => {});
  try {
    await new Promise((done, fail) => {
      guard.once("error", () => fail(new SetupError("setup.noPython")));
      guard.once("close", () => fail(new SetupError("setup.lock")));
      guard.stdout.once("data", () => done());
    });
    inspectors.delete(backend);
    return await callback((action, requested = lang, owner = hostPlatform) =>
      checked(backend, action, requested, owner, true),
    );
  } catch (error) {
    if (error instanceof SetupError)
      throw new Error(tr(error.key, error.params, lang), { cause: error });
    throw error;
  } finally {
    inspectors.delete(backend);
    guard.stdin.end();
  }
}

async function checked(backend, action, lang, owner, fresh) {
  try {
    if (
      ![hostPlatform, "cli"].includes(owner) ||
      !Object.hasOwn(destinations, backend) ||
      !(["enable", "disable", "status"].includes(action) ||
        (backend === "codex" && owner === "cli" && ["share", "resume"].includes(action)))
    )
      throw new SetupError("setup.invalid");
    return await configure(backend, action, lang, owner, fresh);
  } catch (error) {
    if (error instanceof SetupError)
      throw new Error(tr(error.key, error.params, lang), { cause: error });
    throw error;
  }
}
export async function setup(backend, action = "status", lang, owner = hostPlatform) {
  if (action === "status") return checked(backend, action, lang, owner, owner === "cli");
  return withSetupLock(backend, (configure) => configure(action, lang, owner), lang);
}
export const antigravity = (action, lang) => setup("antigravity", action, lang);

function parseConfig(raw) {
  let obj;
  try {
    obj = JSON.parse(raw ?? "{}");
  } catch {
    throw new SetupError("setup.invalidJson");
  }
  if (!obj || Array.isArray(obj) || typeof obj !== "object")
    throw new SetupError("setup.invalidObject");
  return obj;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const asJson = (x) => JSON.stringify(x, null, 2) + "\n";

function contains(doc, backend, fragment) {
  if (!fragment) return false;
  if (backend === "antigravity") return same(doc["diffreplay"], fragment["diffreplay"]);
  return Object.entries(fragment.hooks).every(
    ([event, [item]]) =>
      Array.isArray(doc.hooks?.[event]) && doc.hooks[event].some((e) => same(e, item)),
  );
}

// A renamed hook group can still launch the same collector. Compare commands,
// not arbitrary prompt text or object keys, and discount each owned entry once.
function captures(value, backend) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => {
    if (key !== "command" || typeof child !== "string") return captures(child, backend);
    return new RegExp(
      "(?:^|[\\s/\\\\'\"])hook\\.mjs[\"']?\\s+[\"']?" + backend + "(?=[\\s\"']|$)",
    ).test(child);
  });
}
function manualHooks(doc, backend, owned, fragment) {
  if (backend === "antigravity")
    return Object.entries(doc).some(([id, hooks]) =>
      id === "diffreplay" ? !owned : captures(hooks, backend),
    );
  return Object.entries(doc.hooks ?? {}).some(([event, entries]) => {
    if (!Array.isArray(entries)) return captures(entries, backend);
    const ignore = owned
      ? entries.findIndex((entry) => same(entry, fragment.hooks[event]?.[0]))
      : -1;
    return entries.some((entry, i) => i !== ignore && captures(entry, backend));
  });
}

async function codexManual() {
  // Codex combines inline TOML hooks with hooks.json. Never modify TOML or
  // treat a matching /hooks trust hash as an actual command declaration.
  const config = await read(join(codexHome(), "config.toml"));
  return (
    config
      ?.split(/\r?\n/)
      .some(
        (line) =>
          !line.trimStart().startsWith("#") &&
          /\bcommand\s*=/.test(line) &&
          captures({ command: line.replaceAll('\\"', '"') }, "codex"),
      ) ?? false
  );
}

function merge(doc, backend, previous, next) {
  if (backend === "antigravity") {
    if ("diffreplay" in doc && !same(doc["diffreplay"], previous?.["diffreplay"]))
      throw new SetupError("setup.duplicate");
    if (next) doc["diffreplay"] = next["diffreplay"];
    else delete doc["diffreplay"];
    return;
  }
  if (
    doc.hooks !== undefined &&
    (!doc.hooks || Array.isArray(doc.hooks) || typeof doc.hooks !== "object")
  )
    throw new SetupError("setup.format");
  doc.hooks ??= {};
  for (const [event, [item]] of Object.entries(previous?.hooks ?? {})) {
    const entries = doc.hooks[event];
    const i = entries?.findIndex((e) => same(e, item)) ?? -1;
    if (i >= 0) entries.splice(i, 1);
    if (entries?.length === 0) delete doc.hooks[event];
  }
  for (const [event, [item]] of Object.entries(next?.hooks ?? {})) {
    const entries = (doc.hooks[event] ??= []);
    if (!Array.isArray(entries)) throw new SetupError("setup.eventFormat", { event });
    if (entries.some((e) => captures(e, backend)))
      throw new SetupError("setup.existing", { event });
    entries.push(item);
  }
}

async function configure(backend, action, lang, owner, fresh) {
  const path = configFile(backend);
  const key = profileKey(backend);
  const recordPath = join(rootDir, key + ".json");
  const [raw, recordRaw, native, inline] = await Promise.all([
    read(path),
    read(recordPath),
    nativeFor(backend, fresh),
    backend === "codex" ? codexManual() : false,
  ]);
  const doc = parseConfig(raw);
  const saved = parseConfig(recordRaw);
  const hosts = new Set(saved.hosts ?? []);
  const owned = contains(doc, backend, saved.fragment);
  const codex = backend === "codex";
  const suspended = codex && saved.usePlugin === true && !saved.fragment;
  const active = (owned || suspended) && hosts.has(owner);
  const changed = Boolean(saved.fragment && !owned);
  const manual = changed || inline || manualHooks(doc, backend, owned, saved.fragment);
  const coverage = codex ? await codexCoverage(native) : {};
  const canShare = !!coverage.complete && !manual && !hosts.has("cli");
  const blocked = Boolean(native.unknown || manual || (native.installed && (owner === "cli" || !canShare)));
  const brand = backendNames[backend];
  const report = (message, managed = owned || suspended) => {
    const others = managed ? [...hosts].filter((id) => id !== owner) : [];
    const names = { paseo: "Paseo", orca: "Orca", cli: "Diff Replay CLI" };
    const share = others.length
      ? tr(
          "setup.shared",
          {
            backend: brand,
            host: new Intl.ListFormat(locale(lang)).format(
              others.map((id) =>
                Object.hasOwn(names, id) ? names[id] : tr("setup.otherApp", {}, lang),
              ),
            ),
          },
          lang,
        )
      : "";
    const status = tr(
      message,
      { backend: brand, command: backend === "codex" ? "codex" : "agy" },
      lang,
    );
    return {
      ...native,
      native: !!native.installed,
      nativeEnabled: !!native.enabled,
      ...(codex ? {
        canShare, nativeShared: suspended && hosts.has(owner),
        hostRegistration: !!owned && hosts.size > 0 && !hosts.has("cli"),
        suspended, trusted: !!coverage.trusted, complete: !!coverage.complete,
      } : {}),
      blocked,
      manual,
      managed,
      active: managed && hosts.has(owner),
      ...(!native.installed && active && owned ? {
        version: saved.version,
        needsRefresh: !JSON.stringify(saved.fragment).includes(revision),
      } : {}),
      shared: others.length > 0,
      hostHooks:
        backend === "codex" &&
        others.length > 0 &&
        others.every((id) => id === "paseo" || id === "orca"),
      sharedMessage: share,
      configPath: path,
      message: share && message === "setup.status.off" ? share : status,
    };
  };
  if (changed && action !== "status") throw new SetupError("setup.preserved", { path });
  if (manual && action === "enable") throw new SetupError("setup.manual", { backend: brand });
  if (codex && (action === "share" || action === "resume" ||
      (owner !== "cli" && ((action === "enable" && canShare) || (action === "disable" && suspended))))) {
    if (manual) throw new SetupError("setup.preserved", { path });
    const resume = action === "resume";
    if (resume && (!suspended || native.installed || native.unknown)) return report("setup.status.off");
    if (action === "share") {
      if (!coverage.complete || !owned || (hosts.has("cli") && !coverage.trusted))
        return report("codex.trust");
      hosts.delete("cli");
    }
    if (action === "enable") hosts.add(owner);
    if (action === "disable") hosts.delete(owner);
    const fragment = resume && hosts.size ? saved.fallback ?? null : null;
    const updated = { hosts: [...hosts].sort(), fragment, version: saved.version };
    if (!resume && hosts.size) {
      updated.usePlugin = true;
      updated.fallback = saved.fragment || saved.fallback || null;
    }
    await saveRegistration({ doc, backend, saved, updated, path, raw, recordPath, recordRaw });
    return configure(backend, "status", lang, owner, true);
  }
  if (action === "status" || (action === "enable" && blocked)) {
    if (changed) return report("setup.status.changed");
    if (native.conflict) return report("setup.conflict");
    if (manual) return report("setup.manual");
    if (native.unknown) return report("setup." + native.reason);
    if (suspended && owner !== "cli" && active && !canShare)
      return report(native.installed && !native.enabled ? "setup.inactive" : "codex.fallback");
    if (native.installed) {
      if (owned && backend !== "codex") return report("setup.both");
      if (codex && owner !== "cli" && canShare)
        return report(coverage.trusted ? "setup.native" : "codex.trust");
      if (active && owner !== "cli") return report("setup.status.enabled");
      return report(native.enabled ? "setup.native" : "setup.inactive");
    }
    if (
      owner === "cli" &&
      !active &&
      (backend === "codex" || (backend === "antigravity" && !owned))
    )
      return report("setup.notInstalled");
    return report(active ? "setup.status.enabled" : "setup.status.off");
  }
  if (action === "disable" && !active) return report("setup.status.off");
  if (action === "enable") hosts.add(owner);
  else hosts.delete(owner);
  let fragment = hosts.size ? saved.fragment : null;
  if (action === "enable") {
    const script = join(dirname(await materialize()), "hook.mjs");
    const node = findNode();
    try {
      execFileSync(
        process.env.DIFFREPLAY_PYTHON || "python3",
        ["-I", "-B", "-c", "import sqlite3,sys;assert sys.version_info>=(3,10)"],
        { timeout: 2000 },
      );
    } catch {
      throw new SetupError("setup.noPython");
    }
    fragment = JSON.parse(
      execFileSync(node, [script, "--config", backend, "--managed"], {
        encoding: "utf8",
        timeout: 4000,
      }),
    );
    if (key !== backend) {
      for (const [entry] of Object.values(fragment.hooks)) entry.hooks[0].command += " " + key;
    }
  }
  const updated = { hosts: [...hosts].sort(), fragment,
    version: action === "enable" ? "__PACKAGE_VERSION__" : saved.version };
  if (same(saved, updated)) return report("setup.status.enabled");
  await saveRegistration({ doc, backend, saved, updated, path, raw, recordPath, recordRaw });
  return report(action === "enable" ? "setup.start" : "setup.disabled", !!fragment);
}

async function saveRegistration({ doc, backend, saved, updated, path, raw, recordPath, recordRaw }) {
  if (same(saved, updated)) return;
  const fragment = updated.fragment;
  let replacement;
  if (!same(fragment ?? null, saved.fragment ?? null)) {
    merge(doc, backend, saved.fragment, fragment);
    if (raw !== null)
      await writeFile(join(rootDir, backend + "-" + randomUUID() + ".backup.json"), raw, {
        mode: 0o600,
        flag: "wx",
      });
    replacement = asJson(doc);
    await atomic(path, replacement, raw);
  }
  try {
    await atomic(recordPath, asJson(updated), recordRaw);
  } catch (error) {
    if (replacement && raw !== null) await atomic(path, raw, replacement);
    throw error;
  }
}
