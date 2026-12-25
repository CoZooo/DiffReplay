import test from "node:test";
import assert from "node:assert/strict";
import { assets, missingAssets, npmPlan, verifyRelease } from "../.github/scripts/release.mjs";
import { checkVersions, version } from "../.github/scripts/version.mjs";
import { readFileSync } from "node:fs";

const repo = { topics: ["orca-plugin"], private: false, fork: false };
const sha = "a".repeat(40);
const tag = "v1.2.3";
const env = { GITHUB_REPOSITORY: "CoZooo/DiffReplay", RELEASE_TAG: tag, RELEASE_SHA: sha };
const release = { tag_name: tag, prerelease: false, draft: false };
const read =
  (current = release, commit = sha, metadata = repo) =>
  async (url) =>
    ({ "": metadata, "/releases/latest": current, ["/commits/" + tag]: { sha: commit } })[url];

test("all package, lock and host versions match a stable tag", () => {
  const pkg = JSON.parse(readFileSync("package.json"));
  checkVersions("v" + pkg.version);
  assert.throws(() =>
    checkVersions(
      "v" +
        pkg.version
          .split(".")
          .map((n) => +n + 1)
          .join("."),
    ),
  );
  for (const invalid of [
    "1.2.3",
    "v01.2.3",
    "v1.2.3-beta",
    "v1.0.0+build",
    "master",
    "v1.0.0/other",
  ])
    assert.throws(() => version(invalid));
});

test("do not release on a moved tag, stale release, prerelease or ineligible Orca repository", async () => {
  assert.equal(await verifyRelease(env, read()), release);
  for (const api of [
    read({ ...release, tag_name: "v1.2.4" }),
    read({ ...release, prerelease: true }),
    read({ ...release, draft: true }),
    read(release, "b".repeat(40)),
    read(release, sha, { ...repo, topics: [] }),
    read(release, sha, { ...repo, fork: true }),
  ])
    await assert.rejects(verifyRelease(env, api));
  await assert.rejects(verifyRelease({ ...env, GITHUB_REPOSITORY: "someone/DiffReplay" }, read()));
});

test("retries complete partial uploads without replacing an asset", () => {
  const hashes = Object.fromEntries(assets.map((name) => [name, "sha256:" + name]));
  const published = assets.map((name) => ({ name, state: "uploaded", digest: hashes[name] }));
  assert.deepEqual(missingAssets({ assets: published.slice(0, 3) }, hashes), assets.slice(3));
  assert.deepEqual(missingAssets({ assets: published }, hashes), []);
  published[0].digest = "different";
  assert.throws(() => missingAssets({ assets: published }, hashes));
});

test("npm skips only byte-identical versions; old jobs cannot demote latest", () => {
  const record = {
    versions: { "1.2.3": { dist: { integrity: "original" } } },
    "dist-tags": { latest: "1.2.10" },
  };
  assert.equal(npmPlan(null, "1.0.0", "hash"), "bootstrap");
  assert.equal(npmPlan(record, "1.2.3", "original"), "published");
  assert.throws(() => npmPlan(record, "1.2.3", "new"));
  assert.throws(() => npmPlan(record, "1.2.9", "hash"));
  assert.equal(npmPlan(record, "1.2.11", "hash"), "publish");
});
