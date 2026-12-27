import { execFileSync } from "node:child_process";

function check(bin, ...args) {
  execFileSync(bin, args, { stdio: "inherit" });
}

check(process.execPath, "build.mjs");
check("python3", "-B", "-m", "unittest", "discover", "-s", "tests", "-v");
check("npm", "--prefix", "plugins/paseo", "run", "typecheck");
// 在 Paseo 里运行测试时，宿主的采集标记会让独立钩子跳过测试事件。
delete process.env.DIFFREPLAY_HOST_CAPTURE;
check(
  process.execPath,
  "--test",
  "tests/bridge.test.mjs",
  "tests/release.test.mjs",
  "tests/release-paseo.test.mjs",
  "tests/cli.test.mjs",
  "tests/mcp.test.mjs",
  "tests/web.test.mjs",
  "tests/manage.test.mjs",
  "tests/updates.test.mjs",
  "tests/codex-management.test.mjs",
  "tests/agy-management.test.mjs",
  "tests/languages.test.mjs",
  "tests/opencode.test.mjs",
  "tests/paseo-ui.cjs",
  "tests/paseo-backends.cjs",
  "tests/hooks.test.mjs",
  "tests/setup.test.mjs",
  "tests/orca-panel.mjs",
  "tests/acp.test.mjs",
  "tests/pi.test.mjs",
);
check(process.execPath, "plugins/orca/structured-check.mjs");
for (const action of ["validate", "check", "test"]) {
  check(
    process.env.ORCA_CLI_COMMAND ||
      (process.platform === "linux" ? "orca-ide" : "orca"),
    "plugin",
    action,
    "plugins/orca",
    "--json",
  );
}
