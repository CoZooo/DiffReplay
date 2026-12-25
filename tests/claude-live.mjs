// Real Claude Code command hooks. Only the Messages API is local and simulated.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { config } from "../plugins/hooks/profiles.mjs";
import { run } from "../plugins/hooks/bridge.mjs";

const exec = promisify(execFile);
test(
  "Claude Code → command hooks → disk and stable session",
  { timeout: 45000 },
  async (t) => {
    const base = await mkdtemp(join(tmpdir(), "cd-claude-"));
    const cwd = join(base, "repo");
    await mkdir(cwd);
    await exec("git", ["init", "-q"], { cwd });
    const file = join(cwd, "example.txt");
    const settings = join(base, "settings.json");
    await writeFile(settings, JSON.stringify(config("claude")));
    const server = createServer(async (req, res) => {
      if (!req.url.startsWith("/v1/messages")) return res.writeHead(404).end();
      let body = "";
      for await (const data of req) body += data;
      const input = JSON.parse(body);
      const tool =
        input.tools?.some((t) => t.name === "Write") &&
        !JSON.stringify(input.messages).includes("tool_result");
      const content = tool
        ? {
            type: "tool_use",
            id: "toolu_fixture",
            name: "Write",
            input: { file_path: file, content: "from Claude\n" },
          }
        : { type: "text", text: "done" };
      const msg = {
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        content: [],
        model: input.model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      };
      const reason = tool ? "tool_use" : "end_turn";
      if (!input.stream)
        return res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(
            JSON.stringify({ ...msg, content: [content], stop_reason: reason }),
          );
      res.writeHead(200, { "content-type": "text/event-stream" });
      function send(type, payload = {}) {
        res.write(
          "event: " +
            type +
            "\ndata: " +
            JSON.stringify({ type, ...payload }) +
            "\n\n",
        );
      }
      send("message_start", { message: msg });
      send("content_block_start", {
        index: 0,
        content_block: tool
          ? { ...content, input: {} }
          : { type: "text", text: "" },
      });
      send("content_block_delta", {
        index: 0,
        delta: tool
          ? {
              type: "input_json_delta",
              partial_json: JSON.stringify(content.input),
            }
          : { type: "text_delta", text: "done" },
      });
      send("content_block_stop", { index: 0 });
      send("message_delta", {
        delta: { stop_reason: reason, stop_sequence: null },
        usage: msg.usage,
      });
      send("message_stop");
      res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    process.env.DIFFREPLAY_HOME = join(base, "vault");
    const { stdout, stderr } = await exec(
      "claude",
      [
        "--print",
        "--settings",
        settings,
        "--setting-sources",
        "",
        "--tools",
        "Write",
        "--allowedTools",
        "Write",
        "--output-format",
        "json",
        "--model",
        "sonnet",
        "--",
        "fixture",
      ],
      {
        cwd,
        timeout: 38000,
        env: {
          PATH: process.env.PATH,
          CLAUDE_CONFIG_DIR: join(base, "config"),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DIFFREPLAY_HOME: process.env.DIFFREPLAY_HOME,
          DIFFREPLAY_AGENT: "fixture",
          DIFFREPLAY_PLATFORM: "orca",
          ANTHROPIC_API_KEY: "fixture",
          ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
        },
      },
    );
    const { turns } = await run(cwd, { op: "history" });
    assert.equal(turns.length, 1, stderr + stdout.slice(0, 200) + " " + base);
    assert.equal(turns[0].session, JSON.parse(stdout).session_id);
    assert.equal(turns[0].status, "completed");
    assert.equal(await readFile(file, "utf8"), "from Claude\n");
    const { steps } = await run(cwd, { op: "steps", turnId: turns[0].id });
    const writes = steps.filter((step) => step.name === "Write");
    assert.equal(writes.length, 1);
    const write = await run(cwd, { op: "step", id: writes[0].id });
    assert.equal(write.status, "completed");
    assert.equal(write.args.content, "from Claude\n");
    assert.match(write.args.file_path, /example\.txt$/);
    assert.notEqual(write.result, null);
    assert.equal(write.redacted, false);
    assert.equal(write.count, 1);
    assert.ok(write.duration >= 0 && write.before && write.after);
    const diff = await run(cwd, {
      op: "diff",
      target: { turnId: turns[0].id },
    });
    assert.equal(
      diff.files.find((r) => r.path === "example.txt")?.source,
      "agent",
    );
  },
);
