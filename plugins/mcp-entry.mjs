import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { run, locale } from "./bridge.mjs";

const translations = "__MCP_COPY__";
export const skill = "__MCP_SKILL__";
const version = "__MCP_VERSION__";
export const translator = (lang) => (key) => translations[key]?.[lang === "zh" ? 1 : 0] ?? key;

export async function startPlugin(argv = process.argv.slice(2)) {
  const lang = locale();
  const t = translator(lang);
  let root = process.cwd();
  let allowWrite = process.env.DIFFREPLAY_MCP_WRITE === "1";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--project" && argv[i + 1] && !argv[i + 1].startsWith("-"))
      root = resolve(argv[++i]);
    else if (argv[i] === "--allow-write") allowWrite = true;
    else if (argv[i] === "--read-only") allowWrite = false;
    else throw Error(t("mcp.failure"));
  }
  const folder = dirname(fileURLToPath(import.meta.url));
  const here = realpathSync(root);
  if (here === folder || (basename(folder) === "scripts" && here === dirname(folder)) ||
      (process.env.PLUGIN_ROOT && here === resolve(process.env.PLUGIN_ROOT)))
    throw Error(t("mcp.project"));
  await serve({ root, allowWrite, lang, t, run, version, skill });
}

function entrypoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (entrypoint()) {
  startPlugin().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
