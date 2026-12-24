import { isAbsolute } from "node:path";
import { run, tr } from "./bridge.mjs";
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
    /^(error|failure|failed|denied|cancelled|canceled)$/i.test(
      response.status ?? response.resultType,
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
  if (!asChild && profile === "codex") req.turn = string(data.turn_id);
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
    req.sample = env.DIFFREPLAY_SAMPLES !== "0";
  } else {
    req.event = "end";
    if (
      profile === "antigravity" &&
      (data.fullyIdle === false || data.fully_idle === false)
    )
      return;
    const reason =
      data.terminationReason ?? data.termination_reason ?? data.status;
    req.status =
      event === "interrupt" ||
      event === "stopcancelled" ||
      /cancel|abort/i.test(reason)
        ? "canceled"
        : event === "stopfailure" || data.error || /error|fail/i.test(reason)
          ? "failed"
          : ["sessionend", "session_end"].includes(event)
            ? "interrupted"
            : "completed";
  }
  return { cwd, req };
}

export async function receive(profile, name, input) {
  if (!profile) {
    // Local upstream event envelope: reject write/restore requests, accept only observations.
    if (!["prepare", "begin", "ensure", "sample", "end"].includes(input.event))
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
    });
  }
  const message = normalize(profile, name, input);
  if (message) return run(message.cwd, message.req);
}
