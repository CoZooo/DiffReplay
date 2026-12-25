// Regenerate after updating either host inventory: node tests/matrix.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { structured, terminals } from "../plugins/orca/backends.mjs";
import { profiles } from "../plugins/hooks/profiles.mjs";

const inventory = JSON.parse(
  readFileSync(new URL("../plugins/paseo/providers.json", import.meta.url), "utf8"),
);
const paseo = new Set([...inventory.core, ...inventory.bundled, ...inventory.acp]);
const ids = [...new Set([...paseo, ...terminals, ...structured])].sort();

function guide(id, en) {
  if (id === "antigravity") return "[Antigravity](antigravity.md)";
  if (id === "prime-agent") return en ? "[Follow a local session](pi.md)" : "[观察本机会话](pi.md)";
  if (id === "pi" || id === "omp") return en ? "[Pi or OMP extension](pi.md)" : "[Pi 或 OMP 扩展](pi.md)";
  if (["opencode", "opencode2"].includes(id)) return "[OpenCode 2](opencode.md)";
  if (["claude", "gemini", "qwen-code", "codex"].includes(id)) {
    return en ? "[DiffReplay settings](hooks.md)" : "[插件内设置](hooks.md)";
  }
  if (Object.hasOwn(profiles, id)) return en ? "[Command hooks](hooks.md)" : "[命令钩子](hooks.md)";
  if (inventory.acp.includes(id) || structured.includes(id)) {
    return en ? "[Custom ACP command](acp.md)" : "[自定义 ACP 启动命令](acp.md)";
  }
  return en ? "[Manual capture or a single task](hooks.md)" : "[手动记录或单次任务](hooks.md)";
}

function table(en) {
  const heading = en
    ? "| Backend ID | Paseo | Orca | Optional capture method |"
    : "| 后端 ID | Paseo | Orca | 可选记录方式 |";
  const rows = ids.map((id) => {
    const available = paseo.has(id) ? (en ? "Available" : "可用") : "—";
    const orca = [];
    if (terminals.includes(id)) orca.push(en ? "Terminal" : "终端");
    if (structured.includes(id)) orca.push(en ? "Chat" : "聊天");
    return `| \`${id}\` | ${available} | ${orca.join(en ? ", " : "、") || "—"} | ${guide(id, en)} |`;
  });
  return [heading, "| --- | --- | --- | --- |", ...rows].join("\n");
}

const docs = new URL("../docs/", import.meta.url);
mkdirSync(new URL("en/", docs), { recursive: true });
writeFileSync(new URL("backends.md", docs), `# Agent 兼容性列表

**简体中文** · [English](en/backends.md)

独立终端可用 [CLI 和 Web UI](cli.md)。在宿主中使用时，先安装 [Paseo](paseo.md) 或 [Orca](orca.md) 的 DiffReplay 插件。如果已经能按轮次查看改动，就不需要额外设置。使用 [Antigravity](antigravity.md) 时，Paseo 默认接入，Orca 可在「后端」页启用增强记录。

用页面搜索查找后端 ID。不同平台可能使用不同的名称，例如 \`droid\` 和 \`factory-droid\`。填写设置时，以当前平台显示的 ID 为准。

- 表格列出平台提供的入口。「—」表示没有同名入口。能启动某个 Agent 不代表能自动区分它的每条指令。
- Orca 的「聊天」表示平台提供原生聊天入口。要逐轮记录，可能还需要启用对应后端的增强记录。只有允许修改本地启动命令的 Agent 才能使用 [ACP 配置](acp.md)。
- 如果找不到自定义 Agent，先尝试默认记录。也可以[手动观察终端或记录一次命令](hooks.md)，或在任务前后[创建检查点](review.md)。

${table(false)}

[审查与恢复](review.md) · [常见问题](faq.md) · [返回首页](../README.md)
`);

writeFileSync(new URL("en/backends.md", docs), `# Agent compatibility

[简体中文](../backends.md) · **English**

Standalone terminals can use [CLI and Web](cli.md). For use in a host, install DiffReplay for [Paseo](paseo.md) or [Orca](orca.md) first. If you can already review changes one turn at a time, no extra setup is needed. For [Antigravity](antigravity.md), Paseo captures changes by default. In Orca, you can enable enhanced capture under **Backends**.

Search this page for your backend ID. The same tool can have different names on different platforms, such as \`droid\` and \`factory-droid\`. Use the ID shown on your platform.

- The table shows where you can launch each agent. A dash means the platform has no entry with that ID. Some agents can start tasks without reporting each prompt separately.
- **Chat** means Orca offers a native chat interface. Capturing each turn may require enhanced capture. The [ACP setup](acp.md) works only if you can customize the local launch command.
- If your custom agent isn't listed, try default capture first. You can also [capture a terminal session or a single command](hooks.md), or [save checkpoints](review.md) before and after the task.

${table(true)}

[Review and recovery](review.md) · [FAQ](faq.md) · [Home](../../README.en.md)
`);
