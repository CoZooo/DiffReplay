#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { run } from "../plugins/orca/bridge.mjs";
import { parse } from "./commands.mjs";
import { print, safe } from "./output.mjs";
import { language, help } from "./text.mjs";

const argv = process.argv.slice(2);
const args = argv.slice(0, argv.includes("--") ? argv.indexOf("--") : argv.length);
const env = process.env;
const locale = args.includes("--lang")
  ? args[args.indexOf("--lang") + 1]
  : args.find((arg) => arg.startsWith("--lang="))?.slice(7);
const lang = /^zh/i.test(
  locale || env.DIFFREPLAY_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || "en",
)
  ? "zh"
  : "en";
const t = language(lang);
const json = args.includes("--json");

async function execute({ command, root, backend, action, request, port, open }) {
  if (command === "help") return { help: help(t) };
  if (command === "version")
    return { version: JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version };
  if (command === "update") return (await import("./manage.mjs")).update(lang);
  if (backend) return (await import("./manage.mjs")).manage(backend, action, lang);
  if (
    !["overview", "turn-only"].includes(command) &&
    !statSync(root, { throwIfNoEntry: false })?.isDirectory()
  )
    throw Error(t("invalidProject"));
  if (command === "web") {
    const { startWeb } = await import("./web.mjs");
    await startWeb({ root, port, open, lang, json });
    return;
  }
  const read = (q) => run(root, { ...q, lang });
  const result = await read(request);
  if (command === "step" && result.before && result.after)
    result.diff = await read({ op: "diff", target: { stepId: result.id }, detail: true });
  if (result.conflicts?.length) {
    // The core intentionally issues no usable token for conflicting plans.
    delete result.token;
    process.exitCode = 2;
  }
  if (request.op === "history") {
    const { root, project, turnOnly, warnings } = result;
    const key = command === "history" ? "turns" : command;
    return { root, project, turnOnly, warnings, [key]: result[key] };
  }
  return result;
}

try {
  const plan = parse(argv, t);
  const data = await execute(plan);
  if (data !== undefined) {
    if (json) console.log(JSON.stringify(data));
    else print(plan.command, data, t, lang, plan.root);
  }
} catch (error) {
  console.error(json ? JSON.stringify({ error: error.message }) : safe(error.message));
  process.exitCode = 1;
}
