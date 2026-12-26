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

const run = promisify(execFile);
const folder = fileURLToPath(new URL("../plugins/antigravity", import.meta.url));
const records = () =>
  resolve(process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"), "companions");
const hash = (value) => createHash("sha256").update(value).digest("hex");

// 这些 npm 版本没有安装凭据。agy 只记录来源目录名，须同时核对完整内容。
const legacy = {
  "1.0.1": "bc6ecd53566f89c9ccfbee86ee4a6f6f7dfed2d4fa74f0b8811b0c98ef6e6e8a",
  "1.0.2": "3e2c9d7887f14c1bc39198d6512bfffd0629d09121eda97db5d98fa674350a13",
  "1.0.3": "2d3e6573af2ea2f6439eeac1d8fe2e572143bc72bb353cc920de0bca5ceb6a73",
};

async function fingerprint(dir) {
  if (!(await lstat(dir)).isDirectory()) return null;
  const entries = (await readdir(dir, { recursive: true })).sort();
  if (entries.length > 64) return null;
  const hashes = [];
  for (const name of entries) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isDirectory() && entries.some((entry) => entry.startsWith(name + "/"))) continue;
    if (!info.isFile() || info.size > 8 * 1024 * 1024) return null;
    hashes.push([name, hash(await readFile(path))]);
  }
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
    const digest = await fingerprint(path);
    if (!digest) return null;
    const marker = join(records(), "antigravity-native-" + hash(path) + ".json");
    const stamp = JSON.stringify({
      path,
      digest,
      dev: info.dev,
      ino: info.ino,
      created: info.birthtimeMs,
    });
    let owned = false,
      explicitOnly = false;
    try {
      owned = (await lstat(marker)).isFile() && (await readFile(marker, "utf8")) === stamp;
    } catch (error) {
      if (error.code !== "ENOENT") return null;
      explicitOnly = legacy[state.version] === digest;
    }
    return { path, digest, marker, stamp, owned, explicitOnly };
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
  return !!((item?.owned || item?.explicitOnly) && !state.manual && !state.managed);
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
          explicitOnly: !!item?.explicitOnly,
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
          (await fingerprint(backup)) !== original.digest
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
                (await fingerprint(backup)) !== original.digest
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
