# Optional host patches · 可选宿主补丁

Diff Replay runs without these patches. They modify the host applications, not the plugins. The patches include context from the upstream files; those portions retain the original notices and licenses.

常规安装无需这些补丁。它们修改的是宿主应用。补丁中引用的上游代码保留原作者的版权声明和许可。

| Patch | Purpose · 用途 | Upstream · 上游许可 |
| --- | --- | --- |
| [paseo-before-dispatch.patch](paseo-before-dispatch.patch) | Capture the baseline before dispatch · 在发送指令前保存基线 | [Paseo](LICENSE.paseo) |
| [orca-structured-turn.patch](orca-structured-turn.patch) | Observe structured chat turns · 记录结构化聊天轮次 | [Orca](LICENSE.orca) |
| [orca-native-turn.patch](orca-native-turn.patch) | Open the matching turn from chat · 从原生对话打开对应轮次 | [Orca](LICENSE.orca) |
