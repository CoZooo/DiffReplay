import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { codexRequest, withSetupLock } from "../plugins/orca/antigravity.mjs";
import { tr } from "../plugins/orca/bridge.mjs";
import { isNewer, stable } from "./versions.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const pluginId = "diffreplay@cozooo";
const market = "cozooo";

// Paseo and Orca hooks are scoped to their own launches. Installing a
// terminal plugin must not detach either host or replace its hooks.
function canInstall(state) {
  return !state.blocked && !state.active && (!state.managed || state.hostHooks);
}

const profile = () => resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
const cache = () => join(profile(), "plugins/cache", market, "diffreplay");
const manifest = ".codex-plugin/plugin.json";
const sourceRoot = resolve(root, "plugins/codex");

function bundled(state) {
  return (
    state.verified &&
    state.pluginId === pluginId &&
    state.path === sourceRoot &&
    state.marketplaceSource === resolve(root)
  );
}

// npm 会先更新本地市场。此时 plugin/installed 的 localVersion 指向市场里的新版本。
async function installed(state, command) {
  if (!state.native || !state.verified || state.pluginId !== pluginId) return state;
  try {
    const entries = await readdir(cache(), { withFileTypes: true });
    const dirs = entries.filter((entry) => entry.isDirectory());
    if (dirs.length === 1 && stable(dirs[0].name)) {
      const version = dirs[0].name;
      const path = join(cache(), version, manifest);
      if (!(await lstat(path)).isFile()) return state;
      const data = JSON.parse(await readFile(path, "utf8"));
      if (data.version === version && data.name === "diffreplay")
        return { ...state, version, cacheVerified: entries.length === 1 };
    }
  } catch {}
  const row = await listed(state, command).catch(() => null);
  return row ? { ...state, version: row.version } : state;
}

async function listed(state, command) {
  const result = await command(state.executable, "list", "--marketplace", market);
  const matches = result.installed?.filter((r) => r.pluginId === pluginId);
  return matches?.length === 1 ? matches[0] : null;
}

function updatable(state, owned) {
  return !!(
    owned &&
    bundled(state) &&
    state.cacheVerified &&
    state.nativeEnabled &&
    !state.manual &&
    !state.conflict &&
    !state.unknown &&
    !state.active
  );
}

function markerPath() {
  const id = createHash("sha256").update(profile()).digest("hex");
  return resolve(
    process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"),
    "companions",
    "codex-native-" + id + ".json",
  );
}

function official(source) {
  return (
    typeof source === "string" &&
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?cozooo\/diffreplay(?:\.git)?\/?$/i.test(
      source,
    )
  );
}

// For offline installs, verify the exact installation, not just a plugin
// name. Don't remove an unrelated local plugin in the same namespace.
async function receipt(state) {
  if (!bundled(state) || !stable(state.version))
    return null;
  const path = join(cache(), state.version, manifest);
  try {
    const info = await lstat(path);
    if (!info.isFile()) return null;
    return JSON.stringify({
      path: state.path,
      version: state.version,
      dev: info.dev,
      ino: info.ino,
      created: info.birthtimeMs,
    });
  } catch {
    return null;
  }
}

async function ownsPlugin(state) {
  if (state.verified && state.pluginId === pluginId && official(state.marketplaceSource))
    return true;
  const stamp = await receipt(state);
  if (!stamp) return false;
  try {
    const marker = markerPath();
    return (await lstat(marker)).isFile() && (await readFile(marker, "utf8")) === stamp;
  } catch {
    return false;
  }
}

async function recordOwnership(state) {
  const stamp = await receipt(state);
  if (!stamp) return;
  const marker = markerPath(),
    temp = marker + "." + randomUUID();
  await writeFile(temp, stamp, { flag: "wx", mode: 0o600 });
  await rename(temp, marker);
}

// Plugin enabled does not imply that its commands were approved. Query
// Codex's own effective metadata; never write a trusted_hash for the user.
async function trusted(executable) {
  const result = await codexRequest(executable, "hooks/list");
  const row = result?.data?.[0];
  if (!Array.isArray(row?.hooks) || row.errors?.length) return false;
  const hooks = row.hooks.filter((h) => h?.source === "plugin" && h.pluginId === pluginId);
  const events = [
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "stop",
    "interrupt",
    "subagentStart",
    "subagentStop",
  ];
  return (
    hooks.length === events.length &&
    events.every((event) =>
      hooks.some(
        (h) =>
          h.eventName === event &&
          h.enabled &&
          ["trusted", "managed"].includes(h.trustStatus) &&
          typeof h.command === "string" &&
          h.command.endsWith(" --native"),
      ),
    )
  );
}

export async function manageCodex(action, lang) {
  const t = (key) => tr("codex." + key, {}, lang);
  async function command(executable, ...args) {
    try {
      const { stdout } = await exec(executable, ["plugin", ...args, "--json"], {
        cwd: homedir(),
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, CODEX_HOME: profile() },
      });
      return JSON.parse(stdout);
    } catch (cause) {
      throw new Error(t("unavailable"), { cause });
    }
  }
  if (!["status", "enable", "disable", "uninstall", "migrate", "update"].includes(action))
    throw Error(tr("setup.invalid", {}, lang));
  return withSetupLock(
    "codex",
    async (configure) => {
      const inspect = async () => installed(await configure("status", lang, "cli"), command);
      let state = await inspect();
      let changed = false;
      async function report(note = "", knownTrust) {
        const owned = await ownsPlugin(state);
        const approved =
          knownTrust ??
          (state.verified && state.nativeEnabled && (await trusted(state.executable)));
        const canMigrate =
          state.active &&
          !state.unknown &&
          !state.conflict &&
          !state.manual &&
          (!state.native || (owned && state.nativeEnabled));
        const waiting = state.nativeEnabled && state.verified && !approved;
        const problem = state.unknown || state.conflict || state.manual;
        let message = state.message;
        if (!problem) {
          if (note) message = note;
          else if (waiting) message = t("trust");
          else if (canMigrate) message = t(state.native ? "migrate" : "held");
          else if (state.native && !owned) message = t("external");
        }
        return {
          changed,
          shared: state.shared,
          unknown: !!state.unknown,
          conflict: !!state.conflict,
          manual: state.manual,
          reason: state.reason,
          configPath: state.configPath,
          native: state.native,
          nativeEnabled: state.nativeEnabled,
          trusted: !!approved,
          version: state.version,
          active: !!(state.active || approved),
          managed: owned || state.active,
          blocked: !canInstall(state),
          canEnable: canInstall(state),
          canUpdate: updatable(state, owned),
          canMigrate,
          canUninstall: state.native ? owned : state.active,
          canDisable: state.active,
          hookActive: state.active,
          message,
        };
      }
      if (action === "status" || state.unknown || state.conflict) return report();
      if (action === "update") {
        if (!updatable(state, await ownsPlugin(state))) return report();
        try {
          const target = JSON.parse(await readFile(join(sourceRoot, manifest), "utf8"));
          if (target.name !== "diffreplay" || !stable(target.version)) throw Error(t("unavailable"));
          if (!isNewer(target.version, state.version)) return report();
          const row = await listed(state, command);
          if (
            row?.version !== state.version ||
            row.enabled !== true ||
            row.installed !== true ||
            row.source?.path !== sourceRoot ||
            row.marketplaceSource?.sourceType !== "local" ||
            row.marketplaceSource.source !== state.marketplaceSource ||
            !(await ownsPlugin(state))
          )
            throw Error(t("unavailable"));
          // 原生命令会启用插件，所以只更新刚核实过的已启用项，不先卸载。
          const result = await command(state.executable, "add", pluginId);
          state = await inspect();
          if (
            result.pluginId !== pluginId ||
            result.version !== target.version ||
            state.version !== target.version ||
            !state.nativeEnabled ||
            !state.cacheVerified ||
            !bundled(state)
          )
            throw Error(t("unavailable"));
          await recordOwnership(state);
        } catch {
          state = await inspect();
          return { ...(await report(t("unavailable"))), failed: true };
        }
        changed = true;
        const approved = await trusted(state.executable);
        return report(approved ? t("updated") : t("trust"), approved);
      }
      if (action === "disable" || action === "uninstall") {
        if (action === "uninstall" && (await ownsPlugin(state))) {
          await command(state.executable, "remove", pluginId);
          changed = true;
          state = await inspect();
          if (state.native || state.unknown) throw Error(t("unavailable"));
          return report(t("remove"));
        }
        if (state.active && (action === "disable" || !state.native)) {
          await configure("disable", lang, "cli");
          changed = true;
          state = await inspect();
          return report();
        }
        return report(action === "disable" && state.native ? t("disable") : "");
      }
      if (state.manual) return report();
      if (action === "enable" && !canInstall(state)) return report();
      if (action === "migrate" && !state.active) return report(t("missing"));
      if (!state.native) {
        const { marketplaces } = await command(state.executable, "marketplace", "list");
        if (!Array.isArray(marketplaces)) throw Error(t("unavailable"));
        const existing = marketplaces.filter((m) => m.name === market);
        const github =
          existing[0]?.marketplaceSource?.sourceType === "git" &&
          official(existing[0]?.marketplaceSource?.source);
        if (
          existing.length &&
          (existing.length !== 1 ||
            (!github &&
              (existing[0].marketplaceSource?.sourceType !== "local" ||
                !existing[0].root ||
                resolve(existing[0].root) !== resolve(root))))
        )
          throw Error(t("market"));
        if (!existing.length) {
          const added = await command(state.executable, "marketplace", "add", resolve(root));
          if (added.marketplaceName !== market || resolve(added.installedRoot) !== resolve(root))
            throw Error(t("market"));
        }
        const fresh = await inspect();
        if (
          fresh.blocked ||
          fresh.active !== state.active ||
          fresh.managed !== state.managed ||
          (action === "enable" && !canInstall(fresh))
        )
          throw Error(t("unavailable"));
        const result = await command(state.executable, "add", pluginId);
        changed = true;
        state = await inspect();
        if (result.pluginId !== pluginId || !state.verified) throw Error(t("unavailable"));
        await recordOwnership(state);
      }
      if (
        action === "migrate" &&
        state.active &&
        state.nativeEnabled &&
        (await ownsPlugin(state))
      ) {
        if (!(await trusted(state.executable))) return report("", false);
        const current = await inspect();
        if (
          !(await ownsPlugin(current)) ||
          !current.nativeEnabled ||
          current.manual ||
          current.path !== state.path ||
          current.version !== state.version
        )
          throw Error(t("unavailable"));
        await configure("disable", lang, "cli");
        changed = true;
        state = await inspect();
        return report("", true);
      }
      return report();
    },
    lang,
  );
}
