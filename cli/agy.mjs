import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withSetupLock } from "../plugins/orca/antigravity.mjs";

const run = promisify(execFile);
const folder = fileURLToPath(new URL("../plugins/antigravity", import.meta.url));
const messages = {
  failed: [
    "Antigravity did not confirm the change. Run agy plugin list and refresh.",
    "Antigravity 未确认操作结果，请用 agy plugin list 核对并刷新。",
  ],
  inactive: ["The native plugin is disabled.", "原生插件已停用。"],
  active: ["The native plugin is enabled.", "原生插件已启用。"],
  removed: [
    "Native plugin uninstalled. Saved history is unchanged.",
    "已卸载原生插件，历史记录保留。",
  ],
  migrate: [
    "Managed hooks are installed. To switch to the native plugin, use diffreplay migrate antigravity.",
    "当前使用托管钩子。运行 diffreplay migrate antigravity 可切换到原生插件。",
  ],
  shared: [
    "Another host also manages these hooks. Disable its Antigravity hooks first.",
    "其他宿主也在使用这些钩子。请先在对应宿主中停用 Antigravity 增强记录。",
  ],
  notManaged: ["No standalone hooks to migrate.", "没有需要切换的独立托管钩子。"],
  verify: [
    "Unable to verify the native plugin. Existing hooks were kept.",
    "无法验证原生插件，已保留原有钩子。",
  ],
  restart: ["Restart agy to apply the change.", "请重启 agy 使改动生效。"],
};
export function manageAgy(action, lang) {
  const t = (key) => messages[key][lang === "zh" ? 1 : 0];
  return withSetupLock("antigravity", async (configure) => {
    const inspect = () => configure("status", lang, "cli");
    let state = await inspect();
    const report = (note) => {
      const verified = state.native && state.verified;
      const conflict = state.unknown || state.conflict || state.manual;
      const canMigrate = !!(state.active && !state.shared && !conflict);
      const canEnable = !!(!conflict && !state.managed && !state.nativeEnabled);
      const message =
        note ||
        (state.shared
          ? t("shared")
          : canMigrate
            ? t("migrate")
            : verified && !conflict
              ? t(state.nativeEnabled ? "active" : "inactive")
              : state.message);
      return {
        native: state.native,
        nativeEnabled: state.nativeEnabled,
        active: Boolean(state.active || (verified && state.nativeEnabled)),
        managed: Boolean(verified || state.active),
        version: state.version,
        blocked: Boolean(conflict || state.managed),
        canEnable,
        canMigrate,
        canUninstall: !!(verified || state.active),
        canDisable: !!(verified && state.nativeEnabled),
        hookActive: state.active,
        message,
      };
    };
    if (action === "status") return report();
    if (state.unknown || state.conflict) return report();
    if (action === "migrate" && (!state.active || state.shared || state.manual))
      return report(state.shared ? t("shared") : state.manual ? state.message : t("notManaged"));
    if (action === "enable" && (state.managed || state.manual || state.nativeEnabled))
      return report();
    if ((action === "disable" || action === "uninstall") && !state.native && state.active) {
      await configure("disable", lang, "cli");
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
      const command =
        action === "migrate" || action === "enable"
          ? state.native
            ? "enable"
            : "install"
          : action;
      if (!state.executable) return report();
      if (!(command === "enable" && state.nativeEnabled)) {
        try {
          await run(
            state.executable,
            ["plugin", command, command === "install" ? folder : "diffreplay"],
            {
              cwd: homedir(),
              timeout: 20000,
              maxBuffer: 1024 * 1024,
              env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
            },
          );
        } catch {
          throw Error(t("failed"));
        }
      }
      state = await inspect();
      if (state.unknown || state.conflict) throw Error(t("failed"));
      if (command === "uninstall") {
        if (state.native) throw Error(t("failed"));
        return report(t("removed") + " " + t("restart"));
      }
      if (!state.verified || state.nativeEnabled !== (command !== "disable"))
        throw Error(t(action === "migrate" ? "verify" : "failed"));
      if (action === "migrate") {
        if (!state.active || state.shared || state.manual) throw Error(t("verify"));
        await configure("disable", lang, "cli");
        state = await inspect();
      }
      return report(t(state.nativeEnabled ? "active" : "inactive") + " " + t("restart"));
    }
    throw Error(t("failed"));
  });
}
