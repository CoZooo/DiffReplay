import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../plugins/orca/bridge.mjs";

const entry = fileURLToPath(new URL("../cli/index.mjs", import.meta.url));
const base = realpathSync(mkdtempSync(join(tmpdir(), "diffreplay-cli-")));
process.env.DIFFREPLAY_HOME = join(base, "history");

function project(name) {
  const dir = join(base, name);
  mkdirSync(dir);
  const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", dir, ...args]);
  git("init", "-q");
  const file = join(dir, "sample.txt");
  const save = (text) => writeFileSync(file, text);
  const load = () => readFileSync(file, "utf8");
  save("original\n");
  git("add", "sample.txt");
  git(
    "-c",
    "user.name=Sample",
    "-c",
    "user.email=dev@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Initial",
  );
  const invoke = (expected, ...args) => {
    const p = spawnSync(process.execPath, [entry, ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 20000,
    });
    assert.equal(p.status, expected, p.error?.message || p.stderr || p.stdout);
    return expected === 1 ? p.stderr : p.stdout;
  };
  const cli = (...args) => JSON.parse(invoke(0, "--json", ...args));
  const fails = (...args) => assert.ok(JSON.parse(invoke(1, "--json", ...args)).error);
  const change = async (text, turn = "1") => {
    const { id } = await run(dir, {
      op: "begin",
      platform: "cli",
      backend: "codex",
      session: "main",
      agent: "fixture",
      turn,
    });
    const step = {
      op: "recordStep",
      turnId: id,
      kind: "tool",
      name: "write_file",
      key: "call",
      command: "update sample",
    };
    await run(dir, { ...step, phase: "start" });
    save(text);
    await run(dir, {
      ...step,
      phase: "finish",
      status: "completed",
      paths: ["sample.txt"],
      result: "done",
    });
    return run(dir, { op: "end", id, status: "completed", paths: ["sample.txt"] });
  };
  return { dir, git, save, load, invoke, cli, fails, change };
}

test("CLI lists projects separately, exposes original steps and comparisons and quotes terminal control codes", async () => {
  const a = project("workspace one");
  const b = project("workspace two");
  const turn = await a.change("one\u001b[2J\n");
  assert.equal(a.cli("add", b.dir).root, b.dir);
  const projects = a.cli("overview").projects;
  assert.match(a.invoke(0, "overview", "--lang", "en"), /Projects: 2\s+Worktrees: 2\s+Turns: 1/);
  assert.equal(projects.find((p) => p.root === a.dir).turns, 1);
  assert.equal(projects.find((p) => p.root === b.dir).turns, 0);
  assert.deepEqual(a.cli("--project", b.dir, "history").turns, []);
  const [row] = b.cli("history", "-p", a.dir, "--backend", "codex", "--file", "sample.txt").turns;
  assert.equal(row.id, turn.id);
  assert.equal(row.fileVersions[0].beforePath, "sample.txt");
  const [step] = a.cli("steps", turn.id, "--search", "update sample").steps;
  assert.equal(step.command, "update sample");
  assert.equal(a.cli("step", step.id).diff.files[0].after, a.load());
  assert.equal(a.cli("turn", turn.id).files[0].after, a.load());
  assert.equal(a.cli("diff", "--session", "main", "--until", turn.id).files[0].before, "original\n");
  assert.equal(a.cli("diff", "--step", step.id).files[0].after, a.load());
  assert.equal(a.cli("compare", turn.before, turn.after).files[0].after, a.load());
  const view = a.invoke(0, "--lang", "zh", "turn", turn.id);
  assert.ok(!view.includes("\u001b"));
  assert.match(view, /工作树/);
  assert.match(view, /one\\u001b/);
  const manual = a.cli("checkpoint", "manual");
  a.save("next\n");
  assert.equal(a.cli("state", manual.id, "--file", "sample.txt").files[0].text, "one\u001b[2J\n");
  assert.equal(a.cli("restore", manual.id).files[0].after, "one\u001b[2J\n");
  assert.equal(a.load(), "next\n");
});

test("file restore is preview-only, scoped, single-use and reversible across later turns", async () => {
  const a = project("restore"),
    b = project("other");
  const first = await a.change("one\n");
  await a.change("two\n", "2");
  await a.change("three\n", "3");
  const before = a.cli("restore-file", first.id, "before", "sample.txt");
  const after = a.cli("restore-file", first.id, "after", "sample.txt");
  assert.equal(before.files[0].after, "original\n");
  assert.equal(after.files[0].after, "one\n");
  a.fails("apply", after.token);
  b.fails("apply", after.token, "--confirm");
  assert.equal(a.load(), "three\n");
  const operation = a.cli("apply", after.token, "--confirm").operation;
  assert.equal(a.load(), "one\n");
  a.fails("apply", after.token, "--confirm");
  a.fails("apply", before.token, "--confirm");
  assert.equal(a.cli("operations").operations[0].id, operation);
  const redo = a.cli("redo", operation);
  assert.equal(a.load(), "one\n");
  a.cli("apply", redo.token, "--confirm");
  assert.equal(a.load(), "three\n");
  const conflict = JSON.parse(a.invoke(2, "--json", "revert", first.id));
  assert.equal(conflict.conflicts[0].path, "sample.txt");
  assert.ok(!conflict.token);
  assert.equal(a.load(), "three\n");
});

test("CLI requires separate approval for stage changes and untracked deletes, and rejects scope errors", () => {
  const p = project("confirmations");
  p.save("changed\n");
  p.git("add", "sample.txt");
  const untracked = join(p.dir, "personal.txt");
  writeFileSync(untracked, "mine\n");
  const workspace = p.cli("diff");
  assert.deepEqual(
    workspace.files.map((f) => f.layer),
    ["staged", "untracked"],
  );
  const disk = p.cli("revert", "--workspace", "--layer", "untracked");
  assert.deepEqual(disk.untrackedDeletes, ["personal.txt"]);
  p.fails("apply", disk.token, "--confirm", "--confirm-index");
  assert.equal(readFileSync(untracked, "utf8"), "mine\n");
  const staged = p.cli(
    "revert",
    "--workspace",
    "--layer",
    "staged",
    "--file",
    "sample.txt",
    "--hunk",
    "1",
  );
  assert.deepEqual(staged.indexWrites, ["sample.txt"]);
  p.fails("apply", staged.token, "--confirm");
  assert.equal(p.git("show", ":sample.txt").toString(), "changed\n");
  p.cli("apply", staged.token, "--confirm", "--confirm-index");
  assert.equal(p.git("show", ":sample.txt").toString(), "original\n");
  assert.equal(p.load(), "changed\n");
  p.fails("revert");
  p.fails("revert", "--workspace");
  p.fails("revert", "--workspace", "--layer", "unstaged", "--hunk", "1");
  p.fails("diff", "--session", "main", "--workspace");
  p.fails("diff", "--session", "");
  p.fails("restore-file", "a".repeat(32), "wrong", "sample.txt");
});

test("CLI turn-only is shared across projects and existing step history remains accessible", async () => {
  const p = project("settings");
  const old = await p.change("first\n");
  const other = project("shared");
  assert.equal(p.cli("turn-only", "on").turnOnly, true);
  assert.equal(other.cli("turn-only").turnOnly, true);
  const row = await p.change("next\n", "2");
  assert.equal(p.cli("steps", row.id).total, 0);
  assert.equal(p.cli("steps", old.id).total, 1);
  assert.equal(p.cli("turn", row.id).files[0].after, "next\n");
  assert.equal(other.cli("turn-only", "off").turnOnly, false);
});
