// Worker notices and labels for the static Orca manifest.
export const messages = {
  "zh": {
    "manifest.name": "Diff Replay",
    "manifest.description": "跨项目浏览 Agent 活动，按轮次和步骤审查、撤销与恢复改动。",
    "manifest.sourceControl": "源代码管理",
    "manifest.openCodeBackend.title": "使用 OpenCode 插件",
    "manifest.openCodeBackend.description": "先安装 OpenCode 端插件，再启用此项以免重复记录。",
    "manifest.backendAgents.title": "由后端独立记录的 Agent",
    "manifest.backendAgents.description": "仅填写已单独配置的后端 ID，以英文逗号分隔，例如 pi,omp。",
    "worker.expired": "内容已过期，请重新打开",
    "worker.busy": "请求过多，请稍后重试",
    "worker.unsupported": "不支持此操作",
    "worker.canceled": "请求已取消",
    "worker.workspace": "本机工作区不可用，请刷新",
    "worker.confirm": "请先在此面板预览并确认",
    "worker.fallback": "{backend}：{error}；继续使用 Orca 事件",
    "worker.log": "Diff Replay：{error}",
    "manual.workspace": "本机工作区不可用",
    "manual.tracked": "该终端已有记录或独立捕获器",
    "manual.terminal": "请选择本工作区的终端",
    "manual.ended": "该手动记录已结束或不可用"
  },
  "en": {
    "manifest.name": "Diff Replay",
    "manifest.description": "Explore agent activity across projects, review diffs by turn or step and preview recovery.",
    "manifest.sourceControl": "Orca Source Control",
    "manifest.openCodeBackend.title": "Use Diff Replay for OpenCode",
    "manifest.openCodeBackend.description": "Install the OpenCode plugin first. This stops duplicate capture in Orca.",
    "manifest.backendAgents.title": "External backends",
    "manifest.backendAgents.description": "Comma-separated IDs with their own capture installed, e.g. pi,omp.",
    "worker.expired": "This view expired. Open it again.",
    "worker.busy": "Too many requests. Try again shortly.",
    "worker.unsupported": "Unsupported action.",
    "worker.canceled": "Request canceled.",
    "worker.workspace": "Local workspace unavailable. Refresh and try again.",
    "worker.confirm": "Preview and confirm the changes in this panel first.",
    "worker.fallback": "{backend}: {error}; continuing with Orca events",
    "worker.log": "Diff Replay: {error}",
    "manual.workspace": "Local workspace unavailable.",
    "manual.tracked": "This terminal is already being tracked.",
    "manual.terminal": "Select a terminal in this workspace.",
    "manual.ended": "Manual capture ended or is no longer available."
  }
}

export function t(lang,key,fields={}) {
  const template = messages[lang]?.[key] ?? messages.en[key]
  if (typeof template !== 'string') throw new Error(key)
  return template.replace(/\{(\w+)\}/g, (_,field) => String(fields[field] ?? ''))
}
