import type { PluginHookContext } from "@getpaseo/plugin/server";

type AgentRef = ReturnType<PluginHookContext["paseo"]["agents"]["ref"]>;
type TimelinePage = Awaited<ReturnType<AgentRef["timeline"]["refetch"]>>;
export type Item = TimelinePage["entries"][number]["item"];

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

// Codex and OpenCode combine multiple edits into one preview. Only parse
// structural headers; hunk content and free-form tool output are not paths.
function diffPaths(text: string, add: (value: unknown) => void) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length - 2; i++) {
    const header = lines[i];
    if (!header.startsWith("diff --git a/")) continue;
    const left = lines[i + 1],
      right = lines[i + 2];
    if (left.startsWith("rename from ") && right.startsWith("rename to ")) {
      const old = left.slice(12),
        next = right.slice(10);
      if (header === "diff --git a/" + old + " b/" + next) {
        add(old);
        add(next);
      }
      continue;
    }
    if (!left.startsWith("--- ") || !right.startsWith("+++ ")) continue;
    const old = left.startsWith("--- a/") ? left.slice(6) : undefined;
    const next = right.startsWith("+++ b/") ? right.slice(6) : undefined;
    if ((!old && left !== "--- /dev/null") || (!next && right !== "+++ /dev/null")) continue;
    if (header === "diff --git a/" + (old ?? next) + " b/" + (next ?? old)) {
      add(old);
      add(next);
    }
  }
}

// A non-null result is worth sampling. An empty set (e.g. Shell) explicitly
// means this event provides no evidence of ownership for any particular file.
export function mutation(item: Item): string[] | null {
  if (item.type !== "tool_call" || item.status === "running") return null;
  const d = item.detail;
  if (d.type === "shell" || d.type === "sub_agent") return [];
  const name = item.name.toLowerCase();
  const patch = ["apply_patch", "apply_diff", "patch"].includes(name);
  const structured = d.type === "edit" || d.type === "write";
  if (!structured && !(d.type === "unknown" && patch && !item.mcp)) return null;
  if (item.status !== "completed") return [];

  const paths = new Set<string>();
  function add(value: unknown) {
    if (
      typeof value === "string" &&
      value.trim() &&
      value !== "/dev/null" &&
      !/[\0\r\n]/.test(value) &&
      !value.includes("://")
    )
      paths.add(value);
  }
  if (structured) {
    // Generic ACP substitutes the title if it has no location or path.
    if (!(item.metadata?.kind && d.filePath === item.metadata.title)) add(d.filePath);
    if (d.type === "edit" && d.unifiedDiff) diffPaths(d.unifiedDiff, add);
  }
  if (d.type === "unknown") {
    const files = record(d.output)?.files;
    if (Array.isArray(files))
      for (const value of files) {
        const file = record(value);
        if (file && ["add", "delete", "update", "modify", "move"].includes(String(file.kind))) add(file.path);
      }
  }
  const files = item.metadata?.files;
  if (Array.isArray(files))
    for (const value of files) {
      const file = record(value);
      if (file && ["added", "deleted", "modified", "renamed"].includes(String(file.status))) add(file.file);
    }
  return [...paths];
}
