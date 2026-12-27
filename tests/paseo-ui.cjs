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
  legacyPreview = false,
  untracked = true,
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
              fileVersions: [{ beforePath: "previous.ts", afterPath: "x.ts" }],
            },
            {
              ...turn,
              id: "older",
              turn: "prior",
              fileVersions: [{ beforePath: "previous.ts", afterPath: "previous.ts" }],
            },
          ]
        : [turn],
      operations: [
        { id: "X", action: "revert", state: "applied", time: 49, paths: ["x.ts"], singleFile: true },
        { id: "Y", action: "restore", state: "recovered", time: 45, paths: ["a.ts", "b.ts"], singleFile: false },
        { id: "Z", action: "restore", state: "pending", time: 46, paths: ["one.ts"], singleFile: true },
      ],
      checkpoints: [{ id: "b", kind: "before", label: "Start", time: 43 }],
      warnings: [],
    };
  if (q.op === "state" && q.path === "docs/guide.md") {
    return {
      files: [
        {
          path: q.path,
          text: q.checkpoint === "doc-after" ? "New doc" : "Old doc",
          mode: "100644",
          size: 7,
        },
      ],
      warnings: [],
    };
  }
  if (q.op === "state")
    return {
      files: (q.path ? [q.path] : ["x.ts", "second.ts", "other.ts"]).map((path) => ({
        path,
        text: !q.path || path === "other.ts" ? undefined : q.checkpoint === "c" ? file.after : file.before,
        available: path !== "other.ts",
        size: 11,
      })),
      warnings: [],
    };
  if (q.op === "diff") {
    if (q.target.stepId === "step-doc") {
      const doc = { ...file, path: "docs/guide.md" };
      const files = [
        file, doc, { ...file, path: "keep.ts", source: "conflict" },
        ...Array.from({ length: 5 }, (_, i) => ({ ...file, path: "src/extra-" + i + ".ts" })),
      ];
      const visible = q.path ? files.filter((f) => f.path === q.path) : files;
      return { ...diff, count: visible.length, files: visible };
    }
    return diff;
  }
  if (q.op === "preview") {
    assert.ok(q.path || q.paths?.length || (q.action === "redo" && ["X", "Z"].includes(q.operation)));
    const paths = legacyPreview
      ? ["x.ts", "third.ts"]
      : q.paths || (q.operation === "Z" ? ["one.ts"] : [q.action === "restoreFile" ? "current.ts" : q.path || "x.ts"]);
    return {
      ...diff,
      count: paths.length,
      selectedPaths: legacyPreview ? undefined : q.paths,
      files: paths.map((path) => ({ ...file, path })),
      conflicts,
      untrackedDeletes: untracked ? ["x.ts"] : [],
      token: "tok" + ++previewId,
      ...(q.action === "restoreFile"
        ? {
            versionPath: q.side === "before" ? "previous.ts" : "x.ts",
            resolvedPath: "current.ts",
          }
        : {}),
    };
  }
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
  assert.equal(copy.zh("preview.deleteWarning", { paths: "{{count}}" }), "将删除文件：{{count}}");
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
  async function toggleFile(label) {
    const box = buttons().find(({ n }) =>
      n.props.accessibilityRole === "checkbox" && n.props.accessibilityLabel === label);
    assert.ok(box && !box.n.props.disabled, label);
    await act(async () => box.n.props.onPress());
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
  for (const [status, expected] of [
    ["interrupted", "Changes before interruption"],
    ["canceled", "Changes before stopping"],
  ]) {
    await render(screen.addTimelineRenderer.Component, {
      ...props, agentId: "a", item: { data: { ...turn, status, turnId: "t", workspaceId: "w" } },
    });
    assert.ok(txt(ui.root).includes(expected));
    assert.doesNotMatch(txt(ui.root), /Turn changes|Canceled/);
    await act(async () => ui.unmount());
  }
  await render(screen.addTimelineRenderer.Component, {
    ...props, agentId: "a", item: { data: { ...turn, count: 0, turnId: "empty", workspaceId: "w" } },
  });
  assert.equal(ui.toJSON(), null);
  await act(async () => ui.unmount());
  hostLocale = "zh-CN";
  await render(screen.addTimelineRenderer.Component, {
    ...props,
    agentId: "a",
    item: { data: { ...turn, status: "interrupted", turnId: "t", workspaceId: "w" } },
  });
  assert.match(txt(ui.root), /中断前的变更/);
  assert.doesNotMatch(txt(ui.root), /本轮变更|已取消/);
  await click("审查差异");
  assert.deepEqual(opens[0], { panelId: "review", params: { turnId: "t", agentId: "a" } });
  await click("查看步骤");
  assert.deepEqual(opens.at(-1).params, { turnId: "t", agentId: "a", mode: "step" });
  await act(async () => ui.unmount());
  await render(screen.addWorkspacePanel.Component, { ...props, params: opens[0].params });
  assert.equal(ui.root.findAllByType("Switch").length, 0);
  assert.doesNotMatch(txt(ui.root), /Git 变更|暂存区|预览撤销本轮|工作区|仅记录 Turn/);
  assert.equal(calls[0].target.turnId, "t");
  assert.equal(calls[0].lang, "zh");
  await click("并排");
  const beforeStep = calls.length;
  await click("Step · 步骤");
  assert.equal(ui.root.findAllByType("Switch").length, 0);
  assert.doesNotMatch(txt(ui.root), /预览撤销步骤|仅记录 Turn/);
  assert.match(txt(ui.root), /执行步骤/);
  assert.match(txt(ui.root), /时间轴/);
  assert.match(txt(ui.root), /1.25 秒/);
  assert.match(txt(ui.root), /退出码 0/);
  assert.equal(calls.find((q) => q.op === "steps").turnId, "t");
  await click("English");
  assert.doesNotMatch(txt(ui.root), /Record turns only|Preview step undo/);
  assert.deepEqual(modeWrites, []);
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
  assert.doesNotMatch(txt(ui.root), /Preview undo|Preview changes|Select all/);
  assert.match(txt(ui.root), /Preview file undo/);
  const readStart = calls.length;
  await toggleFile("Select x.ts");
  await toggleFile("Select keep.ts");
  const findFile = () => ui.root.findAllByType("TextInput").find((n) => n.props.placeholder === "Find a file");
  await act(async () => findFile().props.onChangeText("x.ts"));
  assert.ok(!buttons().some((b) => b.n.props.accessibilityLabel === "Select keep.ts"));
  assert.match(txt(ui.root), /keep.ts is read-only/);
  assert.doesNotMatch(txt(ui.root), /Preview changes|Preview file undo|Preview hunk undo|Confirm undo/);
  assert.ok(buttons().find((b) => b.text === "Preview undo").n.props.disabled);
  assert.equal(findFile().props.value, "x.ts");
  await act(async () => findFile().props.onChangeText(""));
  await toggleFile("Select keep.ts");
  await toggleFile("Select docs/guide.md");
  assert.match(txt(ui.root), /2 files selected/);
  assert.doesNotMatch(txt(ui.root), /Preview changes|Preview file undo|Preview hunk undo/);
  await act(async () => findFile().props.onChangeText("guide.md"));
  assert.match(txt(ui.root), /guide.md/);
  assert.doesNotMatch(txt(ui.root), /keep.ts|Confirm undo/);
  assert.ok(calls.slice(readStart).every((q) => q.op === "diff"));
  conflicts = [{ path: "x.ts", reason: "Concurrent" }];
  await click("Preview undo");
  assert.deepEqual(calls.at(-1).paths, ["x.ts", "docs/guide.md"]);
  assert.deepEqual(calls.at(-1).target, { stepId: "step-doc" });
  assert.doesNotMatch(txt(ui.root), /Confirm undo|keep.ts/);
  assert.match(txt(ui.root), /Current → Proposed/);
  assert.match(txt(ui.root), /guide.md/);
  await click("Cancel");
  assert.doesNotMatch(txt(ui.root), /Current → Proposed|keep.ts|Back to selection/);
  assert.equal(findFile().props.value, "guide.md");
  assert.match(txt(ui.root), /2 files selected/);
  assert.ok(!buttons().find((b) => b.text === "Preview undo").n.props.disabled);
  conflicts = [];
  await click("Execution steps");
  await click("Before");
  assert.match(txt(ui.root), /Old doc/);
  assert.doesNotMatch(txt(ui.root), /Staged|Worktree/);
  await click("File diff");
  assert.equal(calls.at(-1).target.stepId, "step-doc");
  assert.equal(calls.at(-1).path, "docs/guide.md");
  await click("Execution steps");
  await selectStep("printf hello");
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
  const priorPreview = previewId;
  await click("预览撤销此块");
  assert.equal(calls.at(-1).hunk, 0);
  assert.equal(calls.at(-1).path, "x.ts");
  await click("确认撤销");
  assert.ok(!calls.some((q) => q.op === "apply"));
  const pending = calls.length;
  await click("Step · 步骤");
  assert.doesNotMatch(txt(ui.root), /删除文件/);
  await click("Turn · 轮次");
  await click("English");
  assert.ok(buttons().some((b) => b.text === "Confirm file deletion"));
  await click("中文");
  assert.ok(
    calls.slice(pending).every((q) => !["preview", "apply"].includes(q.op)),
    "a preview is preserved without issuing another preview or write",
  );
  await click("确认删除文件");
  assert.equal(calls.find((q) => q.op === "apply").token, "tok" + (priorPreview + 1));
  assert.equal(calls.find((q) => q.op === "apply")?.confirmUntracked, true);
  untracked = false;
  conflicts = [{ path: "conflict", reason: "Concurrent" }];
  await click("预览重做");
  assert.ok(!buttons().some((b) => b.text === "确认重做"));
  assert.doesNotMatch(txt(ui.root), /跳过冲突/);
  conflicts = [];
  await click("重新预览");
  assert.ok(buttons().some((b) => b.text === "确认重做"));
  await click("取消");
  const recover = buttons().filter((b) => b.text === "预览恢复文件");
  assert.equal(recover.length, 1);
  await act(async () => recover[0].n.props.onPress());
  await act(tick);
  assert.equal(calls.at(-1).operation, "Z");
  await click("取消");
  await click("历史");
  assert.ok(txt(ui.root).includes("agy-local"));
  assert.ok(!txt(ui.root).includes("plugin:{"));
  await click("详情");
  assert.doesNotMatch(txt(ui.root), /plugin:\{/);
  assert.match(txt(ui.root), /agy-local/);
  assert.doesNotMatch(txt(ui.root), /整体恢复|恢复整个检查点/);
  assert.match(txt(ui.root), /轮前状态.*轮后状态/);
  await click("设为 A");
  await click("检查点");
  await click("设为 B");
  await click("比较 A → B");
  assert.deepEqual(calls.at(-1).target, { from: "c", to: "b" });
  await click("此文件的历史");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).followRenames, true);
  assert.match(txt(ui.root), /previous.ts → x.ts/);
  const beforeVersion = calls.length;
  await click("本轮开始前");
  assert.equal(calls.at(-1).path, "previous.ts");
  assert.equal(calls.at(-1).checkpoint, "b");
  assert.match(txt(ui.root), /const a=43;/);
  await click("本轮结束后");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).checkpoint, "c");
  assert.match(txt(ui.root), /const a=99;/);
  await click("本轮开始前");
  assert.ok(calls.slice(beforeVersion).every((q) => q.op === "state"));
  await click("预览恢复此文件");
  const restore = calls.at(-1);
  assert.deepEqual(restore, {
    op: "preview",
    action: "restoreFile",
    turnId: "t",
    path: "x.ts",
    side: "before",
    lang: "zh",
  });
  assert.match(txt(ui.root), /previous.ts → current.ts/);
  await click("确认恢复");
  const writes = calls.filter((q) => q.op === "apply").length;
  await click("预览恢复到 prior · 轮前");
  assert.equal(calls.at(-1).turnId, "older");
  assert.equal(calls.at(-1).side, "before");
  assert.equal(calls.filter((q) => q.op === "apply").length, writes);
  await click("取消");
  await click("本轮结束后");
  await click("预览恢复此文件");
  assert.equal(calls.at(-1).action, "restoreFile");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).side, "after");
  await click("取消");
  await click("会话累计");
  assert.equal(calls.at(-1).target.session, turn.session);
  assert.doesNotMatch(txt(ui.root), /撤销所选范围|暂存区|工作区|Git 变更/);
  await click("预览撤销文件");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).target.session, turn.session);
  await click("English");
  await click("Refresh preview");
  assert.equal(calls.at(-1).lang, "en");
  await click("Confirm undo");
  assert.equal(calls.filter((q) => q.op === "apply").at(-1).lang, "en");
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
  assert.doesNotMatch(txt(ui.root), /预览恢复|确认恢复|暂存区/);
  await click("x.ts");
  assert.equal(calls.at(-1).checkpoint, "b");
  await click("预览恢复此文件");
  assert.equal(calls.at(-1).path, "x.ts");
  assert.equal(calls.at(-1).action, "restore");
  await click("取消");
  const checkpointReadStart = calls.length;
  await toggleFile("选择 other.ts");
  assert.doesNotMatch(txt(ui.root), /预览文件|确认恢复/);
  assert.ok(buttons().find((b) => b.text === "预览恢复").n.props.disabled);
  await click("other.ts");
  assert.match(txt(ui.root), /仅保留元数据/);
  await toggleFile("选择 other.ts");
  await toggleFile("选择 x.ts");
  await toggleFile("选择 second.ts");
  assert.doesNotMatch(txt(ui.root), /预览文件|全选|恢复整个检查点|确认恢复/);
  assert.ok(!buttons().find((b) => b.text === "预览恢复").n.props.disabled);
  await click("second.ts");
  assert.equal(calls.at(-1).path, "second.ts");
  assert.ok(calls.slice(checkpointReadStart).every((q) => q.op === "state"));
  assert.match(txt(ui.root), /已选 2 个文件/);
  legacyPreview = true;
  await click("预览恢复");
  assert.equal(calls.at(-1).action, "restore");
  assert.deepEqual(calls.at(-1).paths, ["x.ts", "second.ts"]);
  assert.match(txt(ui.root), /预览与所选文件不符/);
  assert.ok(!buttons().some((b) => b.text === "确认恢复"));
  legacyPreview = false;
  await click("重新预览");
  assert.doesNotMatch(txt(ui.root), /other.ts/);
  assert.ok(buttons().some((b) => b.text === "确认恢复"));
  await click("取消");
  assert.doesNotMatch(txt(ui.root), /检查点文件预览|确认恢复|返回选择/);
  assert.match(txt(ui.root), /已选 2 个文件/);
  assert.ok(!buttons().find((b) => b.text === "预览恢复").n.props.disabled);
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
  assert.doesNotMatch(txt(ui.root), /预览撤销步骤|暂存区/);
  await click("预览撤销此块");
  assert.deepEqual(calls.at(-1).target, { stepId: "step-write" });
  assert.equal(calls.at(-1).hunk, 0);
  assert.equal(calls.at(-1).path, "x.ts");
  await click("确认撤销");
  assert.ok(buttons().some((b) => b.text === "预览重做"));
  assert.ok(!buttons().some(b => b.text.includes("总览")));
  await act(async () => ui.unmount());
  await render(screen.addAgentPanel.Component, {...props, params: {agentId:"a"}});
  assert.ok(!buttons().some(b => b.text.includes("总览")));
  await act(async () => ui.unmount());
  await render(screen.addScreen.Component, {host:props.host,theme:props.theme,layout:props.layout,params:locations[0].params});
  assert.match(txt(ui.root), /2 个项目3 个工作树3 轮/);
  assert.match(txt(ui.root), /工作树不可用/);
  assert.doesNotMatch(txt(ui.root), /工作区差异/);
  await click("最近一轮");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-0");
  assert.equal(workspaceReads.at(-1).q.target.turnId, "last-0");
  await click("预览撤销文件");
  assert.equal(workspaceReads.at(-1).q.op, "preview");
  await click("返回总览");
  await act(async () => ui.root.findByType("TextInput").props.onChangeText("mobile"));
  assert.match(txt(ui.root), /1 个项目1 个工作树2 轮/);
  await click("最近一轮");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-1");
  assert.equal(workspaceReads.at(-1).q.target.turnId, "last-1");
  assert.doesNotMatch(txt(ui.root), /确认撤销/);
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
  assert.doesNotMatch(txt(ui.root), /Workspace diff/);
  await click("History");
  assert.equal(workspaceReads.at(-1).workspaceId, "tree-0");
  await click("Back to overview");
  assert.match(txt(ui.root), /Project overview/);
  assert.ok(!calls.some((q) => q.target?.workspace || q.layer || q.target?.layer || q.confirmIndex));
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
  let nativeCodex = false, trusted = false;
  const keys = [];
  let saved = { backends: "", antigravity: true, mcp: true, mcpWrite: false };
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
      if (backend === "codex" && nativeCodex) return {
        native: true, nativeEnabled: true, canShare: true, trusted, blocked: true,
        active: active.has(backend), managed: active.has(backend), nativeShared: active.has(backend),
        message: "Codex",
      };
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
  const changeSwitch = async (label, value) => {
    const sw = switches().find((item) => item.label === label);
    assert.ok(sw && !sw.disabled, label);
    await act(async () => sw.onValueChange(value));
    await act(async () => ui.update(el()));
    await act(tick);
  };
  const historyLabel = "允许 Agent 查询项目历史";
  const writeLabel = "允许 Agent 撤销和恢复文件";
  assert.equal(switches().find((sw) => sw.label === writeLabel).value, false);
  await changeSwitch(writeLabel, true);
  assert.equal(saved.mcpWrite, true);
  await changeSwitch(historyLabel, false);
  assert.equal(saved.mcpWrite, false);
  assert.ok(!switches().some((sw) => sw.label === writeLabel));
  await changeSwitch(historyLabel, true);
  assert.equal(switches().find((sw) => sw.label === writeLabel).value, false);
  assert.equal(switches().find((sw) => sw.label === "发送前保存文件版本").value, true);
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
  assert.ok(switches().find((sw) => sw.label === "Save a snapshot before sending"));
  assert.ok(switches().find((sw) => sw.label === "Record turns only"));
  await press("Confirm trust in Codex /hooks before enabling");
  assert.equal(saved.backends, "claude,codex");
  await press("Claude Code");
  assert.equal(saved.backends, "codex");
  await press("Codex");
  assert.equal(saved.backends, "");
  nativeCodex = true;
  await act(async () => qc.invalidateQueries({ queryKey: ["diffreplay-setup"] }));
  await act(tick);
  const action = (label) => ui.root.findAllByType("SettingsAction")
    .find((x) => x.props.label === label)?.props.actionLabel;
  const trust = "Confirm trust in Codex /hooks before enabling";
  assert.equal(action("Codex"), "Use Codex plugin");
  await press("Codex");
  assert.equal(action("Codex"), "Use Paseo tracking");
  assert.equal(action(trust), "Refresh");
  await press(trust);
  assert.equal(saved.backends, "");
  trusted = true;
  await press(trust);
  assert.equal(action(trust), "Trusted, enable");
  await press(trust);
  assert.equal(saved.backends, "codex");
  await press("Codex");
  assert.equal(saved.backends, "");
  assert.equal(action("Codex"), "Use Codex plugin");
  await act(async () => ui.unmount());
});
