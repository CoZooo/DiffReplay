// Exercise the actual panel & timeline component graph on Node. Paseo owns the
// native view primitives, workspace context, and transport; emulate only those.
const { test } = require("node:test");
const { createRequire } = require("node:module");
const pluginRequire = createRequire(require.resolve("../plugins/paseo/package.json"));
const R = pluginRequire("react-test-renderer");
const ts = pluginRequire("typescript"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const React = pluginRequire("react"),
  { act } = React,
  { QueryClient, QueryClientProvider } = pluginRequire("@tanstack/react-query");
global.IS_REACT_ACT_ENVIRONMENT = true;
let turnOnly = false;
const modeWrites = [];
async function recording(input) {
  if (typeof input.turnOnly === "boolean") {
    turnOnly = input.turnOnly;
    modeWrites.push(turnOnly);
  }
  return { turnOnly };
}
let calls = [],
  hostLocale = "zh-CN",
  opens = [],
  previewId = 0,
  untracked = true,
  indexed = false,
  conflicts = [];
const workspaceReads = [];
const overviewRows = ["main", "mobile", "docs"].map((branch, i) => ({
  branch,
  workspaceId: "tree-" + i,
  project: i === 2 ? "/data/docs/.git" : "/data/main/.git",
  projectName: i === 2 ? "Guides" : "Orbit",
  name: branch,
  worktree: "/data/" + branch,
  available: i < 2,
  turns: i === 2 ? 0 : i + 1,
  steps: 0,
  agents: 0,
  sessions: 0,
  latest: i === 2 ? null : 3000 + i,
  lastTurn:
    i === 2
      ? null
      : {
          backend: "codex",
          id: "last-" + i,
          status: "completed",
          additions: 4,
          deletions: 2,
        },
}));
const stats = { count: 1, additions: 3, deletions: 1 };
const turn = {
  ...stats,
  id: "t",
  platform: "paseo",
  agent: "a",
  status: "completed",
  before: "b",
  after: "c",
  started: 42,
  backend: "codex",
  session: 'plugin:{"version":1,"data":{"sessionId":"agy-local"}}',
  turn: "key",
};
const file = {
  ...stats,
  path: "x.ts",
  source: "agent",
  status: "modified",
  binary: false,
  before: "const a=43;",
  after: "const a=99;",
  beforeSize: 11,
  afterSize: 11,
  beforeMode: "100644",
  afterMode: "100644",
  hunks: [{ index: 0, header: "@@ -1,1 +1,1 @@", lines: ["-const a=43;", "+const a=99;"] }],
};
const diff = { ...stats, files: [file], warnings: [] };
const step = {
  ...turn,
  id: "step-write",
  turnId: "t",
  name: "shell",
  kind: "tool",
  key: "call-one",
  parentKey: null,
  started: 1000,
  ended: 2250,
  duration: 1250,
  command: "printf hello",
  args: { cwd: "workspace" },
  result: { output: "hello", exitCode: 0 },
  exitCode: 0,
  artifacts: ["x.ts"],
  stagedCount: 1,
  redacted: false,
  truncated: false,
  summary: "printf hello",
  text: null,
};
const rows = [
  {
    ...step,
    id: "error",
    key: "call-failed",
    name: "build",
    status: "failed",
    command: "make check",
    result: "failed",
    exitCode: 1,
    before: null,
    after: null,
    started: null,
    ended: 2800,
    duration: null,
    count: 0,
    artifacts: [],
  },
  step,
  {
    ...step,
    id: "step-doc",
    key: "call-doc",
    name: "write_file",
    command: null,
    summary: "docs/guide.md",
    artifacts: ["docs/guide.md"],
    before: "doc-before",
    after: "doc-after",
    args: { filePath: "docs/guide.md" },
    result: null,
    started: 930,
    ended: 990,
    duration: 60,
    exitCode: null,
  },
  {
    ...step,
    id: "message",
    name: "user",
    kind: "user",
    key: "m",
    before: null,
    after: null,
    started: 900,
    ended: null,
    duration: null,
    command: null,
    result: null,
    text: "**Build**",
    summary: "Build",
    exitCode: null,
    count: 0,
    artifacts: [],
  },
];
async function call({ workspaceId, agentId, request: q }) {
  if (workspaceId.startsWith("tree-")) {
    assert.equal(agentId, undefined);
    workspaceReads.push({ workspaceId, q });
  } else {
    assert.equal(workspaceId, "w");
    assert.equal(agentId, "a");
  }
  calls.push(q);
  if (q.op === "steps") {
    const available = rows.filter(
      (s) =>
        (!q.kind || s.kind === q.kind) &&
        (!q.status || s.status === q.status) &&
        (!q.search || s.command?.includes(q.search)),
    );
    return { steps: available, total: available.length, warnings: [] };
  }
  if (q.op === "step") return rows.find((s) => s.id === q.id);
  if (q.op === "history")
    return {
      root: "/data",
      turns: q.path
        ? [
            {
              ...turn,
              fileVersions: [
                { layer: "worktree", beforePath: "previous.ts", afterPath: "x.ts" },
                { layer: "staged", beforePath: null, afterPath: "x.ts" },
              ],
            },
            {
              ...turn,
              id: "older",
              turn: "prior",
              fileVersions: [{ layer: "worktree", beforePath: "previous.ts", afterPath: "previous.ts" }],
            },
          ]
        : [turn],
      operations: [{ id: "X", action: "revert", state: "applied", time: 49 }],
      checkpoints: [{ id: "b", kind: "before", label: "Start", time: 43 }],
      warnings: [],
    };
  if (q.op === "state" && q.path === "docs/guide.md") {
    return {
      hasIndex: true,
      files: [
        {
          path: q.path,
          text: q.layer === "staged" ? "Indexed doc" : q.checkpoint === "doc-after" ? "New doc" : "Old doc",
          mode: "100644",
          size: 7,
        },
      ],
      warnings: [],
    };
  }
  if (q.op === "state")
    return {
      hasIndex: true,
      files: [{ path: "x.ts", text: q.layer === "staged" ? "index" : file.before, size: 11, mode: "100644" }],
      warnings: [],
    };
  if (q.op === "diff") {
    if (q.target.stepId === "step-doc") {
      const doc = { ...file, path: "docs/guide.md" };
      return { ...diff, files: q.path ? [doc] : [file, doc] };
    }
    const staged = { ...file, layer: "staged", after: "index" };
    return indexed
      ? { ...diff, files: q.layer === "staged" ? [staged] : q.path ? [file] : [file, staged] }
      : diff;
  }
  if (q.op === "preview")
    return {
      ...diff,
      conflicts: q.skip?.length || q.action === "restoreFile" ? [] : conflicts,
      untrackedDeletes: untracked ? ["x.ts"] : [],
      indexWrites: indexed ? ["x.ts"] : [],
      token: "tok" + ++previewId,
      ...(q.action === "restoreFile"
        ? {
            versionPath: q.side === "before" ? "previous.ts" : "x.ts",
            resolvedPath: "current.ts",
            indexWrites: q.layer === "staged" ? ["current.ts"] : [],
          }
        : {}),
    };
  if (q.op === "apply") return { count: 1, operation: "X" };
  throw new Error(q.op);
}
const modules = {
  "@getpaseo/plugin/client/ui": {
    Markdown: "Markdown",
    copyText: async () => {},
    Icon: "Icon",
    SidebarRow: "SidebarRow",
    ProviderIcon: "ProviderIcon",
    SettingsAction: "SettingsAction",
    SettingsSwitch: "SettingsSwitch",
    SettingsSection: "SettingsSection",
    SettingsCard: "SettingsCard",
    SettingsInput: "SettingsInput",
  },
  "react-native": {
    Switch: "Switch",
    Platform: { OS: "web" },
    Text: "Text",
    TextInput: "TextInput",
    Pressable: "Pressable",
    View: "View",
    ScrollView: "ScrollView",
  },
  "@getpaseo/plugin/client": {
    defineTranslations: pluginRequire("@getpaseo/plugin/client").defineTranslations,
    useTranslation: () => ({ locale: hostLocale }),
    useRpc: (contract) =>
      contract.name === "overview"
        ? async () => overviewRows
        : contract.name === "capture.mode"
          ? recording
          : call,
    useWorkspace: (id, selector) => selector({ name: id, project: null }),
    useWorkspaceLayout: () => ({ open: (args) => opens.push(args) }),
  },
};
function load(p) {
  if (modules[p]) return modules[p];
  if (!p.startsWith(".") && !p.startsWith("/")) return pluginRequire(p);
  if (!p.endsWith(".tsx") && !p.endsWith(".ts")) p += fs.existsSync(p + ".tsx") ? ".tsx" : ".ts";
  if (modules[p]) return modules[p];
  const code = ts.transpileModule(fs.readFileSync(p, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const e = {};
  modules[p] = e;
  new Function("exports", "require", code)(e, (f) =>
    load(f.startsWith(".") ? path.resolve(path.dirname(p), f) : f),
  );
  return e;
}
const tick = () => new Promise((res) => setImmediate(res));
pluginRequire("@tanstack/react-query").notifyManager.setScheduler(queueMicrotask);
test("Paseo: English and Chinese catalogs share semantic keys, placeholders and native labels", () => {
  const shared = path.join(__dirname, "../plugins/paseo/shared/locales");
  const { en } = load(path.join(shared, "en.ts"));
  const { zh } = load(path.join(shared, "zh.ts"));
  function signature(resource) {
    return Object.fromEntries(
      Object.entries(resource).map(([key, value]) => [
        key,
        typeof value === "string"
          ? [...value.matchAll(/{{(\w+)}}/g)].map((m) => m[1]).sort()
          : signature(value),
      ]),
    );
  }
  assert.deepEqual(signature(zh), signature(en));
  const { copy } = load(path.join(shared, "translate.ts"));
  const manifest = pluginRequire("./paseo-plugin.json");
  assert.equal(copy.en("app.title"), manifest.name);
  assert.equal(copy.zh("app.title"), manifest.translations["zh-CN"].name);
  assert.equal(copy.en("stats.files", { count: 1 }), "1 file");
  assert.equal(copy.en("stats.files", { count: 2 }), "2 files");
  assert.equal(copy.zh("stats.files", { count: 1 }), "1 个文件");
  assert.equal(copy.zh("preview.deleteWarning", { paths: "{{count}}" }), "将删除未跟踪文件：{{count}}");
});
test("timeline, native review, safe undo, conflict handling, and history navigation", async (t) => {
  const screen = {};
  const remove = load(path.join(__dirname, "../plugins/paseo/index.client.tsx")).default(
    new Proxy(
      {},
      {
        get: (t, k) => (v) => {
          screen[k] = v;
          return () => {};
        },
      },
    ),
  );
  let ui;
  const qc = new QueryClient();
  t.after(() => {
    qc.clear();
    remove();
  });
  const props = {
    workspaceId: "w",
    theme: { colors: new Proxy({}, { get: () => "#aaabbb" }) },
    layout: { platform: "ios", compact: true },
    host: { id: "x", label: "Local" },
    params: {},
    revision: 1,
  };
  async function render(component, props) {
    const el = React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(component, props),
    );
    await act(async () => {
      ui = R.create(el);
    });
    await act(tick);
  }
  function txt(node) {
    if (typeof node === "string") return node;
    if (node.props?.style?.display === "none") return "";
    return node.children.map(txt).join("");
  }
  function buttons() {
    return ui.root
      .findAllByType("Pressable")
      .filter((node) => {
        for (let n = node.parent; n; n = n.parent) if (n.props?.style?.display === "none") return false;
        return true;
      })
      .map((n) => ({ text: txt(n), n }));
  }
  async function click(str) {
    const hit = buttons().find((b) => b.text === str);
    assert.ok(
      hit,
      "Missing: " +
        str +
        " (" +
        buttons()
          .map((b) => b.text)
          .join(", ") +
        ")",
    );
    assert.ok(!hit.n.props.disabled, "Disabled: " + str);
    await act(async () => {
      hit.n.props.onPress();
    });
    await act(tick);
  }
  assert.equal(screen.addTimelineRenderer.kind, "diffreplay");
  const manifest = pluginRequire("./paseo-plugin.json");
  assert.equal(manifest.id, "diffreplay");
  assert.equal(manifest.name, "Diff Replay");
  assert.equal(manifest.translations["zh-CN"].name, "Diff Replay");
  const locations = [];
  await render(screen.addSidebarHeaderItem.Component, {
    ...props, currentScreen: null, openScreen: (input) => locations.push(input),
  });
  const sidebar = ui.root.findByType("SidebarRow");
  assert.equal(sidebar.props.active, false);
  sidebar.props.onPress();
  assert.equal(locations[0].screenId, "projects");
  await act(async () => ui.unmount());
  hostLocale = "en-US";
  await render(screen.addTimelineRenderer.Component, {
    ...props,
    agentId: "a",
    item: { data: { ...turn, turnId: "t", workspaceId: "w" } },
  });
  assert.match(txt(ui.root), /Turn changesCompleted1 file/);
  assert.ok(buttons().some((b) => b.text === "Review diff"));
  await act(async () => ui.unmount());
  hostLocale = "zh-CN";
  await render(screen.addTimelineRenderer.Component, {
    ...props,
    agentId: "a",
    item: { data: { ...turn, turnId: "t", workspaceId: "w" } },
  });
  await click("审查差异");
  assert.deepEqual(opens[0], { panelId: "review", params: { turnId: "t", agentId: "a" } });
  await click("查看步骤");
  assert.deepEqual(opens.at(-1).params, { turnId: "t", agentId: "a", mode: "step" });
  await act(async () => ui.unmount());
  await render(screen.addWorkspacePanel.Component, { ...props, params: opens[0].params });
  const modeSwitch = () => ui.root.findByType("Switch").props;
  assert.equal(modeSwitch().value, false);
  assert.equal(modeSwitch().accessibilityLabel, "仅记录 Turn，关闭 Step 采集");
  await act(async () => modeSwitch().onValueChange(true));
  await act(tick);
  assert.equal(modeSwitch().value, true);
  assert.equal(calls[0].target.turnId, "t");
  assert.equal(calls[0].lang, "zh");
  await click("并排");
  const beforeStep = calls.length;
  await click("Step · 步骤");
  assert.match(txt(ui.root), /仍可查看历史步骤/);
  assert.deepEqual(modeWrites, [true]);
  assert.match(txt(ui.root), /执行步骤/);
  assert.match(txt(ui.root), /时间轴/);
  assert.match(txt(ui.root), /1.25 秒/);
  assert.match(txt(ui.root), /退出码 0/);
  assert.equal(calls.find((q) => q.op === "steps").turnId, "t");
  await click("English");
  assert.equal(modeSwitch().accessibilityLabel, "Record turns only");
  await act(async () => modeSwitch().onValueChange(false));
  await act(tick);
  assert.deepEqual(modeWrites, [true, false]);
  assert.match(txt(ui.root), /Execution steps/);
  await click("Raw");
  assert.match(txt(ui.root), /"output":"hello"/);
  await click("Rendered");
  await click("Failures");
  assert.match(txt(ui.root), /Exit code 1/);
  assert.match(txt(ui.root), /No paired snapshots/);
  assert.ok(!buttons().some((b) => b.text === "Preview step undo"));
  await click("Clear filters");
  await click("User");
  assert.match(txt(ui.root), /\*\*Build\*\*/);
  await click("Clear filters");
  await click("Step diff");
  assert.equal(calls.at(-1).target.stepId, "step-write");
  assert.ok(calls.slice(beforeStep).every((q) => ["steps", "step", "diff"].includes(q.op)));
  await click("Execution steps");
  async function selectStep(summary) {
    const row = buttons().find((b) => b.n.props.accessibilityLabel?.includes(summary));
    assert.ok(row, summary);
    await act(async () => row.n.props.onPress());
    await act(tick);
  }
  await selectStep("docs/guide.md");
  assert.match(txt(ui.root), /New doc/);
  await click("Step diff");
  assert.equal(calls.at(-1).target.stepId, "step-doc");
  assert.equal(calls.at(-1).path, "docs/guide.md");
  await click("Execution steps");
  await click("Before");
  assert.match(txt(ui.root), /Old doc/);
  await click("Staged");
  assert.match(txt(ui.root), /Indexed doc/);
  await click("File diff");
  assert.equal(calls.at(-1).target.stepId, "step-doc");
  assert.equal(calls.at(-1).path, "docs/guide.md");
  await click("Execution steps");
  await selectStep("printf hello");
  assert.doesNotMatch(txt(ui.root), /Indexed doc/);
  await click("View content");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).checkpoint, "c");
  await click("File diff");
  assert.equal(calls.at(-1).target.stepId, "step-write");
  assert.equal(calls.at(-1).path, "x.ts");
  await click("Turn");
  assert.equal(calls.at(-1).lang, "en");
  assert.ok(buttons().find((b) => b.text === "Split").n.props.accessibilityState.selected);
  assert.match(txt(ui.root), /Modified/);
  assert.doesNotMatch(txt(ui.root).replace("中文", ""), /\p{Script=Han}/u);
  await click("中文");
  await click("完整原文");
  assert.ok(txt(ui.root).includes("const a=43;"));
  await click("统一");
  await click("展开上下文");
  assert.ok(!buttons().some((b) => b.text === "预览撤销此块"));
  await click("折叠上下文");
  await click("预览撤销此块");
  assert.equal(calls.at(-1).hunk, 0);
  assert.equal(calls.at(-1).target.layer, "worktree");
  await click("确认应用预览");
  assert.ok(!calls.some((q) => q.op === "apply"));
  const pending = calls.length;
  await click("Step · 步骤");
  assert.doesNotMatch(txt(ui.root), /删除未跟踪文件/);
  await click("Turn · 轮次");
  await click("English");
  assert.ok(buttons().some((b) => b.text === "Confirm deletion of untracked files and apply"));
  await click("中文");
  assert.ok(
    calls.slice(pending).every((q) => !["preview", "apply"].includes(q.op)),
    "a preview is preserved without issuing another preview or write",
  );
  await click("再次确认删除未跟踪文件并应用");
  assert.equal(calls.find((q) => q.op === "apply").token, "tok1");
  assert.equal(calls.find((q) => q.op === "apply")?.confirmUntracked, true);
  untracked = false;
  conflicts = [{ path: "conflict", reason: "Concurrent" }];
  await click("预览反向操作 / 重做");
  assert.ok(!buttons().some((b) => b.text === "确认应用预览"));
  await click("跳过冲突并预览");
  assert.deepEqual(calls.at(-1).skip, ["conflict"]);
  await click("取消");
  await click("历史");
  assert.ok(txt(ui.root).includes("agy-local"));
  assert.ok(!txt(ui.root).includes("plugin:{"));
  await click("详情");
  assert.ok(txt(ui.root).includes(turn.session));
  await click("整体恢复到轮次前");
  assert.equal(calls.at(-1).action, "restore");
  assert.equal(calls.at(-1).checkpoint, "b");
  assert.equal(calls.at(-1).path, undefined);
  assert.match(txt(ui.root), /整体恢复可能覆盖/);
  await click("取消");
  await click("详情");
  await click("设为 A");
  await click("检查点");
  await click("设为 B");
  await click("比较 A → B");
  assert.deepEqual(calls.at(-1).target, { from: "c", to: "b" });
  await click("此文件的历史");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).followRenames, true);
  assert.match(txt(ui.root), /previous.ts → x.ts/);
  await click("恢复到轮次前");
  const restore = calls.at(-1);
  assert.deepEqual(restore, {
    op: "preview",
    action: "restoreFile",
    turnId: "t",
    path: "x.ts",
    side: "before",
    layer: "worktree",
    lang: "zh",
  });
  assert.match(txt(ui.root), /previous.ts → current.ts/);
  await click("确认应用预览");
  const writes = calls.filter((q) => q.op === "apply").length;
  await click("继续回溯：预览 prior · 轮前");
  assert.equal(calls.at(-1).turnId, "older");
  assert.equal(calls.at(-1).side, "before");
  assert.equal(calls.filter((q) => q.op === "apply").length, writes);
  await click("取消");
  await click("暂存区");
  await click("恢复到轮次后");
  assert.equal(calls.at(-1).action, "restoreFile");
  assert.equal(calls.at(-1).layer, "staged");
  assert.equal(calls.at(-1).side, "after");
  assert.ok(buttons().some((b) => b.text === "确认写入暂存区并应用"));
  await click("取消");
  indexed = true;
  await click("会话累计");
  assert.equal(calls.at(-1).target.session, turn.session);
  await act(async () =>
    ui.root
      .findAllByType("Pressable")
      .find((x) => x.props.accessibilityLabel === "x.ts" && !x.props.accessibilityState.selected)
      .props.onPress(),
  );
  await act(tick);
  assert.equal(calls.at(-1).layer, "staged");
  await click("预览撤销此块");
  assert.equal(calls.at(-1).target.layer, "staged");
  assert.ok(txt(ui.root).includes("将写入 Git 暂存区"));
  await click("English");
  assert.match(txt(ui.root), /update the Git index/);
  assert.ok(!buttons().some((b) => b.text === "Apply and update the Git index"));
  conflicts = [];
  await click("Refresh preview");
  assert.equal(calls.at(-1).lang, "en");
  await click("Apply and update the Git index");
  assert.equal(calls.filter((q) => q.op === "apply").at(-1).confirmIndex, true);
  assert.equal(calls.filter((q) => q.op === "apply").at(-1).lang, "en");
  await click("中文");
  await click("工作区");
  assert.equal(calls.at(-1).target.workspace, true);
  await click("撤销暂存");
  assert.deepEqual(calls.at(-1).target, { workspace: true, layer: "staged" });
  await click("取消");
  await click("Git 变更 ↗");
  assert.equal(opens.at(-1).panelId, "paseo/diff");
  await act(async () => ui.unmount());
  hostLocale = "en-US";
  await render(screen.addAgentPanel.Component, {
    ...props,
    params: { agentId: "a" },
    layout: { compact: false, platform: "web" },
  });
  assert.equal(calls.at(-1).agent, "a");
  assert.equal(calls.at(-1).lang, "en");
  assert.match(txt(ui.root), /Change history/);
  assert.ok(buttons().some((b) => b.text === "View turn"));
  await click("中文");
  hostLocale = "zh-CN";
  await click("详情");
  await click("轮前状态");
  await click("暂存区");
  await click("x.ts");
  assert.equal(calls.at(-1).checkpoint, "b");
  assert.equal(calls.at(-1).layer, "staged");
  await click("预览恢复文件");
  assert.equal(calls.at(-1).layer, "staged");
  await act(async () => ui.unmount());
  await render(screen.addWorkspacePanel.Component, {
    ...props,
    params: opens[1].params,
    layout: { compact: false, platform: "web" },
  });
  await click("步骤前");
  assert.equal(calls.at(-1).checkpoint, "b");
  await click("执行步骤");
  await click("步骤变更");
  await act(async () =>
    buttons()
      .find(({ n }) => n.props.accessibilityLabel === "x.ts" && !n.props.accessibilityState.selected)
      .n.props.onPress(),
  );
  await act(tick);
  await click("预览撤销此块");
  assert.deepEqual(calls.at(-1).target, { stepId: "step-write", layer: "staged" });
  assert.equal(calls.at(-1).hunk, 0);
  await click("确认写入暂存区并应用");
  assert.ok(buttons().some((b) => b.text === "预览反向操作 / 重做"));
  assert.ok(!buttons().some(b => b.text.includes("总览")));
  await act(async () => ui.unmount());
  await render(screen.addAgentPanel.Component, {...props, params: {agentId:"a"}});
  assert.ok(!buttons().some(b => b.text.includes("总览")));
  await act(async () => ui.unmount());
  await render(screen.addScreen.Component, {host:props.host,theme:props.theme,layout:props.layout,params:locations[0].params});
  assert.match(txt(ui.root), /2 个项目3 个工作树3 轮/);
  assert.match(txt(ui.root), /工作树不可用/);
  await click("工作区差异");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-0");
  assert.equal(workspaceReads.at(-1).q.target.workspace, true);
  await click("预览撤销文件");
  assert.equal(workspaceReads.at(-1).q.op, "preview");
  await click("返回总览");
  await act(async () => ui.root.findByType("TextInput").props.onChangeText("mobile"));
  assert.match(txt(ui.root), /1 个项目1 个工作树2 轮/);
  await click("最近一轮");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-1");
  assert.equal(workspaceReads.at(-1).q.target.turnId, "last-1");
  assert.doesNotMatch(txt(ui.root), /确认写入暂存区并应用/);
  assert.ok(!workspaceReads.some(({ q }) => q.op === "apply"));
  await click("返回总览");
  await click("历史");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-1");
  assert.equal(workspaceReads.at(-1).q.op, "history");
  assert.equal(workspaceReads.at(-1).q.agent, undefined);
  await act(async () => ui.unmount());
  await render(screen.addScreen.Component, {
    host: props.host,
    theme: props.theme,
    layout: props.layout,
    params: {},
  });
  assert.match(txt(ui.root), /项目总览/);
  await click("English");
  assert.match(txt(ui.root), /2 projects3 worktrees3 turns/);
  await click("Workspace diff");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-0");
  await click("Back to overview");
  assert.match(txt(ui.root), /Project overview/);
  await act(async () => ui.unmount());
});

test("Paseo settings: auto Antigravity, CLI setup and explicit trust before Codex delegation", async (t) => {
  const screens = {};
  const off = load(path.join(__dirname, "../plugins/paseo/index.client.tsx")).default(
    new Proxy(
      {},
      {
        get: (_, name) => (v) => {
          screens[name] = v;
          return () => {};
        },
      },
    ),
  );
  const context = modules["@getpaseo/plugin/client"];
  const previous = { ...context };
  const qc = new QueryClient();
  const active = new Set();
  const keys = [];
  let saved = { backend: "", backends: "", antigravity: true };
  context.useSettings = () => ({
    status: "ready",
    revision: String(keys.length),
    values: saved,
    saving: false,
    async save(next) {
      saved = next;
      keys.push(next.backends);
      return true;
    },
  });
  context.useRpc =
    (contract) =>
    async ({ backend, action, lang, turnOnly }) => {
      if (contract.name === "capture.mode") return recording({ turnOnly });
      assert.equal(contract.name, "capture.setup");
      assert.equal(lang, hostLocale.slice(0, 2));
      if (action === "enable" && backend === "gemini") throw Error("设置未生效");
      if (action === "enable") active.add(backend);
      if (action === "disable") active.delete(backend);
      return { active: active.has(backend), managed: active.has(backend) || backend === "gemini", message: "fixture" };
    };
  t.after(() => {
    qc.clear();
    off();
    Object.assign(context, previous);
    delete context.useSettings;
  });
  const el = () =>
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(screens.addSettingsScreen.Component, { host: { id: "local" } }),
    );
  let ui;
  await act(async () => {
    ui = R.create(el());
  });
  await act(tick);
  const press = async (label) => {
    const action = ui.root.findAllByType("SettingsAction").find((x) => x.props.label === label);
    assert.ok(action && !action.props.disabled, label);
    await act(async () => {
      action.props.onPress();
    });
    await act(tick);
    await act(async () => ui.update(el()));
    await act(tick);
  };
  const switches = () => ui.root.findAllByType("SettingsSwitch").map((sw) => sw.props);
  assert.equal(switches().find((sw) => sw.label === "发送前保存基线").value, true);
  const record = switches().find((sw) => sw.label === "仅记录 Turn，关闭 Step 采集");
  assert.equal(record.value, false);
  await act(async () => record.onValueChange(true));
  await act(tick);
  assert.equal(turnOnly, true);
  await act(async () => record.onValueChange(false));
  await act(tick);
  assert.equal(turnOnly, false);
  assert.equal(active.size, 0);
  await press("Claude Code");
  assert.equal(saved.backends, "claude");
  await press("Codex");
  assert.deepEqual([...active], ["claude", "codex"]);
  assert.equal(saved.backends, "claude");
  const gemini = () => ui.root.findAllByType("SettingsAction").find((x) => x.props.label === "Gemini CLI");
  assert.equal(gemini().props.actionLabel, "为 Paseo 启用");
  await press("Gemini CLI");
  assert.equal(gemini().props.error, "设置未生效");
  hostLocale = "en-US";
  await act(async () => ui.update(el()));
  await act(tick);
  assert.equal(gemini().props.error, undefined);
  assert.ok(switches().find((sw) => sw.label === "Save a baseline before sending"));
  assert.ok(switches().find((sw) => sw.label === "Record turns only"));
  await press("Confirm trust in Codex /hooks before enabling");
  assert.equal(saved.backends, "claude,codex");
  await press("Claude Code");
  assert.equal(saved.backends, "codex");
  await act(async () => ui.unmount());
});
