#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { locale, run } from "../plugins/orca/bridge.mjs";
import { parse } from "./commands.mjs";
import { print, safe } from "./output.mjs";
import { language, help } from "./text.mjs";

const argv = process.argv.slice(2);
const args = argv.slice(0, argv.includes("--") ? argv.indexOf("--") : argv.length);
const preferred = args.includes("--lang")
  ? args[args.indexOf("--lang") + 1]
  : args.find((arg) => arg.startsWith("--lang="))?.slice(7);
const lang = locale(preferred);
const t = language(lang);
const json = args.includes("--json");

async function execute({ command, root, backend, action, request, port, open, allowWrite, target, check }) {
  if (command === "help") return { help: help(t) };
  if (command === "version")
    return { version: JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version };
  if (command === "update") {
    const data = await (await import("./updates.mjs")).update({ check, target, lang });
    if (data.items.some(item => item.state === "failed" ||
      (target === item.id && ["unknown", "missing", "external"].includes(item.state) &&
       !["duplicate", "merged"].includes(item.hookStatus)))) process.exitCode = 1;
    return data;
  }
  if (backend) return (await import("./manage.mjs")).manage(backend, action, lang);
  if (
    !["overview", "turn-only"].includes(command) &&
    !statSync(root, { throwIfNoEntry: false })?.isDirectory()
  )
    throw Error(t("invalidProject"));
  if (command === "web") {
    const { startWeb } = await import("./web.mjs");
    await startWeb({ root, port, open, lang: preferred, json });
    return;
  }
  if (command === "mcp") {
    const { serve } = await import("./mcp.mjs");
    const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
    const skill = readFileSync(new URL("../skills/diffreplay/SKILL.md", import.meta.url), "utf8");
    await serve({ root, allowWrite, lang, t, run, version, skill });
    return;
  }
  if (command === "skill") {
    const { installSkill } = await import("./skill.mjs");
    return installSkill(root, t);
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
