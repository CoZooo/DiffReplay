import { copy } from "../shared/locales/translate";
import { access, constants } from "node:fs/promises";
import { isAbsolute, basename } from "node:path";
import type { PluginHookContext, PluginLaunchWrap, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { materialize } from "./bridge.mjs";

// Paseo wraps ACP terminals and stdio MCP hosts too. Use literal shell code
// with positional arguments only; unrelated programs keep their PID and IO.
const selectHarness = `
node=$1
proxy=$2
provider=$3
agent=$4
root=$5
shift 5
case "$1" in
  agy|*/agy|antigravity|*/antigravity)
    if [ "$2" = acp ] && [ -x "$node" ] && [ -r "$proxy" ]; then
      exec "$node" "$proxy" --platform paseo --backend "$provider" --prepare-only "$agent" --cwd "$root" -- "$@"
    fi ;;
esac
exec "$@"
`;

export async function nodeExecutable() {
  // Electron's executable isn't a standalone Node launch command. Prefer
  // the runtime running this plugin, then known absolute GUI install paths.
  const candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  if (!process.versions.electron && /^node(js)?$/.test(basename(process.execPath)))
    candidates.unshift(process.execPath);
  for (const exe of candidates) {
    if (
      await access(exe, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return exe;
  }
}

export async function antigravityWrap(
  request: PluginSessionOpenRequest,
  paseo: PluginHookContext["paseo"],
): Promise<PluginLaunchWrap | undefined> {
  if (
    request.wrap ||
    request.purpose !== "interactive" ||
    process.platform === "win32" ||
    !["antigravity", "agy"].includes(request.provider)
  )
    return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await Promise.race([
      paseo.providers.snapshot(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1500);
      }),
    ]);
    if (!snapshot?.entries.some((e) => e.provider === request.provider && e.launchWrap === true)) return;
    const node = await nodeExecutable();
    if (!node) return;
    const script = await materialize();
    if (!isAbsolute(script)) return;
    return [
      "/bin/sh",
      "-c",
      selectHarness,
      "diffreplay",
      node,
      script,
      request.provider,
      request.agentId,
      request.cwd,
    ];
  } catch {
    console.warn(copy.en("error.preflight"));
  } finally {
    clearTimeout(timer);
  }
}
