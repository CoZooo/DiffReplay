import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profiles, config } from "../plugins/hooks/profiles.mjs";
import { normalize, receive } from "../plugins/hooks/events.mjs";
import { recording, run } from "../plugins/hooks/bridge.mjs";

const base = mkdtempSync(join(tmpdir(), "all-agents-"));
process.env.DIFFREPLAY_HOME = join(base, "vault");
process.env.DIFFREPLAY_AGENT = "test-agent";
process.env.DIFFREPLAY_PLATFORM = "orca";
function setup(id) {
  const cwd = join(base, id);
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  return cwd;
}

test("24 CLI profiles: emit valid launch forms and isolate shared IDs", async () => {
  const cwd = setup("profiles");
  for (const [backend, names] of Object.entries(profiles)) {
    const document = config(backend);
    const data = {
      cwd,
      session_id: "shared-session",
      conversation_id: "shared-session",
    };
    for (const name of names) {
      assert.ok(JSON.stringify(document).includes(name), backend + ":" + name);
    }
    const first = names[0];
    const last = names.find((n) =>
      ["stop", "afteragent", "agentstop", "turn_end"].includes(n.toLowerCase()),
    );
    const turn = await receive(backend, first, data);
    assert.equal(turn.backend, backend);
    writeFileSync(join(cwd, "file"), backend);
    const after = names.find((n) =>
      ["posttooluse", "aftertool", "post_tool"].includes(n.toLowerCase()),
    );
    await receive(backend, after, {
      ...data,
      tool_name: "write_file",
      tool_input: { file_path: "file" },
      tool_response: { success: true },
    });
    await receive(backend, last, data);
    const diff = await run(cwd, {
      op: "diff",
      target: { backend, session: data.session_id },
      detail: true,
    });
    assert.equal(diff.files[0].after, backend);
    assert.equal(diff.files[0].source, "agent");
  }
  assert.equal((await run(cwd, { op: "history" })).turns.length, 24);
});

test("native hook payloads do not treat mentions, failed writes and shell text as evidence", () => {
  const base = { cwd: "/fixture", sessionId: "s" };
  const post = (backend, name, info) =>
    normalize(backend, name, { ...base, ...info }, {}).req.paths;
  assert.deepEqual(
    post("copilot", "postToolUse", {
      toolName: "create",
      toolArgs: '{"path":"a"}',
      toolResult: { resultType: "success" },
    }),
    ["a"],
  );
  assert.deepEqual(
    post("claude", "PostToolUseFailure", {
      tool_name: "Edit",
      tool_input: { file_path: "private" },
      tool_response: {},
    }),
    [],
  );
  assert.deepEqual(
    post("codex", "PostToolUse", {
      tool_name: "apply_patch",
      tool_response: "Success. Updated the following files:\nA hello\nD old",
    }),
    ["hello", "old"],
  );
  assert.deepEqual(
    post("gemini", "AfterTool", {
      tool_name: "run_shell_command",
      tool_response: { path: "noise" },
    }),
    [],
  );
  assert.deepEqual(
    post("cursor", "postToolUse", {
      tool_name: "Read",
      tool_input: { file_path: "x" },
      tool_response: {},
    }),
    [],
  );
});

test("Turn only command hooks keep successful writes without step payloads or samples", async t => {
  const cwd = setup("only");
  await recording(true);
  t.after(() => recording(false));
  const data = { cwd, session_id: "only" };
  const script = fileURLToPath(new URL("../plugins/hooks/hook.mjs", import.meta.url));
  const hook = (name, payload) => execFileSync(process.execPath, [script, "claude", name], {
    cwd, input: JSON.stringify({ ...data, ...payload }), encoding: "utf8",
  });
  const begin = normalize("claude", "UserPromptSubmit", {
    ...data, get prompt() { assert.fail("Read private prompt"); },
  });
  assert.ok(!("step" in begin.req));
  const call = { tool_name: "Write", tool_input: { file_path: "file", content: "not recorded" } };
  const post = { ...call, tool_response: { success: true, output: "not recorded" } };
  const { req } = normalize("claude", "PostToolUse", { ...data, ...post });
  assert.deepEqual(req.paths, ["file"]);
  assert.equal(req.sample, false);
  assert.ok(!("step" in req));
  assert.deepEqual(normalize("claude", "PostToolUse", { ...data, ...post, status: "failed" }).req.paths, []);
  hook("UserPromptSubmit", { prompt: "not recorded" });
  hook("PreToolUse", call);
  writeFileSync(join(cwd, "file"), "tracked");
  hook("PostToolUse", post);
  hook("Stop", { last_assistant_message: "not recorded" });
  const { turns, checkpoints } = await run(cwd, { op: "history" });
  assert.deepEqual(checkpoints.map(c => c.kind).sort(), ["after", "before", "session"]);
  assert.equal((await run(cwd, { op: "steps" })).total, 0);
  const diff = await run(cwd, { op: "diff", target: { turnId: turns[0].id } });
  assert.deepEqual(diff.files.map(f => [f.path, f.source]), [["file", "agent"]]);
});

test("Turn only upstream import keeps verified late paths, not commands or results", async t => {
  const cwd = setup("only-import");
  await recording(true);
  t.after(() => recording(false));
  const event = { cwd, platform: "orca", backend: "custom", agent: "agent", session: "one", turn: "request" };
  const row = await receive(null, null, { ...event, event: "begin" });
  writeFileSync(join(cwd, "product"), "generated");
  await receive(null, null, { ...event, event: "end", status: "completed" });
  await receive(null, null, { ...event, event: "step", step: {
    phase: "import", kind: "tool", status: "completed", paths: ["product"],
    get command() { assert.fail("Read command"); }, get result() { assert.fail("Read result"); },
  } });
  assert.equal((await run(cwd, { op: "steps" })).total, 0);
  const diff = await run(cwd, { op: "diff", target: { turnId: row.id } });
  assert.deepEqual(diff.files.map(f => [f.path, f.source]), [["product", "agent"]]);
});

test("subagent and stale stop cannot terminate the parent or next turn", async () => {
  const cwd = setup("nested");
  const payload = { cwd, session_id: "session", turn_id: "t1" };
  const parent = await receive("codex", "UserPromptSubmit", payload);
  const sub = { ...payload, agent_id: "kid" };
  const child = await receive("codex", "SubagentStart", sub);
  assert.equal(child.parent, parent.agent);
  await receive("codex", "SubagentStop", sub);
  const active = await receive("codex", "UserPromptSubmit", {
    ...payload,
    turn_id: "t2",
  });
  await receive("codex", "Stop", payload);
  const { turns } = await run(cwd, { op: "history", status: "active" });
  assert.deepEqual(
    turns.map((t) => t.id),
    [active.id],
  );
  const canceled = await receive("codex", "Interrupt", {
    ...payload,
    turn_id: "t2",
  });
  assert.equal(canceled.status, "canceled");
});

test("any named executable: observe one explicit task and keep its exit status", async () => {
  const cwd = setup("custom");
  const script = fileURLToPath(
    new URL("../plugins/hooks/task.mjs", import.meta.url),
  );
  const args = [
    script,
    "private-backend",
    "--",
    process.execPath,
    "-e",
    'require("node:fs").writeFileSync("generated", "data");process.exit(7)',
  ];
  assert.throws(() => execFileSync(process.execPath, args, { cwd }), {
    status: 7,
  });
  const history = await run(cwd, { op: "history" });
  assert.equal(history.turns[0].status, "failed");
  assert.equal(history.turns[0].count, 1);
});
