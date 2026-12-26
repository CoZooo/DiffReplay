#!/usr/bin/env node
// Transparent ACP stdio observer. Only public text and tool fields are
// recorded; both wire directions preserve the original bytes.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { run, tr, turnOnly } from "./bridge.mjs";

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const opts = new Map();
for (let i = 0; i < separator; i += 2) opts.set(argv[i], argv[i + 1]);
if (
  separator < 0 ||
  separator % 2 ||
  !argv[separator + 1] ||
  [...opts.keys()].some(
    (k) =>
      ![
        "--backend",
        "--platform",
        "--only",
        "--prepare-only",
        "--cwd",
      ].includes(k),
  )
) {
  console.error(
    tr("cli.usage", {
      command:
        "node acp.mjs [--backend ID] [--platform ID] [--only ARG] -- PROGRAM [ARG ...]",
    }),
  );
  process.exit(2);
}
const [program, ...args] = argv.slice(separator + 1);
const prepareAgent = opts.get("--prepare-only");
const enabled = (prepareAgent || process.env.DIFFREPLAY_HOST_CAPTURE !== "1") &&
  (!opts.has("--only") || args.includes(opts.get("--only")));
const platform = prepareAgent
  ? opts.get("--platform")
  : process.env.DIFFREPLAY_PLATFORM || opts.get("--platform") || "acp";
const backend = prepareAgent
  ? opts.get("--backend")
  : process.env.DIFFREPLAY_BACKEND || opts.get("--backend") || "acp";

// JSON-RPC request IDs are scoped to one direction. They can be reused after
// a response, so they are not the IDs of persisted Turns.
const setup = new Map(),
  roots = new Map(),
  prompts = new Map(),
  tickets = new Map(),
  writes = new Map();
const id = (x) => typeof x === "string" || typeof x === "number";
const sessionId = (x) => typeof x === "string" && x.length > 0;
function active(session) {
  const rows = [...prompts.values()].filter((t) => t.session === session);
  return rows.length === 1 ? rows[0] : undefined;
}

async function capture(root, request) {
  try {
    return await run(root, request);
  } catch {
    console.error(tr("acp.capture"));
  }
}

const samples = process.env.DIFFREPLAY_SAMPLES !== "0";

// Once disabled, do not resume collecting partial steps until the next prompt.
// Retain only the paths and flags needed to correlate successful file writes.
function disableSteps(t) {
  t.turnOnly = true;
  t.reply = undefined;
  if (prepareAgent) {
    t.tools.clear();
    return;
  }
  for (const info of t.tools.values()) {
    delete info.args;
    delete info.text;
    delete info.result;
    delete info.exitCode;
    delete info.name;
  }
}

function onlyTurns(t, streaming = false) {
  if (!t.turnOnly && (!streaming || !t.reply || Date.now() >= t.nextCheck)) {
    t.nextCheck = Date.now() + 250;
    if (turnOnly()) disableSteps(t);
  }
  return t.turnOnly;
}

async function record(t, fields) {
  if (!t.id || t.turnOnly) return;
  const result = await capture(t.root, {
    op: "recordStep",
    turnId: t.id,
    capture: samples,
    ...fields,
  });
  if (result?.turnOnly) disableSteps(t);
}

function publicText(block) {
  if (block?.type !== "text" || typeof block.text !== "string") return "";
  const audience = block.annotations?.audience;
  if (
    (Array.isArray(audience) && !audience.includes("user")) ||
    block._meta?.hidden
  )
    return "";
  return block.text;
}

// Don't call the capture process for each streamed token. Flush consecutive
// chunks together at a message/tool boundary, including on child process exit.
async function flushReply(t) {
  if (!t.reply) return;
  const { text, started, ended } = t.reply;
  t.reply = undefined;
  await record(t, {
    phase: "point",
    kind: "assistant",
    name: "assistant",
    key: "assistant:" + ++t.replies,
    text,
    started,
    ended,
  });
}

// Leave final truncation and credential masking to the shared store. Bound
// queued interleaved output here too, and don't retain opaque provider data.
const maxText = 64 * 1024 + 1;
const privateTool =
  /^(?:think|thinking|reasoning|internal|analysis|system_prompt|system_message)$/i;
function visible(text) {
  return text.replace(
    /<(system(?:[-_](?:prompt|reminder|instructions))?|developer(?:[-_]message)?|think(?:ing)?|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    "",
  );
}

function toolFields(value, depth = 0) {
  if (depth > 10) return;
  if (typeof value === "string") {
    const text = value.slice(0, maxText);
    return prepareAgent ? visible(text) : text;
  }
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, 1024)
      .map((v) => toolFields(v, depth + 1))
      .filter((v) => v !== undefined);
  }
  if (
    ["image", "audio", "resource", "reasoning", "thinking", "thought"].includes(
      value.type,
    ) ||
    value.role === "system" ||
    value._meta?.hidden
  )
    return;
  if (
    prepareAgent &&
    (privateTool.test(value.type) ||
      privateTool.test(value.role) ||
      value.role === "developer" ||
      value.hidden === true)
  )
    return;
  if (value.type === "text" && !publicText(value)) return;
  const result = Object.create(null);
  for (const field of Object.keys(value).slice(0, 1024)) {
    if (
      /^(?:_?meta(?:data)?|system|system[_-]?(?:prompt|instructions)|thoughts?|reasoning|thinking|chainOfThought|headers|env|environment|messages|providerMetadata|signature)$/i.test(
        field,
      )
    )
      continue;
    if (
      prepareAgent &&
      /^(?:_.*|developer.*|analysis|reasoning.*|thinking.*|internal.*|trace.*|debug.*|context|history|instructions|stack|annotations)$/i.test(
        field,
      )
    )
      continue;
    const clean = toolFields(value[field], depth + 1);
    if (clean !== undefined) result[field] = clean;
  }
  return Object.keys(result).length ? result : undefined;
}

function declaredPaths(info) {
  const a = info.args;
  return [
    ...info.diffs,
    ...info.locations,
    a?.path,
    a?.filePath,
    a?.file_path,
    a?.Path,
    a?.TargetFile,
  ].filter((path) => typeof path === "string" && path && !path.includes("\0"));
}

function fileKey(t, path) {
  // Only canonicalize the host-provided root, not paths supplied by the agent.
  // The child may see its real cwd even when the host uses a symlink.
  const file = resolve(t.root, path);
  if (t.realRoot && file.startsWith(t.root + "/"))
    return resolve(t.realRoot, relative(t.root, file));
  return file;
}

function owningTool(t, path) {
  // The ACP file request has its own JSON-RPC id, not the model's toolCallId.
  // Never merge solely because a tool happens to be running at the same time.
  const candidates = [...t.tools.values()].filter(
    (info) =>
      !info.finished &&
      (["edit", "move"].includes(info.kind) ||
        /^(?:write|edit|replace|write_file|edit_file)$/i.test(info.name)) &&
      declaredPaths(info).some((p) => fileKey(t, p) === fileKey(t, path)),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function startWrite(t, key, path) {
  if (writes.has(key)) return;
  if (!onlyTurns(t)) await flushReply(t);
  const owner = owningTool(t, path);
  if (t.turnOnly) {
    writes.set(key, { turn: t, path, owner });
    return;
  }
  const fields = {
    key: "fs:" + randomUUID(),
    name: "fs/write_text_file",
    kind: "tool",
    args: { path },
  };
  writes.set(key, { turn: t, path, owner, fields });
  if (!owner) await record(t, { ...fields, phase: "start" });
}

async function endWrite(write, msg) {
  const { turn: t, path, owner, fields } = write;
  const ok = "result" in msg && !msg.error;
  if (ok) t.paths.add(path);
  const skip = onlyTurns(t);
  if (owner) {
    (ok ? owner.written : owner.denied).add(fileKey(t, path));
    return;
  }
  if (skip) return;
  await record(t, {
    ...fields,
    phase: "finish",
    status: ok ? "completed" : "failed",
    result: ok
      ? { written: true }
      : { code: msg.error?.code, message: msg.error?.message },
    paths: ok ? [path] : [],
  });
}

async function finish(key, status) {
  const t = prompts.get(key);
  if (!t) return;
  prompts.delete(key);
  for (const [i, w] of writes) if (w.turn === t) writes.delete(i);
  if (!onlyTurns(t)) await flushReply(t);
  if (!t.id) return;
  // A command or its partial output may have arrived after the initial pending
  // update, but before a cancellation. Preserve it without another scan; the
  // enclosing turn's terminal checkpoint seals all unfinished calls.
  const steps = t.turnOnly ? [] : [...t.tools.values()]
    .filter((info) => info.started && !info.finished)
    .map((info) => ({ ...toolStep(info), phase: "import" }));
  if (steps.length)
    await capture(t.root, { op: "recordSteps", turnId: t.id, steps });
  await capture(t.root, { op: "end", id: t.id, status, paths: [...t.paths] });
}

async function fromHost(msg) {
  const { method, params: p, id: key } = msg;
  if (prepareAgent) {
    // Paseo emits its native start before dispatch, but both processes race
    // to reach SQLite. The atomic gate waits for the baseline if it already
    // exists; otherwise the native start consumes this preflight snapshot.
    if (method === "session/prompt" && id(key) && sessionId(p?.sessionId)) {
      // session/update names the session but not the originating RPC. Once
      // requests overlap, even buffered calls cannot be safely attributed.
      const overlapping = [...tickets.values()].filter(
        (t) => t.session === p.sessionId,
      );
      if (tickets.has(key)) overlapping.push(tickets.get(key));
      if (overlapping.length) {
        for (const pending of overlapping) {
          pending.baseline = undefined;
          pending.tools.clear();
        }
        tickets.set(key, { session: p.sessionId, tools: new Map() });
        return;
      }
      const pending = { session: p.sessionId, tools: new Map(), turnOnly: turnOnly() };
      tickets.set(key, pending);
      const receipt = await capture(opts.get("--cwd"), {
        op: "prepare",
        kind: "dispatch",
        unlessActive: true,
        ticket: true,
        platform,
        backend,
        agent: prepareAgent,
      });
      pending.baseline = receipt?.baseline;
      if (receipt?.turnOnly) disableSteps(pending);
    }
    return;
  }
  if (!method) {
    const write = writes.get(key);
    writes.delete(key);
    if (write) await endWrite(write, msg);
    return;
  }
  if (method === "session/cancel") {
    for (const t of prompts.values())
      if (t.session === p?.sessionId) t.cancel = true;
    return;
  }
  if (!id(key)) return;
  if (
    ["session/new", "session/load", "session/resume", "session/fork"].includes(
      method,
    )
  ) {
    // Only client-provided absolute workspaces qualify; agent messages
    // cannot redirect the scan to an arbitrary cwd.
    if (typeof p?.cwd === "string" && isAbsolute(p.cwd)) {
      setup.set(key, {
        root: p.cwd,
        session: method === "session/fork" ? undefined : p.sessionId,
      });
    }
    return;
  }
  if (
    method !== "session/prompt" ||
    !sessionId(p?.sessionId) ||
    prompts.has(key)
  )
    return;
  const session = p.sessionId,
    root = roots.get(session);
  if (!root) return;
  const t = { root, session, tools: new Map(), paths: new Set(), replies: 0 };
  try {
    t.realRoot = realpathSync(root);
  } catch {}
  const started = Date.now();
  prompts.set(key, t);
  const row = await capture(root, {
    op: "begin",
    platform,
    backend,
    agent: process.env.DIFFREPLAY_AGENT || session,
    session,
    turn: "acp-" + randomUUID(),
  });
  t.id = row?.id;
  t.turnOnly = row?.turnOnly;
  if (onlyTurns(t)) return;
  const text = Array.isArray(p.prompt)
    ? p.prompt.map(publicText).filter(Boolean).join("\n")
    : "";
  if (text)
    await record(t, {
      key: "user",
      phase: "point",
      kind: "user",
      name: "user",
      text,
      started,
      ended: started,
    });
}

function toolKey(call) {
  const raw = typeof call + ":" + call;
  return (
    "tool:" +
    (raw.length <= 500 && !raw.includes("\0")
      ? raw
      : createHash("sha256").update(raw).digest("hex"))
  );
}

function toolStep(info) {
  const args = info.args;
  const command =
    args?.command ??
    args?.cmd ??
    args?.CommandLine ??
    args?.commandLine ??
    args?.command_line ??
    (info.kind === "execute" && typeof args === "string" ? args : undefined);
  const name = info.name || info.kind || "tool";
  let result = info.result ?? info.text;
  if (
    info.text &&
    result &&
    typeof result === "object" &&
    !Array.isArray(result) &&
    !["output", "content", "text", "stdout", "combinedOutput"].some((k) =>
      Object.hasOwn(result, k),
    )
  ) {
    result = { ...result, text: info.text };
  }
  return {
    key: info.key,
    name,
    args,
    result,
    exitCode: info.exitCode,
    kind: /^(task|subagent|spawn_agent|agent)$/i.test(name)
      ? "subagent"
      : "tool",
    command: Array.isArray(command) ? command.join(" ") : command,
    paths: [...info.written],
  };
}

function mergeTool(info, u, pathsOnly = false) {
  if (u.kind) info.kind = u.kind;
  if (!pathsOnly && typeof u.name === "string" && u.name) info.name = u.name;
  if (!pathsOnly && u.rawInput != null) info.args = toolFields(u.rawInput);
  if (!pathsOnly && u.rawOutput != null) {
    const raw = u.rawOutput;
    info.exitCode =
      raw.exitCode ??
      raw.exit_code ??
      raw.metadata?.exitCode ??
      raw.metadata?.exit;
    info.result = toolFields(raw);
  }
  if (!prepareAgent && Array.isArray(u.locations))
    info.locations = u.locations.map((l) => l?.path);
  if (Array.isArray(u.content)) {
    if (!prepareAgent) {
      const diffs = u.content
        .filter(
          (c) => c?.type === "diff" && typeof c.path === "string" && c.path,
        )
        .map((c) => c.path);
      if (diffs.length) info.diffs = diffs;
    }
    if (pathsOnly) return;
    const text = u.content
      .filter((c) => c?.type === "content")
      .map((c) => publicText(c.content))
      .filter(Boolean)
      .join("\n");
    if (text) info.text = toolFields(text);
  }
}

// Paseo owns timing and snapshots. Pass only the public fields lost during
// normalization, keyed exactly like the host's native tool calls.
async function enrich(msg) {
  if (msg.method === "session/update") {
    const p = msg.params,
      u = p?.update;
    if (
      p?._meta?.isReplay ||
      u?._meta?.isReplay ||
      !["tool_call", "tool_call_update"].includes(u?.sessionUpdate) ||
      !id(u.toolCallId)
    )
      return;
    const pending = [...tickets.values()].find(
      (t) => t.session === p.sessionId,
    );
    if (!pending?.baseline || onlyTurns(pending)) return;
    const key = String(u.toolCallId);
    if (!key || key.length > 512 || key.includes("\0")) return;
    const info = pending.tools.get(key);
    if (info === null) return;
    if (
      p._meta?.hidden ||
      u._meta?.hidden ||
      privateTool.test(u.kind) ||
      privateTool.test(u.name)
    ) {
      pending.tools.set(key, null);
      return;
    }
    const item = info ?? { key, written: new Set() };
    mergeTool(item, u);
    pending.tools.set(key, item);
    return;
  }
  if (msg.method || !id(msg.id) || !("result" in msg || "error" in msg)) return;
  const pending = tickets.get(msg.id);
  tickets.delete(msg.id);
  if (!pending?.baseline || onlyTurns(pending)) return;
  const steps = [];
  for (const info of pending.tools.values()) {
    if (!info) continue;
    const { key, name, command, args, result, exitCode } = toolStep(info);
    if ([command, args, result, exitCode].some((field) => field != null)) {
      steps.push({ key, name, command, args, result, exitCode });
    }
  }
  if (steps.length)
    await capture(opts.get("--cwd"), {
      op: "enrichSteps",
      platform,
      backend,
      agent: prepareAgent,
      baseline: pending.baseline,
      steps,
    });
}

async function update(t, u) {
  if (!t || !u || u._meta?.isReplay || u._meta?.hidden) return;
  const time = Date.now();
  if (u.sessionUpdate === "agent_message_chunk") {
    if (onlyTurns(t, true)) return;
    const text = publicText(u.content);
    if (!text) return;
    if (t.reply && t.reply.id !== u.messageId) await flushReply(t);
    t.reply ??= { id: u.messageId, text: "", started: time };
    t.reply.ended = time;
    t.reply.text = (t.reply.text + text).slice(0, maxText);
    return;
  }
  // Never route agent_thought_chunk, history replay or user echoes as a reply.
  if (
    !["tool_call", "tool_call_update"].includes(u.sessionUpdate) ||
    !id(u.toolCallId)
  )
    return;
  const info = t.tools.get(u.toolCallId) ?? {
    key: toolKey(u.toolCallId),
    diffs: [],
    locations: [],
    written: new Set(),
    denied: new Set(),
  };
  if (info.finished) return;
  if (u.kind === "think" || /^(think|thinking|reasoning)$/i.test(u.name)) {
    t.tools.set(u.toolCallId, { finished: true });
    return;
  }
  if (!onlyTurns(t)) await flushReply(t);
  mergeTool(info, u, t.turnOnly);
  t.tools.set(u.toolCallId, info);
  if (!["completed", "failed", "cancelled", "canceled"].includes(u.status)) {
    if (!t.turnOnly && !info.started) {
      info.started = true;
      await record(t, { ...toolStep(info), phase: "start", started: time });
    }
    return;
  }
  const status = u.status === "cancelled" ? "canceled" : u.status;
  // A location is only a hint. Confirm ownership from a successful edit diff
  // or a file request acknowledged by the host, never a command argument.
  if (
    status === "completed" &&
    ["edit", "delete", "move"].includes(info.kind)
  ) {
    for (const path of info.diffs) {
      const file = fileKey(t, path);
      if (!info.denied.has(file)) info.written.add(file);
    }
  }
  t.tools.set(u.toolCallId, { finished: true });
  if (t.turnOnly) {
    for (const path of info.written) t.paths.add(path);
    return;
  }
  await record(t, { ...toolStep(info), phase: "finish", status, ended: time });
}

async function fromAgent(msg) {
  if (prepareAgent) return enrich(msg);
  const { method, params: p, id: key, result, error } = msg;
  if (method === "fs/write_text_file" && id(key)) {
    const t = active(p?.sessionId);
    if (t && typeof p.path === "string" && p.path)
      await startWrite(t, key, p.path);
  } else if (method === "session/update" && !p?._meta?.isReplay) {
    await update(active(p?.sessionId), p?.update);
  } else if (!method && id(key) && ("result" in msg || "error" in msg)) {
    const open = setup.get(key);
    setup.delete(key);
    if (open && !error) {
      const session = result?.sessionId ?? open.session;
      if (sessionId(session)) roots.set(session, open.root);
    }
    const t = prompts.get(key);
    if (t)
      await finish(
        key,
        t.cancel ||
          result?.stopReason === "cancelled" ||
          result?.stopReason === "canceled"
          ? "canceled"
          : error
            ? "failed"
            : "completed",
      );
  }
}

// Do not transcode or reserialize JSON. Forward oversized lines unobserved,
// with bounded buffering, to preserve even binary-rich provider extensions.
const maxLine = 8 * 1024 * 1024;
async function pump(input, output, observe) {
  const send = (buf) =>
    new Promise((resolve, reject) =>
      output.write(buf, (e) => (e ? reject(e) : resolve())),
    );
  let parts = [],
    len = 0,
    skip = false;
  async function flush() {
    const line = parts.length === 1 ? parts[0] : Buffer.concat(parts, len);
    parts = [];
    len = 0;
    let msg;
    try {
      msg = JSON.parse(line.toString("utf8"));
    } catch {}
    if (msg && typeof msg === "object" && !Array.isArray(msg)) {
      try {
        await observe(msg);
      } catch {
        console.error(tr("acp.unknown"));
      }
    }
    await send(line);
  }
  for await (const chunk of input) {
    let at = 0;
    while (at < chunk.length) {
      const i = chunk.indexOf(10, at),
        end = i < 0 ? chunk.length : i + 1,
        part = chunk.subarray(at, end);
      at = end;
      if (!skip && len + part.length > maxLine) {
        if (len) await send(Buffer.concat(parts, len));
        parts = [];
        len = 0;
        skip = true;
      }
      if (skip) await send(part);
      else {
        parts.push(part);
        len += part.length;
      }
      if (i >= 0) {
        if (!skip) await flush();
        skip = false;
      }
    }
  }
  if (len) await flush();
}

const child = spawn(program, args, {
  stdio: enabled ? ["pipe", "pipe", "inherit"] : "inherit",
  // A capturing ACP proxy owns this process. Do not also record its native hooks.
  env: enabled ? { ...process.env, DIFFREPLAY_HOST_CAPTURE: "1" } : process.env,
  shell: false,
});
const closed = new Promise((resolve) =>
  child.once("close", (code, signal) => resolve({ code, signal })),
);
child.on("error", () => console.error(tr("acp.process")));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => child.kill(signal));
if (enabled) {
  const stop = () => {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
  };
  child.stdin.on("error", stop);
  process.stdout.on("error", stop);
  const input = pump(process.stdin, child.stdin, fromHost).then(
    () => child.stdin.end(),
    stop,
  );
  const output = pump(child.stdout, process.stdout, fromAgent).catch(stop);
  await closed;
  process.stdin.destroy();
  await Promise.allSettled([input, output]);
  for (const [key, t] of prompts)
    await finish(key, t.cancel ? "canceled" : "interrupted");
}
const { code, signal } = await closed;
if (signal) {
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
} else process.exitCode = code === -2 ? 127 : (code ?? 1);
