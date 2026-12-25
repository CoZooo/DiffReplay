// Verified command-hook formats. See docs/hooks.md for pinned source contracts.
import { fileURLToPath } from "node:url";
import { tr } from "./bridge.mjs";

const common = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"];
const failures = [...common, "PostToolUseFailure", "StopFailure", "SessionEnd"];
const children = ["SubagentStart", "SubagentStop"];
const claude = [...failures, ...children];
export const profiles = {
  claude,
  "claude-agent-teams": claude,
  openclaude: claude,
  codex: [...common, "Interrupt", ...children],
  gemini: ["BeforeAgent", "BeforeTool", "AfterTool", "AfterAgent"],
  cursor: [
    "beforeSubmitPrompt",
    "preToolUse",
    "postToolUse",
    "postToolUseFailure",
    "stop",
  ],
  copilot: [
    "userPromptSubmitted",
    "preToolUse",
    "postToolUse",
    "postToolUseFailure",
    "agentStop",
    "sessionEnd",
    "subagentStart",
    "subagentStop",
  ],
  "qwen-code": claude,
  qoder: failures,
  "qoder-cn": failures,
  codebuddy: failures,
  "codebuddy-code": failures,
  droid: common,
  "factory-droid": common,
  grok: [...common, "StopCancelled", "StopFailure", "PostToolUseFailure"],
  muse: [...claude, "Interrupt"],
  dsh: common,
  devin: common,
  "command-code": ["PreToolUse", "PostToolUse", "Stop"],
  kiro: [...common, "SessionEnd"],
  zcode: [...common, "PostToolUseFailure"],
  antigravity: ["PreInvocation", "PreToolUse", "PostToolUse", "Stop"],
  jcode: ["turn_start", "pre_tool", "post_tool", "turn_end", "session_end"],
  kimi: failures.filter((e) => e !== "SessionEnd"),
};

const quote = (x) => "'" + x.replaceAll("'", "'\\''") + "'";
export function config(backend, managed = false) {
  if (!Object.hasOwn(profiles, backend))
    throw new Error(tr("cli.missingProfile", { backend }));
  const script = fileURLToPath(new URL("./hook.mjs", import.meta.url));
  const command = (name) =>
    [process.execPath, script, backend, name, ...(managed ? ["--managed"] : [])]
      .map(quote)
      .join(" ");
  if (backend === "jcode")
    return (
      "[hooks]\n" +
      profiles.jcode
        .map((event) => event + " = " + JSON.stringify(command(event)))
        .join("\n") +
      "\n"
    );
  if (backend === "antigravity")
    return {
      diffreplay: Object.fromEntries(
        profiles.antigravity.map((event) => {
          const handler = {
            type: "command",
            command: command(event),
            timeout: 10,
          };
          return [
            event,
            [
              event.endsWith("ToolUse")
                ? { matcher: "*", hooks: [handler] }
                : handler,
            ],
          ];
        }),
      ),
    };
  if (backend === "kiro")
    return {
      version: "v1",
      hooks: profiles.kiro.map((trigger) => ({
        trigger,
        name: "diffreplay-" + trigger,
        action: { type: "command", command: command(trigger) },
        timeout: 10,
      })),
    };
  if (backend === "kimi")
    return profiles.kimi
      .map(
        (event) =>
          '[[hooks]]\nevent = "' +
          event +
          '"\ncommand = ' +
          JSON.stringify(command(event)) +
          "\ntimeout = 10\n",
      )
      .join("\n");
  const hooks = Object.fromEntries(
    profiles[backend].map((event) => {
      const cmd = command(event);
      if (backend === "copilot")
        return [event, [{ type: "command", bash: cmd, timeoutSec: 10 }]];
      if (backend === "cursor") return [event, [{ command: cmd }]];
      const item = {
        type: "command",
        command: cmd,
        timeout: backend === "gemini" ? 10000 : event === "Interrupt" ? 3 : 10,
      };
      if (backend === "muse" && event === "Interrupt") item.async = true;
      return [event, [{ hooks: [item] }]];
    }),
  );
  if (backend === "zcode") return { hooks: { enabled: true, events: hooks } };
  if (backend === "cursor" || backend === "copilot")
    return { version: 1, hooks };
  return { hooks };
}
