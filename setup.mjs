// Embedded by build.mjs. Neither ADE guarantees a persistent source path.
import { homedir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import {
  readFile,
  writeFile,
  mkdir,
  lstat,
  rename,
  open,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { inflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";

const hostPlatform = "__PLATFORM__";
const revision = "__REVISION__";
const rootDir = join(
  process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"),
  "companions",
);
const privateDir = join(rootDir, revision);
const destinations = {
  antigravity: ".gemini/config/hooks.json",
  gemini: ".gemini/settings.json",
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  "qwen-code": ".qwen/settings.json",
};
const marker = (backend) => join(rootDir, backend + ".json");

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
  const files = JSON.parse(
    inflateSync(Buffer.from("__COMPANIONS__", "base64")).toString(),
  );
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  for (const [name, source] of Object.entries(files)) {
    const path = join(privateDir, name);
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
      if (
        /^v\d+\./.test(version) &&
        Number(version.split(".")[0].slice(1)) >= 20
      )
        return cmd;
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

export async function setup(backend, action = "status", lang, owner = hostPlatform) {
  try {
    if (
      ![hostPlatform, "cli"].includes(owner) ||
      !Object.hasOwn(destinations, backend) ||
      !["enable", "disable", "status"].includes(action)
    )
      throw new SetupError("setup.invalid");
    return await configure(backend, action, lang, owner);
  } catch (error) {
    if (error instanceof SetupError)
      throw new Error(tr(error.key, error.params, lang), { cause: error });
    throw error;
  }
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
  if (backend === "antigravity")
    return same(doc["diffreplay"], fragment["diffreplay"]);
  return Object.entries(fragment.hooks).every(
    ([event, [item]]) =>
      Array.isArray(doc.hooks?.[event]) &&
      doc.hooks[event].some((e) => same(e, item)),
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
    if (!Array.isArray(entries))
      throw new SetupError("setup.eventFormat", { event });
    if (
      entries.some(
        (e) =>
          JSON.stringify(e).includes("hook.mjs") &&
          JSON.stringify(e).includes(backend),
      )
    )
      throw new SetupError("setup.existing", { event });
    entries.push(item);
  }
}

async function configure(backend, action, lang, owner) {
  const path = join(homedir(), destinations[backend]);
  const recordPath = marker(backend);
  const [raw, recordRaw] = await Promise.all([read(path), read(recordPath)]);
  const doc = parseConfig(raw);
  const saved = parseConfig(recordRaw);
  const hosts = new Set(saved.hosts ?? []);
  const owned = contains(doc, backend, saved.fragment);
  const active = owned && hosts.has(owner);
  if (action === "status") {
    const key = active
      ? "setup.status.enabled"
      : saved.fragment && !owned
        ? "setup.status.changed"
        : "setup.status.off";
    return {
      active,
      managed: owned,
      message: tr(key, {}, lang) + " · " + path,
    };
  }
  if (saved.fragment && !owned)
    throw new SetupError("setup.preserved", { path });
  if (action === "disable" && !active)
    return {
      active: false,
      managed: owned,
      message: tr("setup.hostOff", {}, lang),
    };
  if (action === "enable") hosts.add(owner);
  else hosts.delete(owner);
  let fragment = hosts.size ? saved.fragment : null;
  if (action === "enable") {
    const script = join(dirname(await materialize()), "hook.mjs");
    const node = findNode();
    try {
      execFileSync(
        process.env.DIFFREPLAY_PYTHON || "python3",
        [
          "-I",
          "-B",
          "-c",
          "import sqlite3,sys;assert sys.version_info>=(3,10)",
        ],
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
  }
  const updated = { hosts: [...hosts].sort(), fragment };
  if (same(saved, updated))
    return {
      active,
      managed: owned,
      message: tr("setup.enabled", {}, lang) + " · " + path,
    };
  if (!same(fragment, saved.fragment)) {
    merge(doc, backend, saved.fragment, fragment);
    if (raw !== null)
      await writeFile(
        join(rootDir, backend + "-" + randomUUID() + ".backup.json"),
        raw,
        { mode: 0o600, flag: "wx" },
      );
    await atomic(path, asJson(doc), raw);
  }
  await atomic(recordPath, asJson(updated), recordRaw);
  return {
    active: hosts.has(owner),
    managed: !!fragment,
    message:
      tr(action === "enable" ? "setup.start" : "setup.disabled", {}, lang) +
      " · " +
      path,
  };
}
