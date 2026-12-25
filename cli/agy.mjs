import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tr, withSetupLock } from "../plugins/orca/antigravity.mjs";

const run = promisify(execFile);
const folder = fileURLToPath(new URL("../plugins/antigravity", import.meta.url));
export function manageAgy(action, lang) {
  const t = (key) => tr("agy." + key, {}, lang);
  return withSetupLock(
    "antigravity",
    async (configure) => {
      const inspect = () => configure("status", lang, "cli");
      let state = await inspect();
      let changed = false;
      const report = (note) => {
        const verified = state.native && state.verified;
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
            changed = true;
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
