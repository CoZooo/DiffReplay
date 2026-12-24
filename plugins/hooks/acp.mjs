#!/usr/bin/env node
// Transparent ACP stdio observer. No prompt, file content, or tool output is
// sent to the tracker. Both wire directions preserve the original bytes.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { run, tr } from "./bridge.mjs";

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
const enabled = !opts.has("--only") || args.includes(opts.get("--only"));
const prepareAgent = opts.get("--prepare-only");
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

async function sample(t, paths) {
  if (!t.id) return;
  for (const path of paths) t.paths.add(path);
  if (process.env.DIFFREPLAY_SAMPLES === "0") return;
  // A sample without paths records the file state, not an ownership claim.
  if (!paths.length && Date.now() - t.sampled < 500) return;
  t.sampled = Date.now();
  await capture(t.root, {
    op: "evidence",
    id: t.id,
    source: "agent",
    paths,
    sample: true,
  });
}

async function finish(key, status) {
  const t = prompts.get(key);
  if (!t) return;
  prompts.delete(key);
  for (const [i, w] of writes) if (w.turn === t) writes.delete(i);
  if (t.id)
    await capture(t.root, { op: "end", id: t.id, status, paths: [...t.paths] });
}

async function fromHost(msg) {
  const { method, params: p, id: key } = msg;
  if (prepareAgent) {
    // Paseo emits its native start before dispatch, but both processes race
    // to reach SQLite. The atomic gate waits for the baseline if it already
    // exists; otherwise the native start consumes this preflight snapshot.
    if (method === "session/prompt" && id(key) && sessionId(p?.sessionId)) {
      await capture(opts.get("--cwd"), {
        op: "prepare",
        kind: "dispatch",
        unlessActive: true,
        platform,
        backend,
        agent: prepareAgent,
      });
    }
    return;
  }
  if (!method) {
    const write = writes.get(key);
    writes.delete(key);
    if (write && "result" in msg && !msg.error)
      await sample(write.turn, [write.path]);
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
  const t = { root, session, tools: new Map(), paths: new Set(), sampled: 0 };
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
}

async function updateTool(t, u) {
  if (
    !t ||
    !u ||
    !["tool_call", "tool_call_update"].includes(u.sessionUpdate) ||
    !id(u.toolCallId)
  )
    return;
  const info = t.tools.get(u.toolCallId) ?? { paths: [] };
  if (u.kind) info.kind = u.kind;
  if (Array.isArray(u.content)) {
    info.paths = u.content
      .filter((c) => c?.type === "diff" && typeof c.path === "string" && c.path)
      .map((c) => c.path);
  }
  if (!["completed", "failed", "cancelled", "canceled"].includes(u.status)) {
    t.tools.set(u.toolCallId, info);
    return;
  }
  t.tools.delete(u.toolCallId);
  if (["edit", "delete", "move"].includes(info.kind)) {
    await sample(t, u.status === "completed" ? info.paths : []);
  } else if (info.kind === "execute") await sample(t, []);
}

async function fromAgent(msg) {
  if (prepareAgent) return;
  const { method, params: p, id: key, result, error } = msg;
  if (method === "fs/write_text_file" && id(key)) {
    const t = active(p?.sessionId);
    if (t && typeof p.path === "string" && p.path)
      writes.set(key, { turn: t, path: p.path });
  } else if (method === "session/update") {
    await updateTool(active(p?.sessionId), p?.update);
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
