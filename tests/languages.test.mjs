import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../plugins/hooks/bridge.mjs";

const load = (file) =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const variables = (value) =>
  [...value.matchAll(/{(\w+)}/g)].map((m) => m[1]).sort();

for (const path of ["../locales/", "../locales/runtime/"]) {
  test(path + " uses matching language keys and variables", () => {
    const en = load(path + "en.json"),
      zh = load(path + "zh.json");
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
    for (const [key, text] of Object.entries(en)) {
      assert.match(key, /^[a-z][\w]*(\.[a-z][\w]*)+$/);
      assert.ok(text.trim() && zh[key].trim(), key);
      assert.deepEqual(variables(text), variables(zh[key]), key);
    }
  });
}

test("a saved checkpoint follows the reader's language while paths and contents stay literal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "diffreplay-lang-"));
  const root = join(dir, "project");
  mkdirSync(root);
  process.env.DIFFREPLAY_HOME = join(dir, "history");
  writeFileSync(join(root, ".env"), "not recorded");
  const path = "状态 {count}.txt";
  const content = "File modified while sampling · 暂存区";
  writeFileSync(join(root, path), content);
  const { id } = await run(root, { op: "checkpoint", label: "v1", lang: "en" });
  const read = (lang) => run(root, { op: "state", checkpoint: id, lang, path });
  const [en, zh] = await Promise.all([read("en"), read("zh")]);
  assert.deepEqual(en.files, zh.files);
  assert.equal(en.files[0].text, content);
  assert.equal(zh.files[0].path, path);
  assert.match(en.warnings[0], /skipped: 1/);
  assert.match(zh.warnings[0], /已忽略 1/);
  for (const [lang, expected] of [
    ["zh", /当前工作树/],
    ["en", /Record not found/],
  ]) {
    await assert.rejects(
      run(root, { op: "state", checkpoint: "missing", lang }),
      expected,
    );
  }
});
