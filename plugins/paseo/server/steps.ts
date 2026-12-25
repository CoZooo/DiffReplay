import { createHash, randomUUID } from "node:crypto";
import type { StepDetail, StepRecord } from "../shared/steps";
import { mutation, type Item } from "./evidence";
import { run } from "./bridge.mjs";

type Tool = Extract<Item, { type: "tool_call" }>;
type Row = { turnId?: string; item: Item; timestamp?: string; seqStart?: number };
type Details = Pick<StepRecord, "command" | "args" | "result" | "exitCode" | "capture">;
function stableKey(raw: string) {
  if (!raw) return randomUUID();
  // One malformed extension identifier must not reject a whole import batch.
  return raw.length <= 512 && !raw.includes("\0")
    ? raw
    : "id:" + createHash("sha256").update(raw).digest("hex");
}

function time(raw?: string) {
  const value = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

// Some providers embed control blocks in a public text field. Never pass
// these, separate reasoning records, images, or provider metadata to storage.
function visible(text: string) {
  return text.replace(
    /<(system(?:[-_](?:prompt|reminder|instructions))?|developer(?:[-_]message)?|think(?:ing)?|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    "",
  );
}

function publicValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return visible(value);
  if (!value || typeof value !== "object") return value;
  if (depth >= 12) return undefined;
  if (Array.isArray(value)) return value.map((v) => publicValue(v, depth + 1));
  const role = (value as Record<string, unknown>).role;
  if (typeof role === "string" && /^(system|developer|analysis|reasoning|thinking)$/i.test(role))
    return undefined;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          !/^(?:_.*|environment|env|headers|system(?:[-_]?prompt|[-_]?instructions?)?|developer(?:[-_]?message)?|analysis|reasoning.*|thinking.*|internal.*|trace.*|metadata|context|messages|history|instructions|stack)$/i.test(
            key,
          ),
      )
      .map(([key, v]) => [key, publicValue(v, depth + 1)]),
  );
}

// Explicitly map the normalized SDK union. The unfiltered event includes
// agent messages, nested provider metadata and context not visible in chat.
function payload(tool: Tool): Details {
  const d = tool.detail;
  switch (d.type) {
    case "shell":
      return {
        command: d.command,
        args: { command: d.command, cwd: d.cwd },
        result: d.output,
        exitCode: d.exitCode ?? undefined,
      };
    case "read":
      return {
        args: { filePath: d.filePath, offset: d.offset, limit: d.limit },
        result: d.content,
        capture: false,
      };
    case "write":
      return { args: { filePath: d.filePath, content: d.content } };
    case "edit":
      return {
        args: { filePath: d.filePath, oldString: d.oldString, newString: d.newString },
        result: d.unifiedDiff,
      };
    case "search":
      return {
        args: { query: d.query, mode: d.mode },
        result: d.content ?? d.webResults ?? d.filePaths,
        capture: false,
      };
    case "fetch":
      return {
        args: { url: d.url, prompt: d.prompt },
        result: d.result ?? d.codeText,
        capture: false,
      };
    case "worktree_setup":
      return {
        args: { worktreePath: d.worktreePath, branchName: d.branchName },
        result: d.commands,
      };
    case "sub_agent":
      return {
        args: { type: d.subAgentType, description: d.description },
        result: d.actions?.map((a) => ({
          index: a.index,
          toolName: a.toolName,
          summary: a.summary,
        })),
      };
    case "plain_text":
      return { result: d.text, capture: false };
    case "plan":
      return { result: d.text, capture: false };
    case "unknown":
      return { args: d.input, result: d.output };
  }
}

function toolRecord(tool: Tool, phase: StepRecord["phase"], timestamp?: string): StepRecord {
  const eventTime = time(timestamp);
  const info = payload(tool);
  const paths = mutation(tool) ?? [];
  const failed = tool.status === "completed" && info.exitCode != null && info.exitCode !== 0;
  const error =
    typeof tool.error === "string"
      ? tool.error
      : (tool.error as { message?: unknown } | null)?.message;
  const result = error == null ? info.result : { error, output: info.result };
  return {
    phase,
    key: stableKey(tool.callId),
    kind: tool.detail.type === "sub_agent" ? "subagent" : "tool",
    name: tool.name || tool.detail.type,
    status: failed ? "failed" : tool.status,
    ...(tool.status === "running" ? { started: eventTime } : { ended: eventTime }),
    command: info.command ? visible(info.command) : undefined,
    args: publicValue(info.args),
    result: publicValue(result),
    exitCode: info.exitCode,
    capture: info.capture,
    paths,
    artifacts: paths,
  };
}

function publicTool(item: Item): item is Tool {
  return (
    item.type === "tool_call" &&
    !/^(?:reasoning|thinking|internal|analysis|system_prompt|system_message)$/i.test(item.name)
  );
}

const fields = ["command", "args", "result", "text"] as const;
type Receipt = Pick<StepDetail, "turnId" | "kind" | "status" | "started" | "ended" | "exitCode"> & {
  name: string;
  paths: string[];
  written: (typeof fields)[number][];
};

// Stream boundaries are sampled as soon as possible. Partial assistant text is
// accumulated, never snapshotted per token. At settlement prefer the host's
// projected rows over fragments seen partway through a stream.
export class StepRecorder {
  private running = new Set<string>();
  private finished = new Set<string>();
  private liveMessages = new Map<string, StepRecord>();
  private previous?: string;
  private imports = new Map<string, StepRecord>();
  private saved = new Map<string, Receipt>();

  // Observation is not acknowledgement: a failed write must be retried from
  // history. Keep field names only, never a second copy of the tool payload.
  acknowledge(step: StepRecord, result: StepDetail) {
    if (
      step.phase === "start" ||
      !result?.id ||
      result.key !== step.key ||
      result.kind !== step.kind
    )
      return;
    const { turnId, kind, status, started, ended, exitCode } = result;
    this.saved.set(step.key, {
      turnId,
      kind,
      status,
      started,
      ended,
      exitCode,
      name: step.name,
      paths: step.paths ?? [],
      written: fields.filter((field) => result[field] != null),
    });
  }

  private pending(turnId: string, event: StepRecord) {
    const prior = this.saved.get(event.key);
    if (!prior || prior.turnId !== turnId || prior.kind !== event.kind || event.parentKey)
      return true;
    // The core's import operation only fills absent payload fields. Preserve
    // the same rule for masked or truncated fields when sending a delta.
    for (const field of prior.written) delete event[field];
    return (
      fields.some((field) => event[field] != null) ||
      event.name !== prior.name ||
      event.status !== prior.status ||
      (event.exitCode != null && prior.exitCode !== event.exitCode) ||
      (event.started != null && prior.started == null) ||
      (event.ended != null && prior.ended == null) ||
      event.paths?.some((p) => !prior.paths.includes(p))
    );
  }

  private message(row: Row, live: boolean) {
    const { item } = row;
    if (item.type !== "user_message" && item.type !== "assistant_message") return;
    const kind = item.type === "user_message" ? "user" : "assistant";
    const id = (item.type === "user_message" ? item.clientMessageId : undefined) ?? item.messageId;
    const key =
      live && kind === "assistant" && !id && this.previous
        ? this.previous
        : stableKey(kind + ":" + (id ?? row.seqStart ?? randomUUID()));
    const old = live ? this.liveMessages.get(key) : undefined;
    if (kind === "user" && id && old?.text === item.text) return;
    const text = (old?.text ?? "") + item.text;
    return {
      key,
      kind,
      phase: live ? "point" : "import",
      status: "completed",
      name: kind,
      text,
      started: old?.started ?? time(row.timestamp),
    } satisfies StepRecord;
  }

  private children(tool: Tool, parent: string) {
    if (tool.detail.type !== "sub_agent") return;
    for (const action of tool.detail.actions ?? []) {
      const key = stableKey(parent + ":action:" + action.index);
      this.imports.set(key, {
        key,
        parentKey: parent,
        phase: "import",
        kind: "tool",
        name: action.toolName,
        status: "unknown",
        text: action.summary ? visible(action.summary) : undefined,
        capture: false,
      });
    }
  }

  observe(row: Row): StepRecord | undefined {
    const item = row.item;
    if (item.type === "user_message" || item.type === "assistant_message") {
      const message = this.message(row, true);
      if (message) {
        this.liveMessages.set(message.key, message);
        this.previous = message.kind === "assistant" ? message.key : undefined;
        if (
          item.type === "user_message" &&
          (item.messageId || item.clientMessageId || row.seqStart != null)
        ) {
          const text = visible(message.text);
          if (text.trim()) return { ...message, text, capture: false };
        }
      }
      return;
    }
    if (!publicTool(item)) return;
    this.previous = undefined;
    const key = stableKey(item.callId);
    if (item.status === "running") {
      if (this.running.has(key) || this.finished.has(key)) return;
      this.running.add(key);
      return toolRecord(item, "start", row.timestamp);
    }
    this.children(item, key);
    if (this.finished.has(key)) return;
    this.finished.add(key);
    // A completed-only row cannot establish a preimage. Keep its metadata
    // and let the Turn's own net diff account for the observed changes.
    if (!this.running.delete(key)) {
      return { ...toolRecord(item, "import", row.timestamp), capture: false };
    }
    return toolRecord(item, "finish", row.timestamp);
  }

  async settle(cwd: string, turnId: string, rows: Row[], delegate = false) {
    const messages = new Map<string, StepRecord>();
    const projectedKinds = new Set<string>();
    for (const row of rows) {
      const message = this.message(row, false);
      if (message) {
        projectedKinds.add(message.kind);
        messages.set(message.key, message);
      }
      if (!delegate && publicTool(row.item)) {
        const tool = row.item;
        this.children(tool, stableKey(tool.callId));
        const event = toolRecord(tool, "import", row.timestamp);
        this.imports.set(event.key, event);
      }
    }
    for (const [key, m] of this.liveMessages) {
      if (!projectedKinds.has(m.kind)) messages.set(key, m);
    }
    for (const [key, m] of messages) {
      const text = visible(m.text ?? "");
      if (!text.trim()) continue;
      this.imports.set(key, { ...m, text, phase: "import" });
    }
    if (delegate && this.imports.size) {
      for (const kind of ["user", "assistant"]) {
        if (![...this.imports.values()].some((s) => s.kind === kind)) continue;
        const existing = await run(cwd, { op: "steps", turnId, kind, limit: 1 });
        if (existing.total)
          for (const [key, m] of this.imports) if (m.kind === kind) this.imports.delete(key);
      }
    }
    const events = [...this.imports.values()].filter((event) => this.pending(turnId, event));
    for (let i = 0; i < events.length; i += 32) {
      await run(cwd, { op: "recordSteps", turnId, steps: events.slice(i, i + 32) });
    }
  }
}
