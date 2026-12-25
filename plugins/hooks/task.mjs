#!/usr/bin/env node
// One invocation = one explicit task. Does not interpret terminal output.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { run, tr } from "./bridge.mjs";

const [name, delimiter, program, ...args] = process.argv.slice(2);
if (!name || delimiter !== "--" || !program) {
  console.error(
    tr("cli.usage", {
      command: "node task.mjs BACKEND -- EXECUTABLE [ARG ...]",
    }),
  );
  process.exit(2);
}
const env = process.env;
const root = process.cwd();
const session = env.DIFFREPLAY_SESSION || randomUUID();
const turn = env.DIFFREPLAY_HOST_CAPTURE === "1" ? null : await run(root, {
  op: "begin",
  platform: env.DIFFREPLAY_PLATFORM || "cli",
  agent: env.DIFFREPLAY_AGENT || session,
  backend: env.DIFFREPLAY_BACKEND || name,
  parent: env.DIFFREPLAY_PARENT,
  session,
  turn: "task-" + randomUUID(),
});
const child = spawn(program, args, {
  stdio: "inherit", shell: false, env: { ...env, DIFFREPLAY_HOST_CAPTURE: "1" },
});
let launchError;
child.once("error", (error) => {
  launchError = error;
});
const forward = new Map();
for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"]) {
  const handle = () => {
    if (!child.killed) child.kill(sig);
  };
  forward.set(sig, handle);
  process.on(sig, handle);
}
const { code, signal } = await new Promise((resolve) =>
  child.once("close", (code, signal) => resolve({ code, signal })),
);
for (const [sig, handle] of forward) process.off(sig, handle);
const status =
  signal === "SIGINT"
    ? "canceled"
    : signal
      ? "interrupted"
      : code === 0
        ? "completed"
        : "failed";
try {
  if (turn) await run(root, { op: "end", id: turn.id, status });
} catch (error) {
  console.error("[Diff Replay] " + turn.id + ": " + error.message);
}
if (launchError) console.error(launchError.message);
if (signal) process.kill(process.pid, signal);
else process.exitCode = launchError ? 127 : (code ?? 1);
