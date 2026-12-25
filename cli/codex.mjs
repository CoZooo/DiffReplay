import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withSetupLock } from "../plugins/orca/antigravity.mjs";
import { tr } from "../plugins/orca/bridge.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const pluginId = "diffreplay@cozooo";
const market = "cozooo";
const copy = {
  unavailable: [
    "Codex could not verify the plugin. Check codex plugin list --json.",
    "无法核实 Codex 插件，请检查 codex plugin list --json。",
  ],
  market: [
    "Another marketplace named cozooo is configured. Check codex plugin marketplace list before installing.",
    "已有其他来源的 cozooo 市场。安装前请检查 codex plugin marketplace list。",
  ],
  external: [
    "Installed separately. Manage this plugin in Codex.",
    "此插件由其他入口安装，请在 Codex 中管理。",
  ],
  trust: [
    "Review and trust the Diff Replay commands in Codex /hooks, then restart Codex.",
    "请在 Codex 的 /hooks 中核对并信任 Diff Replay 命令，然后重启 Codex。",
  ],
  migrate: [
    "Previous hooks retained. Run diffreplay migrate codex after trusting the native hooks.",
    "已保留原有钩子。信任原生钩子后运行 diffreplay migrate codex。",
  ],
  remove: ["Native plugin removed.", "已卸载原生插件。"],
  disable: [
    "To disable the native plugin, use Codex’s plugin settings.",
    "如需停用原生插件，请在 Codex 的插件设置中操作。",
  ],
  missing: ["No CLI-managed hooks to migrate.", "没有可迁移的 CLI 托管钩子。"],
  shared: [
    "Another host still manages hooks. Its configuration was preserved.",
    "其他宿主仍在管理钩子，其配置已保留。",
  ],
  held: [
    "No native plugin added. Run diffreplay migrate codex to switch your existing hooks.",
    "已保留现有钩子。如需切换原生插件，请运行 diffreplay migrate codex。",
  ],
  installed: ["The native plugin is installed.", "已安装原生插件。"],
  managed: ["The original CLI hooks are still active.", "原有 CLI 钩子仍然有效。"],
};

const profile = () => resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
function markerPath() {
  const id = createHash("sha256").update(profile()).digest("hex");
  return resolve(
    process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay"),
    "companions",
    "codex-native-" + id + ".json",
  );
}

async function command(executable, ...args) {
  const { stdout } = await exec(executable, ["plugin", ...args, "--json"], {
    cwd: homedir(),
    timeout: 15000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, CODEX_HOME: profile() },
  });
  return JSON.parse(stdout);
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
  if (
    !state.verified ||
    state.pluginId !== pluginId ||
    !state.path ||
    !state.marketplaceSource ||
    resolve(state.marketplaceSource) !== resolve(root) ||
    resolve(state.path) !== resolve(root, "plugins/codex") ||
    !/^[\w.+-]+$/.test(state.version) ||
    /^\.+$/.test(state.version)
  )
    return null;
  const path = join(
    profile(),
    "plugins/cache",
    market,
    "diffreplay",
    state.version,
    ".codex-plugin",
    "plugin.json",
  );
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
  const proc = spawn(executable, ["app-server"], {
    cwd: homedir(),
    env: { ...process.env, CODEX_HOME: profile() },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 8000,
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
      if (message.error) return false;
      if (message.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "hooks/list", params: { cwds: [homedir()] } });
      } else if (message.id === 2) {
        const row = message.result?.data?.[0];
        if (!row || row.errors?.length) return false;
        const hooks = row.hooks.filter((h) => h.source === "plugin" && h.pluginId === pluginId);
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
                h.command?.endsWith(" --native"),
            ),
          )
        );
      }
    }
  } catch {
    return false;
  } finally {
    proc.stdin.end();
  }
  return false;
}

export async function manageCodex(action, lang = "en") {
  const t = (key) => copy[key][lang === "zh" ? 1 : 0];
  if (!["status", "enable", "disable", "uninstall", "migrate"].includes(action))
    throw Error(tr("setup.invalid", {}, lang));
  return withSetupLock("codex", async (configure) => {
    const inspect = () => configure("status", lang, "cli");
    let state = await inspect();
    async function report(note = "", knownTrust) {
      const owned = await ownsPlugin(state);
      const approved =
        knownTrust ?? (state.verified && state.nativeEnabled && (await trusted(state.executable)));
      const canMigrate =
        state.active &&
        !state.unknown &&
        !state.conflict &&
        !state.manual &&
        (!state.native || (owned && state.nativeEnabled));
      const waiting = state.nativeEnabled && state.verified && !approved;
      const messages = [note || (waiting && !state.manual ? t("installed") : state.message)];
      if (state.native && !owned) messages.push(t("external"));
      if (waiting) messages.push(t("trust"));
      if (canMigrate) messages.push(t(state.native ? "migrate" : "held"));
      else if (state.active && waiting) messages.push(t("managed"));
      if (state.shared) messages.push(t("shared"));
      return {
        native: state.native,
        nativeEnabled: state.nativeEnabled,
        trusted: !!approved,
        version: state.version,
        active: !!(state.active || approved),
        managed: owned || state.active,
        blocked: state.blocked || state.managed,
        canEnable: !state.blocked && !state.managed,
        canMigrate,
        canUninstall: state.native ? owned : state.active,
        canDisable: state.active,
        hookActive: state.active,
        message: messages.join(" "),
      };
    }
    if (action === "status") return report();
    if (action === "disable" || action === "uninstall") {
      if (action === "uninstall" && (await ownsPlugin(state))) {
        await command(state.executable, "remove", pluginId);
        state = await inspect();
        if (state.native || state.unknown) throw Error(t("unavailable"));
        return report(t("remove"));
      }
      if (state.active && (action === "disable" || !state.native)) {
        await configure("disable", lang, "cli");
        state = await inspect();
        return report();
      }
      return report(action === "disable" && state.native ? t("disable") : "");
    }
    if (state.unknown || state.conflict || state.manual) return report();
    if (action === "enable" && (state.native || state.managed)) return report();
    if (action === "migrate" && !state.active) return report(t("missing"));
    if (!state.native) {
      const { marketplaces } = await command(state.executable, "marketplace", "list");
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
      if (fresh.blocked || fresh.active !== state.active || fresh.managed !== state.managed)
        throw Error(t("unavailable"));
      const result = await command(state.executable, "add", pluginId);
      state = await inspect();
      if (result.pluginId !== pluginId || !state.verified) throw Error(t("unavailable"));
      await recordOwnership(state);
    }
    if (action === "migrate" && state.active && state.nativeEnabled && (await ownsPlugin(state))) {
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
      state = await inspect();
      return report("", true);
    }
    return report();
  });
}
