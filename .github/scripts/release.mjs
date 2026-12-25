import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { version } from "./version.mjs";

const project = "CoZooo/DiffReplay";
const registry = "https://registry.npmjs.org/";
const github = "https://api.github.com/repos/" + project;
const cli = "diffreplay-cli.tgz";
// Without ./ npm treats dist/<name> as a GitHub owner/repository.
const tarball = "./dist/" + cli;
export const assets = [
  cli,
  ...["paseo", "orca", "hooks", "antigravity", "codex", "opencode", "pi"].map(
    (p) => "diffreplay-" + p + ".zip",
  ),
];

function summary(message) {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n\n");
}

async function api(path) {
  const response = await fetch(github + path, {
    headers: {
      Authorization: "Bearer " + process.env.GH_TOKEN,
      Accept: "application/vnd.github+json",
    },
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  if (!response.ok) throw Error("GitHub " + path + " returned " + response.status);
  return response.json();
}

export async function verifyRelease(env, read = api) {
  const { GITHUB_REPOSITORY: repo, RELEASE_TAG: tag, RELEASE_SHA: sha } = env;
  version(tag);
  if (repo !== project || !/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid release identity");
  const [latest, commit, metadata] = await Promise.all([
    read("/releases/latest"),
    read("/commits/" + tag),
    read(""),
  ]);
  if (latest.tag_name !== tag || latest.prerelease || latest.draft || commit.sha !== sha)
    throw Error("Only the latest stable release at its original commit can be published.");
  if (!metadata.topics?.includes("orca-plugin") || metadata.private || metadata.fork)
    throw Error("Orca requires the public source repository with the orca-plugin topic.");
  return latest;
}

// Never replace a published file, including on partial retries.
export function missingAssets(release, hashes) {
  return assets.filter((name) => {
    const existing = release.assets.find((a) => a.name === name);
    if (!existing) return true;
    if (existing.state !== "uploaded" || existing.digest !== hashes[name])
      throw Error(
        name +
          " differs from the existing release. Inspect the tag; automatic replacement is disabled.",
      );
    return false;
  });
}

async function upload(release, env) {
  const hashes = Object.fromEntries(
    assets.map((name) => [
      name,
      "sha256:" +
        createHash("sha256")
          .update(readFileSync("dist/" + name))
          .digest("hex"),
    ]),
  );
  const missing = missingAssets(release, hashes);
  if (missing.length) {
    execFileSync(
      "gh",
      ["release", "upload", env.RELEASE_TAG, "--repo", project, ...missing.map((n) => "dist/" + n)],
      { stdio: "inherit" },
    );
    if (missingAssets(await api("/releases/" + release.id), hashes).length)
      throw Error("Missing uploaded files.");
  }
  summary(
    "Verified all " +
      assets.length +
      " release assets (" +
      missing.length +
      " new). [Orca directory](https://orca.dev/plugins/" +
      project +
      ") indexes the tag separately.",
  );
}

export function npmPlan(record, target, integrity) {
  version("v" + target);
  if (!record) return "bootstrap";
  const published = record.versions?.[target];
  if (published) {
    if (published.dist?.integrity !== integrity)
      throw Error("This npm version already exists with different contents.");
    return "published";
  }
  const latest = record["dist-tags"]?.latest;
  if (latest && version("v" + latest).localeCompare(target, "en", { numeric: true }) >= 0)
    throw Error("Refusing to move npm latest backwards.");
  return "publish";
}

function runNpmPublish({ dryRun }) {
  const args = ["publish", tarball, "--ignore-scripts", "--access", "public", "--registry", registry];
  if (dryRun) args.push("--dry-run");
  execFileSync("npm", args, { stdio: "inherit" });
}

async function publishNpm(tag) {
  const target = version(tag);
  const pkg = JSON.parse(execFileSync("tar", ["-xOf", tarball, "package/package.json"]));
  if (
    pkg.name !== "diffreplay-cli" ||
    pkg.private ||
    pkg.version !== target ||
    pkg.bin?.diffreplay !== "cli/index.mjs" ||
    pkg.repository?.url !== "git+https://github.com/" + project + ".git"
  )
    throw Error("Unexpected npm package identity");
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(tarball)).digest("base64");
  const response = await fetch(registry + pkg.name, {
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  if (response.status !== 404 && !response.ok)
    throw Error("npm registry returned " + response.status);
  const plan = npmPlan(response.ok ? await response.json() : null, target, integrity);
  if (plan === "bootstrap") {
    summary(
      "First publication required: download diffreplay-cli.tgz from this release, run `npm publish ./diffreplay-cli.tgz --access public` locally, then configure npm Trusted Publishing for `release.yml`.",
    );
    throw Error("Package not yet registered with npm.");
  }
  if (plan === "publish") runNpmPublish({ dryRun: false });
  summary(
    "npm: diffreplay-cli@" +
      target +
      (plan === "published" ? " already matches the build." : " published."),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "npm-dry-run") {
    runNpmPublish({ dryRun: true });
    process.exit(0);
  }
  const release = await verifyRelease(process.env);
  switch (process.argv[2]) {
    case "assets":
      await upload(release, process.env);
      break;
    case "npm":
      await publishNpm(process.env.RELEASE_TAG);
      break;
    case "verify":
      break;
    default:
      throw Error("Expected assets, npm, npm-dry-run or verify.");
  }
}
