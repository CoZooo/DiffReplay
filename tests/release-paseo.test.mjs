import { test } from "node:test";
import assert from "node:assert/strict";
import { checkListing, listingStatus } from "../.github/scripts/paseo.mjs";
import { assets, checkPackage } from "../.github/scripts/release.mjs";

const id = "cozooo/diffreplay";
const target = "1.0.2";
const npm = { kind: "npm", package: "diffreplay-paseo", version: target };
const git = {
  kind: "git",
  remote: "https://github.com/CoZooo/DiffReplay.git",
  pluginPath: "plugins/paseo",
};

test("Paseo: the same listing can be on Git, awaiting npm review, or listed", () => {
  assert.equal(listingStatus({ id, artifact: git }, target), "git");
  assert.equal(listingStatus({ id, artifact: npm }, target), "listed");
  assert.equal(listingStatus({ id, artifact: { ...npm, version: "1.0.1" } }, target), "pending");
  assert.equal(listingStatus({ id, artifact: { ...npm, version: "1.0.10" } }, target), "newer");
});

test("Paseo: another listing, Git subfolder or npm package cannot stand in for the plugin", () => {
  for (const record of [
    { id: "cozooo/diff-replay-v1-0-1", artifact: npm },
    { id, artifact: { ...git, pluginPath: "plugins/other" } },
    { id, artifact: { ...git, remote: "https://github.com/fork/DiffReplay" } },
    { id, artifact: { ...npm, package: "diffreplay-cli" } },
    { id, artifact: { ...npm, version: undefined } },
  ]) assert.throws(() => listingStatus(record, target));
});

test("Paseo: a missing listing or pending migration never creates an issue or sends credentials", async () => {
  const calls = [];
  async function send(url, options) {
    calls.push(url);
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.headers, undefined);
    if (calls.length === 1) return new Response(null, { status: 404 });
    return Response.json({ id, artifact: git });
  }
  await assert.rejects(checkListing(target, send), /404/);
  assert.equal(await checkListing(target, send), "git");
  assert.deepEqual(calls, Array(2).fill("https://plugins.paseo.sh/plugins/cozooo/diffreplay.json"));
});

test("Paseo and CLI tarballs are separate and cannot be published in each other's place", () => {
  const repository = { type: "git", url: "git+https://github.com/CoZooo/DiffReplay.git" };
  const plugin = {
    name: npm.package, version: target, repository: { ...repository, directory: "plugins/paseo" },
  };
  const cli = { name: "diffreplay-cli", version: target, repository, bin: { diffreplay: "cli/index.mjs" } };
  for (const pkg of [plugin, cli]) {
    assert.ok(assets.includes(pkg.name + ".tgz"));
    checkPackage(pkg.name, target, pkg);
    assert.throws(() => checkPackage(pkg.name, target, { ...pkg, private: true }));
    assert.throws(() => checkPackage(pkg.name, "1.0.3", pkg));
    assert.throws(() => checkPackage(pkg.name, target, pkg === cli ? plugin : cli));
  }
  assert.throws(() => checkPackage(plugin.name, target, { ...plugin, repository }));
  assert.throws(() => checkPackage(plugin.name, target, { ...plugin, scripts: { install: "foo" } }));
  assert.throws(() => checkPackage(plugin.name, target, { ...plugin, bin: cli.bin }));
});
