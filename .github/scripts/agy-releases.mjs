import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { releases } from "../../cli/agy-releases.mjs";
import { stable } from "../../cli/versions.mjs";

const file = new URL("../../cli/agy-releases.mjs", import.meta.url);
const repo = new URL("../../", import.meta.url);
const version = JSON.parse(readFileSync(new URL("package.json", repo))).version;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (args, input) =>
  execFileSync("git", args, {
    cwd: repo,
    maxBuffer: 64 * 1024 * 1024,
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });

// 摘要只从已提交的对象生成，不把工作区里尚未发布的修改加入白名单。
function digests(ref, expected) {
  const tree = git(["ls-tree", "-rz", "--full-tree", ref]).toString().split("\0").filter(Boolean);
  const files = tree.map((row) => {
    const [meta, path] = row.split("\t");
    const [mode, kind, oid] = meta.split(" ");
    if (!path || kind !== "blob" || !["100644", "100755"].includes(mode))
      throw Error("Unsupported plugin file: " + path);
    return { oid, path };
  });
  const objects = git(["cat-file", "--batch"], files.map(({ oid }) => oid + "\n").join(""));
  const hashes = [];
  let offset = 0,
    version;
  for (const { oid, path } of files) {
    const end = objects.indexOf(10, offset);
    const [id, type, size] = objects.toString("utf8", offset, end).split(" ");
    if (id !== oid || type !== "blob" || !/^\d+$/.test(size))
      throw Error("Invalid Git blob: " + path);
    offset = end + 1;
    const body = objects.subarray(offset, offset + Number(size));
    offset += Number(size) + 1;
    if (path === "plugin.json") version = JSON.parse(body).version;
    hashes.push([path, hash(body)]);
  }
  if (version !== expected) throw Error("Antigravity version mismatch: " + ref);
  const prefix = "plugins/antigravity/";
  const plugin = hashes
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, digest]) => [name.slice(prefix.length), digest]);
  const notices = hashes.filter(([name]) => ["LICENSE", "NOTICE"].includes(name));
  const digest = (entries) =>
    hash(JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  return { plugin: digest(plugin), zip: digest([...plugin, ...notices]), repo: digest(hashes) };
}

function render() {
  return "export const releases = " + JSON.stringify(releases, null, 2) + ";\n";
}

export function rememberRelease(previous = version) {
  if (!stable(previous) || releases[previous] || !existsSync(new URL(".git", repo))) return;
  const tag = "refs/tags/v" + previous;
  try {
    git(["rev-parse", "--verify", tag + "^{commit}"]);
  } catch {
    return;
  }
  releases[previous] = digests(tag, previous);
  writeFileSync(file, render());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "--package") throw Error("Use --package");
  // 本版仓库包含此表，只有打包时才能在 npm 副本里追加它自己的摘要。
  if (
    !releases[version] &&
    existsSync(new URL(".git", repo)) &&
    JSON.parse(git(["show", "HEAD:plugin.json"])).version === version
  ) {
    releases[version] = digests("HEAD", version);
  }
  process.stdout.write(render());
}
