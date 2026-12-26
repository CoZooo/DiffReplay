import { randomUUID } from "node:crypto";
import { lstat, readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTree, getNodeValue, applyEdits, modify } from "jsonc-parser";
import { parseDocument, isMap, isSeq } from "yaml";
import { setup, withSetupLock } from "../plugins/orca/antigravity.mjs";
import { tr } from "../plugins/orca/bridge.mjs";

const text = (key, lang) => tr("manage." + key, {}, lang);
const extension = {
  pi: [".pi/agent/settings.json", "extensions", "pi/index.ts"],
  omp: [".omp/agent/config.yml", "extensions", "pi/omp.ts"],
  opencode: [".config/opencode/opencode.json", "plugins", "opencode"],
};
const configBase = () =>
  resolve(process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"), "companions");
async function read(path, lang) {
  try {
    if (!(await lstat(path)).isFile()) throw Error(tr("setup.special", { path }, lang));
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function save(path, prev, content, lang) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + ".diffreplay-" + randomUUID();
  await writeFile(tmp, content, { flag: "wx", mode: 0o600 });
  if ((await read(path, lang)) !== prev) throw Error(tr("setup.changed", {}, lang));
  await rename(tmp, path);
}

function document(raw, key, yaml, lang) {
  const invalid = () => {
    throw Error(text("invalid", lang));
  };
  if (yaml) {
    const doc = parseDocument(raw || "{}");
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) invalid();
    const list = doc.get(key, true);
    if (list !== undefined && !isSeq(list)) invalid();
    return {
      values: list?.items.map((v) => v?.value) || [],
      edit(index, value) {
        if (index < 0) list ? list.add(value) : doc.set(key, [value]);
        else if (value === undefined) list.delete(index);
        else list.set(index, value);
        return String(doc);
      },
    };
  }
  const source = raw ?? "{}";
  const errors = [];
  const tree = parseTree(source, errors, { allowTrailingComma: true });
  if (
    errors.length ||
    tree?.type !== "object" ||
    tree.children.filter((n) => n.children[0].value === key).length > 1
  )
    invalid();
  const values = getNodeValue(tree)[key];
  if (values !== undefined && !Array.isArray(values)) invalid();
  return {
    values: values || [],
    edit(index, value) {
      const path = values ? [key, index] : [key];
      return applyEdits(
        source,
        modify(source, path, values ? value : [value], {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        }),
      );
    },
  };
}

async function native(backend, action, lang) {
  const [relative, key, plugin] = extension[backend];
  let path = join(homedir(), relative);
  if (backend === "opencode") {
    const folder =
      process.env.OPENCODE_CONFIG_DIR ||
      join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
    path = resolve(folder, "opencode.json");
    if ((await read(path + "c", lang)) !== null) {
      if ((await read(path, lang)) !== null) throw Error(text("duplicate", lang));
      path += "c";
    }
  }
  const next = fileURLToPath(new URL("../plugins/" + plugin, import.meta.url));
  const mark = join(configBase(), "cli-" + backend + ".json");
  const [raw, saved] = await Promise.all([read(path, lang), read(mark, lang)]);
  const previous = saved ? JSON.parse(saved) : null;
  const doc = document(raw, key, backend === "omp", lang);
  const old = previous?.path === path ? previous.entry : null;
  const index = old ? doc.values.indexOf(old) : -1;
  const enabled = index >= 0;
  const status = (active) => ({
    active,
    managed: active,
    version: active && action === "status" && old !== next ? previous?.version : undefined,
    needsRefresh: active && action === "status" && old !== next,
    canUpdate: active,
    configPath: path,
    message: text(active ? "enabled" : "off", lang),
  });
  if (action === "status") return status(enabled);
  if (action === "update") {
    if (!enabled) return status(false);
    action = "enable";
  }
  if (previous && !enabled) throw Error(tr("setup.preserved", { path }, lang));
  if (action === "disable" && !enabled) return status(false);
  if (doc.values.some((v, i) => i !== index && (v === next || (old && v === old))))
    throw Error(text("invalid", lang));
  if (action === "enable" && old === next) return status(true);
  const entry = action === "enable" ? next : undefined;
  const content = doc.edit(index, entry);
  const after = document(content, key, backend === "omp", lang);
  if (after.values.includes(next) !== Boolean(entry)) throw Error(text("invalid", lang));
  await mkdir(configBase(), { recursive: true, mode: 0o700 });
  if (raw !== null)
    await writeFile(join(configBase(), backend + "-" + randomUUID() + ".backup"), raw, {
      flag: "wx",
      mode: 0o600,
    });
  await save(path, raw, content, lang);
  const version = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
  await save(mark, saved, JSON.stringify(entry ? { path, entry, version } : null), lang);
  return status(Boolean(entry));
}

let queue = Promise.resolve();
export function manage(backend, action, lang) {
  const job = queue.then(async () => {
    if (
      typeof backend !== "string" ||
      !["enable", "disable", "status", "uninstall", "migrate", "update"].includes(action)
    )
      throw Error(tr("setup.invalid", {}, lang));
    if (backend === "antigravity") return (await import("./agy.mjs")).manageAgy(action, lang);
    if (backend === "codex") return (await import("./codex.mjs")).manageCodex(action, lang);
    if (action === "migrate") throw Error(tr("setup.invalid", {}, lang));
    if (action === "uninstall") action = "disable";
    if (Object.hasOwn(extension, backend)) return native(backend, action, lang);
    if (action === "update") {
      return withSetupLock(backend, async (configure) => {
        const state = await configure("status", lang, "cli");
        if (!state.active || state.blocked || !state.needsRefresh) return state;
        await configure("enable", lang, "cli");
        return configure("status", lang, "cli");
      }, lang);
    }
    return setup(backend, action, lang, "cli");
  });
  queue = job.catch(() => {});
  return job;
}
