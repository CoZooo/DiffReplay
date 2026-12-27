import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { run, tr, turnOnly } from "./bridge.mjs";
import { profiles } from "./profiles.mjs";

const string = (...values) =>
  values.find((x) => typeof x === "string" && x.trim() && !x.includes("\0"));
function object(raw) {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" ? raw : {};
}
function evidence(profile, data) {
  const input = object(
    data.tool_input ??
      data.toolInput ??
      data.toolArgs ??
      data.input ??
      data.toolCall?.args,
  );
  const raw =
    data.tool_response ??
    data.toolResponse ??
    data.tool_result ??
    data.toolResult ??
    data.output ??
    data.tool_output;
  const response = object(raw);
  const name = string(
    data.tool_name,
    data.toolName,
    data.tool,
    data.toolCall?.name,
  )?.toLowerCase();
  if (
    !name ||
    (raw == null &&
      !(profile === "antigravity" && data.toolCall && data.error === "")) ||
    response.error ||
    response.isError ||
    response.is_error ||
    response.success === false ||
    response.exit_code ||
    response.exitCode ||
    response.exit ||
    data.exit_code ||
    data.exitCode ||
    /^(error|failure|failed|denied|cancelled|canceled)$/i.test(
      response.status ?? response.resultType ?? data.status,
    ) ||
    data.error ||
    data.is_error ||
    data.success === false
  )
    return [];
  if (name === "apply_patch") {
    // Only paths from a successful result, never the patch request or a shell string.
    const out =
      typeof raw === "string" ? raw : string(response.output, response.text);
    if (!out || !/^Success\. Updated the following files:/m.test(out))
      return [];
    return [...out.matchAll(/^[AMD] (.+)$/gm)].map((m) => m[1]);
  }
  if (
    !/^(write|edit|replace|multiedit|notebookedit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|create_file|create|insert|str_replace|str_replace_editor|fs_write|file_edit|file_write)$/.test(
      name,
    )
  )
    return [];
  if (
    name === "str_replace_editor" &&
    !["create", "str_replace", "insert"].includes(input.command)
  )
    return [];
  if (
    profile === "copilot" &&
    response.resultType !== "success" &&
    response.success !== true
  )
    return [];
  if (
    typeof raw === "string" &&
    /^\s*(error|failed|denied|aborted)\b/i.test(raw)
  )
    return [];
  const target = string(
    response.filePath,
    response.file_path,
    response.path,
    input.file_path,
    input.filePath,
    input.path,
    input.notebook_path,
    input.target_file,
    input.Path,
    input.TargetFile,
    input.AbsolutePath,
  );
  return target ? [target] : [];
}

function callIdentity(data, profile) {
  const id =
    data.tool_use_id ??
    data.toolUseId ??
    data.call_id ??
    data.toolCallId ??
    data.tool_call_id ??
    data.toolCall?.id;
  if (typeof id === "string" && id.trim() && !id.includes("\0"))
    return "tool:" + id;
  if (Number.isSafeInteger(id)) return "tool-number:" + id;
  if (profile === "antigravity" && Number.isSafeInteger(data.stepIdx))
    return "step:" + data.stepIdx;
}

// Pass only public message text and a single call's fields. Never persist the
// host envelope, permissions, system context, environment, or transcript.
function observedStep(event, profile, data, req, env, child) {
  if (event === "subagentstart" || event === "subagentstop") {
    return {
      kind: "subagent",
      key: "child:" + child,
      name: string(data.agent_type, data.agentType) || "subagent",
      phase: event === "subagentstart" ? "start" : "finish",
      status: req.status,
      capture: false,
    };
  }
  if (req.event === "begin" || req.event === "end") {
    const user = req.event === "begin";
    const text = user
      ? string(data.prompt, data.user_prompt, data.userPrompt)
      : string(
          data.last_assistant_message,
          data.lastAssistantMessage,
          profile === "gemini" && data.prompt_response,
        );
    if (!text) return;
    const kind = user ? "user" : "assistant";
    return { kind, name: kind, text, key: kind + ":message", phase: "point" };
  }
  if (event === "preinvocation") return;
  const name = string(
    data.tool_name,
    data.toolName,
    data.tool,
    data.toolCall?.name,
  );
  if (!name || /^(thinking|reasoning|analysis|system|developer)$/i.test(name))
    return;
  const args = object(
    data.tool_input ??
      data.toolInput ??
      data.toolArgs ??
      data.input ??
      data.toolCall?.args,
  );
  const command = string(
    args.command,
    args.cmd,
    args.CommandLine,
    args.commandLine,
    data.command,
  );
  const step = {
    key: callIdentity(data, profile),
    kind: "tool",
    name,
    command,
    args: Object.keys(args).length ? args : undefined,
    capture: env.DIFFREPLAY_SAMPLES !== "0",
  };
  if (req.event === "ensure") return { ...step, phase: "start" };
  const result =
    data.tool_response ??
    data.toolResponse ??
    data.tool_result ??
    data.toolResult ??
    data.output ??
    data.tool_output ??
    data.error_message ??
    data.error;
  const response = object(result);
  const rawCode =
    response.exit_code ??
    response.exitCode ??
    response.exit ??
    data.exit_code ??
    data.exitCode;
  const exitCode = Number.isInteger(rawCode) ? rawCode : undefined;
  const state = String(
    response.status ?? response.resultType ?? data.status ?? "",
  );
  const failed = Boolean(
    data.error ||
      data.is_error ||
      response.error ||
      response.is_error ||
      response.isError ||
      response.success === false ||
      data.success === false ||
      exitCode ||
      event === "posttoolusefailure" ||
      /^(error|failed|failure|denied)$/i.test(state),
  );
  const success = Boolean(
    exitCode === 0 ||
      req.paths?.length ||
      response.success === true ||
      data.success === true ||
      /^(completed|success|ok)$/i.test(state) ||
      (event === "posttooluse" &&
        ["claude", "codex", "openclaude"].includes(profile)),
  );
  const status = /cancel|abort/i.test(state)
    ? "canceled"
    : failed
      ? "failed"
      : success
        ? "completed"
        : "unknown";
  if (failed || status === "canceled") req.paths = [];
  return {
    ...step,
    phase: "finish",
    result,
    status,
    exitCode,
    paths: req.paths,
  };
}

export function normalize(profile, name, data, env = process.env) {
  if (!Object.hasOwn(profiles, profile) || !profiles[profile].includes(name))
    throw new Error(tr("cli.unsupported"));
  const cwd = string(
    data.cwd,
    data.working_directory,
    data.workspacePaths?.length === 1 && data.workspacePaths[0],
    profile === "jcode" && env.JCODE_HOOK_CWD,
    data.workspace_roots?.length === 1 && data.workspace_roots[0],
    process.cwd(),
  );
  if (!isAbsolute(cwd)) throw new Error(tr("cli.root"));
  const only = turnOnly();
  const platform = env.DIFFREPLAY_PLATFORM || "cli";
  const backend = env.DIFFREPLAY_BACKEND || profile;
  const session = string(
    data.session_id,
    data.sessionId,
    data.sessionID,
    data.conversation_id,
    data.conversationId,
    data.thread_id,
    profile === "jcode" && env.JCODE_HOOK_SESSION_ID,
    env.DIFFREPLAY_SESSION,
    env.DIFFREPLAY_AGENT,
  );
  if (!session) throw new Error(tr("cli.session"));
  const agent = env.DIFFREPLAY_AGENT || session;
  const event = name.toLowerCase();
  const root =
    profile === "antigravity" &&
    string(data.rootConversationId, data.parentConversationId);
  const child = string(data.agent_id, data.agentId, data.subagent_id);
  const sub = event === "subagentstart" || event === "subagentstop";
  if (sub && !child) return;
  const asChild =
    child && (sub || data.agent_type || data.agentType || data.subagent_id);
  const req = {
    op: "event",
    backend,
    platform,
    agent: asChild ? agent + ":" + child : agent,
    session,
    parent: asChild ? agent : root && root !== session ? root : undefined,
  };
  if (profile === "codex") req.turn = string(data.turn_id);
  if (profile === "cursor") req.turn = string(data.generation_id);
  if (
    [
      "userpromptsubmit",
      "userpromptsubmitted",
      "beforesubmitprompt",
      "beforeagent",
      "subagentstart",
      "turn_start",
    ].includes(event)
  ) {
    req.event = "begin";
  } else if (
    ["pretooluse", "beforetool", "pre_tool", "preinvocation"].includes(event)
  ) {
    req.event = "ensure";
  } else if (
    ["posttooluse", "posttoolusefailure", "aftertool", "post_tool"].includes(
      event,
    )
  ) {
    req.event = "sample";
    req.paths = event === "posttoolusefailure" ? [] : evidence(profile, data);
    req.sample = !only && env.DIFFREPLAY_SAMPLES !== "0";
  } else {
    req.event = "end";
    if (
      profile === "antigravity" &&
      (data.fullyIdle === false || data.fully_idle === false)
    )
      return;
    const reason =
      data.terminationReason ?? data.termination_reason ?? data.status;
    if (event === "interrupt") {
      // Paseo 可能为追加消息中断当前轮次，不能视为用户取消任务。
      req.status = platform === "paseo" ? "interrupted" : "canceled";
    } else if (event === "stopcancelled" || /cancel|abort/i.test(reason)) {
      req.status = "canceled";
    } else if (event === "stopfailure" || data.error || /error|fail/i.test(reason)) {
      req.status = "failed";
    } else {
      req.status = ["sessionend", "session_end"].includes(event) ? "interrupted" : "completed";
    }
  }
  if (profile === "codex" || profile === "antigravity") {
    req.recorder = env.DIFFREPLAY_HOOK_SOURCE || "manual";
    // A model invocation isn't a turn: several are possible in one agy turn.
    // Persist opaque replay receipts for technical IDs only, never prompt or
    // tool text. An absent ID is not grounds for coalescing identical edits.
    if (
      event === "preinvocation" &&
      Number.isSafeInteger(data.invocationNum) &&
      Number.isSafeInteger(data.initialNumSteps)
    ) {
      req.invocation = [data.invocationNum, data.initialNumSteps];
    }
    if (event === "pretooluse" || event === "posttooluse") {
      const key = callIdentity(data, profile);
      if (key) req.callId = createHash("sha256").update(key).digest("hex");
    }
  }
  if (!only) req.step = observedStep(event, profile, data, req, env, child);
  return { cwd, req };
}

export async function receive(profile, name, input) {
  if (!profile) {
    // Local upstream event envelope: reject write/restore requests, accept only observations.
    if (
      !["prepare", "begin", "ensure", "sample", "end", "step"].includes(
        input.event,
      )
    )
      throw new Error(tr("cli.event"));
    if (
      input.event === "step" &&
      (!input.turn || input.step?.phase !== "import")
    )
      throw new Error(tr("cli.event"));
    const {
      cwd,
      event,
      agent,
      backend,
      platform,
      session,
      turn,
      parent,
      paths,
      status,
    } = input;
    if (event === "step" && turnOnly()) {
      // A late import may be the only source of verified write paths.
      const written = input.step.status === "completed" ? input.step.paths : undefined;
      if (!Array.isArray(written) || !written.length) return;
      return run(cwd, {
        op: "event", event, agent, backend, platform, session, turn, parent,
        step: { phase: "import", paths: written },
      });
    }
    return run(cwd, {
      op: "event",
      event,
      agent,
      backend,
      platform,
      session,
      turn,
      parent,
      paths,
      status,
      step: event === "step" ? input.step : undefined,
    });
  }
  const message = normalize(profile, name, input);
  if (message) return run(message.cwd, message.req);
}
