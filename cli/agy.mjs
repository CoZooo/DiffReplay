import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tr, withSetupLock } from "../plugins/orca/antigravity.mjs";
import { isNewer, stable } from "./versions.mjs";
import { releases } from "./agy-releases.mjs";

const run = promisify(execFile);
const folder = fileURLToPath(new URL("../plugins/antigravity", import.meta.url));
const records = () =>
  resolve(process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"), "companions");
const hash = (value) => createHash("sha256").update(value).digest("hex");

async function fingerprint(dir, repo = false) {
  if (!(await lstat(dir)).isDirectory()) return null;
  let budget = repo ? 1024 : 64,
    remaining = (repo ? 64 : 8) * 1024 * 1024;
  const files = [];
  // agy 从 GitHub 安装时会保留整个仓库。只读文件核对，不运行安装目录里的 Git 命令。
  async function scan(relative) {
    const entries = await readdir(join(dir, relative), { withFileTypes: true });
    if (!entries.length && !relative.startsWith(".git/")) return false;
    if ((budget -= entries.length) < 0) return false;
    for (const entry of entries) {
      const name = join(relative, entry.name);
      if (entry.isDirectory()) {
        if (name === ".git" && !repo) return false;
        if (!(await scan(name))) return false;
      } else if (entry.isFile()) {
        const info = await lstat(join(dir, name));
        if (!info.isFile() || (remaining -= info.size) < 0) return false;
        if (!name.startsWith(".git/")) files.push(name);
      } else return false;
    }
    return true;
  }
  if (!(await scan(""))) return null;
  const hashes = [];
  for (const name of files.sort()) hashes.push([name, hash(await readFile(join(dir, name)))]);
  return hash(JSON.stringify(hashes));
}

async function installation(state) {
  if (
    !state.verified ||
    state.unknown ||
    state.conflict ||
    state.agySource !== "antigravity" ||
    !stable(state.version) ||
    !state.path
  )
    return null;
  try {
    const expected = resolve(homedir(), ".gemini/config/plugins/diffreplay");
    const path = join(await realpath(homedir()), ".gemini/config/plugins/diffreplay");
    if (![path, expected].includes(state.path) || (await realpath(state.path)) !== path)
      return null;
    const manifest = join(path, "plugin.json");
    const info = await lstat(manifest);
    if (!info.isFile()) return null;
    const plugin = JSON.parse(await readFile(manifest, "utf8"));
    if (plugin.name !== "diffreplay" || plugin.version !== state.version) return null;
    const repo = plugin.logo === "plugins/orca/assets/icon.png";
    const digest = await fingerprint(path, repo);
    if (!digest) return null;
    const marker = join(records(), "antigravity-native-" + hash(path) + ".json");
    const stamp = JSON.stringify({
      path,
      digest,
      dev: info.dev,
      ino: info.ino,
      created: info.birthtimeMs,
    });
    let owned = false;
    try {
      owned = (await lstat(marker)).isFile() && (await readFile(marker, "utf8")) === stamp;
    } catch (error) {
      if (error.code !== "ENOENT") return null;
    }
    const known = releases[state.version];
    const official = repo
      ? known?.repo === digest
      : known?.plugin === digest || known?.zip === digest || digest === (await fingerprint(folder));
    return { path, digest, marker, stamp, owned, official, repo };
  } catch {
    return null;
  }
}

async function record({ marker, stamp }) {
  const temp = marker + "." + randomUUID();
  await writeFile(temp, stamp, { flag: "wx", mode: 0o600 });
  await rename(temp, marker);
}

function canUpdate(state, item) {
  return !!((item?.owned || item?.official) && !state.manual && !state.managed);
}

function command(executable, action, target = "diffreplay") {
  return run(executable, ["plugin", action, target], {
    cwd: homedir(),
    timeout: 20000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
  });
}

export function manageAgy(action, lang) {
  const t = (key, params = {}) => tr("agy." + key, params, lang);
  return withSetupLock(
    "antigravity",
    async (configure) => {
      const inspect = () => configure("status", lang, "cli");
      let state = await inspect();
      let changed = false;
      const report = async (note) => {
        const verified = state.native && state.verified;
        const item = await installation(state);
        const conflict = state.unknown || state.conflict || state.manual;
        const canMigrate = !!(state.active && !state.shared && !conflict);
        const canEnable = !!(!conflict && !state.managed && !state.nativeEnabled);
        const message =
          note ||
          (conflict
            ? state.message
            : state.shared
              ? state.sharedMessage
              : canMigrate
                ? t("migrate")
                : verified && !conflict
                  ? t(state.nativeEnabled ? "active" : "inactive")
                  : state.message);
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
          active: Boolean(state.active || (verified && state.nativeEnabled)),
          managed: Boolean(verified || state.active),
          version: state.version,
          blocked: Boolean(conflict || state.managed),
          canEnable,
          canUpdate: canUpdate(state, item),
          canMigrate,
          canUninstall: !!(verified || state.active),
          canDisable: !!(verified && state.nativeEnabled),
          hookActive: state.active,
          message,
        };
      };
      if (action === "status") return report();
      if (state.unknown || state.conflict) return report();
      if (action === "update") {
        const original = await installation(state);
        if (!canUpdate(state, original))
          return report(
            state.native && !state.manual && !state.managed ? t("external") : undefined,
          );
        const target = JSON.parse(await readFile(join(folder, "plugin.json"), "utf8"));
        if (target.name !== "diffreplay" || !isNewer(target.version, state.version))
          return report();
        const expected = await fingerprint(folder);
        if (!expected) throw Error(t("failed"));
        const { executable, nativeEnabled } = state;
        const backup = join(await mkdtemp(join(records(), "agy-backup-")), "antigravity");
        await cp(original.path, backup, { recursive: true, errorOnExist: true, force: false });
        const fresh = await inspect();
        const current = await installation(fresh);
        if (
          !canUpdate(fresh, current) ||
          fresh.nativeEnabled !== nativeEnabled ||
          fresh.executable !== executable ||
          current.stamp !== original.stamp ||
          (await fingerprint(backup, original.repo)) !== original.digest
        )
          throw Error(t("failed"));
        const replace = async (source, digest) => {
          await command(executable, "install", source);
          state = await inspect();
          let item = await installation(state);
          if (item?.digest !== digest) throw Error(t("failed"));
          if (nativeEnabled !== state.nativeEnabled) {
            await command(executable, nativeEnabled ? "enable" : "disable");
            state = await inspect();
            item = await installation(state);
            if (item?.digest !== digest || state.nativeEnabled !== nativeEnabled)
              throw Error(t("failed"));
          }
          return item;
        };
        try {
          const updated = await replace(folder, expected);
          await record(updated);
        } catch (error) {
          try {
            const current = await inspect();
            const item = await installation(current);
            if (item?.stamp !== original.stamp || current.nativeEnabled !== nativeEnabled) {
              // 只回装本次写入的版本，不能覆盖升级期间其他来源刚放入的文件。
              if (
                current.conflict ||
                current.unknown ||
                current.executable !== executable ||
                (current.native && ![expected, original.digest].includes(item?.digest)) ||
                (await fingerprint(backup, original.repo)) !== original.digest
              )
                throw error;
              const restored = await replace(backup, original.digest);
              if (original.owned) await record(restored);
            }
          } catch {
            throw Error(t("restoreFailed", { path: backup }), { cause: error });
          }
          throw Error(t("failedUpdate"), { cause: error });
        }
        changed = true;
        return report(t("updated") + " " + t("restart"));
      }
      if (action === "migrate" && (!state.active || state.shared || state.manual))
        return report(
          state.manual ? state.message : state.shared ? state.sharedMessage : t("notManaged"),
        );
      if (action === "enable" && (state.managed || state.manual || state.nativeEnabled))
        return report();
      if ((action === "disable" || action === "uninstall") && !state.native && state.active) {
        await configure("disable", lang, "cli");
        changed = true;
        state = await inspect();
        return report();
      }
      if ((action === "disable" || action === "uninstall") && !state.verified) return report();
      if (action === "disable" && !state.nativeEnabled) return report();
      if (
        action === "enable" ||
        action === "migrate" ||
        action === "disable" ||
        action === "uninstall"
      ) {
        const operation =
          action === "migrate" || action === "enable"
            ? state.native
              ? "enable"
              : "install"
            : action;
        if (!state.executable) return report();
        if (!(operation === "enable" && state.nativeEnabled)) {
          try {
            await command(
              state.executable,
              operation,
              operation === "install" ? folder : "diffreplay",
            );
            changed = true;
          } catch {
            throw Error(t("failed"));
          }
        }
        state = await inspect();
        if (state.unknown || state.conflict) throw Error(t("failed"));
        if (operation === "uninstall") {
          if (state.native) throw Error(t("failed"));
          return report(t("removed") + " " + t("restart"));
        }
        if (!state.verified || state.nativeEnabled !== (operation !== "disable"))
          throw Error(t(action === "migrate" ? "verify" : "failed"));
        if (operation === "install") {
          const item = await installation(state);
          if (item && item.digest === (await fingerprint(folder))) await record(item);
        }
        if (action === "migrate") {
          if (!state.active || state.shared || state.manual) throw Error(t("verify"));
          await configure("disable", lang, "cli");
          changed = true;
          state = await inspect();
        }
        return report(t(state.nativeEnabled ? "active" : "inactive") + " " + t("restart"));
      }
      throw Error(t("failed"));
    },
    lang,
  );
}
