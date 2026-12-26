import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { rememberRelease } from "./agy-releases.mjs";

const sources = [
  "package.json",
  "package-lock.json",
  "plugins/paseo/package.json",
  "plugins/paseo/package-lock.json",
  "plugins/opencode/package.json",
  "plugins/antigravity/plugin.json",
  "plugins/codex/.codex-plugin/plugin.json",
  "plugins/orca/orca-plugin.json",
];
const generated = ["plugin.json", "orca-plugin.json"];

export function version(tag) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag))
    throw Error("Expected a stable vX.Y.Z tag.");
  return tag.slice(1);
}

export function checkVersions(tag) {
  const target = version(tag);
  for (const path of [...sources, ...generated]) {
    const obj = JSON.parse(readFileSync(path));
    if (obj.version !== target || (obj.packages && obj.packages[""]?.version !== target))
      throw Error(
        path +
          " does not match " +
          tag +
          ". Run npm run release:prepare -- " +
          target +
          " before tagging.",
      );
  }
}

export function prepare(input) {
  const tag = input.startsWith("v") ? input : "v" + input;
  const target = version(tag);
  const updates = sources.map((path) => {
    const raw = readFileSync(path, "utf8");
    const obj = JSON.parse(raw);
    if (obj.packages && obj.packages[""]?.version !== obj.version)
      throw Error("Fix the root lockfile entry in " + path);
    // Keep formatting and every dependency version untouched.
    const count = obj.packages ? 2 : 1;
    let index = 0;
    const next = raw.replace(/"version": "[^"]+"/g, (field) =>
      ++index <= count ? '"version": "' + target + '"' : field,
    );
    obj.version = target;
    if (obj.packages) obj.packages[""].version = target;
    if (JSON.stringify(JSON.parse(next)) !== JSON.stringify(obj))
      throw Error("Unexpected version field layout in " + path);
    return [path, next];
  });
  rememberRelease();
  for (const [path, data] of updates) writeFileSync(path, data);
  execFileSync(process.execPath, ["build.mjs"], { stdio: "inherit" });
  checkVersions(tag);
  console.log(
    "Prepared " + tag + ". Review and commit the changes before publishing the GitHub Release.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [arg, tag] = process.argv.slice(2);
  if (arg === "--check") checkVersions(tag);
  else if (arg && !tag) prepare(arg);
  else throw Error("Usage: npm run release:prepare -- X.Y.Z");
}
