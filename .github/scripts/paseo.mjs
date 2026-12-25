import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkPackage } from "./release.mjs";
import { version } from "./version.mjs";

const listingId = "cozooo/diffreplay";
const packageName = "diffreplay-paseo";
const listingUrl = "https://plugins.paseo.sh/plugins/" + listingId + ".json";

export function checkInstallation(directory, target) {
  const read = (name) => JSON.parse(readFileSync(join(directory, name), "utf8"));
  checkPackage(packageName, target, read("package.json"));
  const manifest = read("paseo-plugin.json");
  if (manifest.id !== "diffreplay" || manifest.name !== "Diff Replay")
    throw Error("Incorrect Paseo plugin identity");
  for (const name of ["index.client.tsx", "index.server.ts", "server/bridge.mjs", "OVERVIEW.md"])
    if (!readFileSync(join(directory, name)).length) throw Error("Empty plugin file: " + name);
}

// Publishing to npm and review by the Paseo directory are separate events.
// Never create another submission when the listing is missing or still on Git.
export function listingStatus(record, target) {
  if (record?.id !== listingId) throw Error("Unexpected Paseo listing ID");
  const artifact = record.artifact;
  if (
    artifact?.kind === "git" &&
    artifact.remote?.replace(/\.git$/, "").toLowerCase() === "https://github.com/cozooo/diffreplay" &&
    artifact.pluginPath === "plugins/paseo"
  ) return "git";
  if (artifact?.kind !== "npm" || artifact.package !== packageName)
    throw Error("Unexpected Paseo listing source");
  const pinned = version("v" + artifact.version);
  if (pinned === target) return "listed";
  return pinned.localeCompare(target, "en", { numeric: true }) < 0 ? "pending" : "newer";
}

export async function checkListing(target, send = fetch) {
  const response = await send(listingUrl, { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error("Paseo directory returned " + response.status);
  return listingStatus(await response.json(), target);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = version(process.env.RELEASE_TAG);
  if (process.argv[2] === "check") {
    checkInstallation(process.argv[3], target);
  } else if (process.argv[2] === "status") {
    const messages = {
      git: "The existing listing still uses Git. Request a one-time source change to npm:" + packageName + ".",
      pending: "Paseo has not listed this release yet. Its npm update checks run separately.",
      listed: "Paseo lists this npm version.",
      newer: "Paseo already lists a newer npm version.",
    };
    let message;
    try {
      message = messages[await checkListing(target)];
    } catch (error) {
      message = "Could not verify the existing listing: " + error.message;
      console.warn("::warning::" + message);
    }
    const summary = `[Paseo · ${listingId}](${listingUrl}) · ${target}: ${message}`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n\n");
  } else {
    throw Error("Expected check or status");
  }
}
