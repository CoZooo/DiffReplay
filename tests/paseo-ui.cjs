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
let calls = [],
  hostLocale = "zh-CN",
  opens = [],
  previewId = 0,
  untracked = true,
  indexed = false,
  conflicts = [];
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
async function call({ workspaceId, agentId, request: q }) {
  assert.equal(workspaceId, "w");
  assert.equal(agentId, "a");
  calls.push(q);
  if (q.op === "history")
    return {
      root: "/data",
      turns: [turn],
      operations: [{ id: "X", action: "revert", state: "applied", time: 49 }],
      checkpoints: [{ id: "b", kind: "before", label: "Start", time: 43 }],
      warnings: [],
    };
  if (q.op === "state")
    return {
      hasIndex: true,
      files: [{ path: "x.ts", text: q.layer === "staged" ? "index" : file.before, size: 11, mode: "100644" }],
      warnings: [],
    };
  if (q.op === "diff") {
    const staged = { ...file, layer: "staged", after: "index" };
    return indexed
      ? { ...diff, files: q.layer === "staged" ? [staged] : q.path ? [file] : [file, staged] }
      : diff;
  }
  if (q.op === "preview")
    return {
      ...diff,
      conflicts: q.skip?.length ? [] : conflicts,
      untrackedDeletes: untracked ? ["x.ts"] : [],
      indexWrites: indexed ? ["x.ts"] : [],
      token: "tok" + ++previewId,
    };
  if (q.op === "apply") return { count: 1, operation: "X" };
  throw new Error(q.op);
}
const modules = {
  "@getpaseo/plugin/client/ui": {
    Icon: "Icon",
    ProviderIcon: "ProviderIcon",
    SettingsAction: "SettingsAction",
    SettingsSwitch: "SettingsSwitch",
    SettingsSection: "SettingsSection",
    SettingsCard: "SettingsCard",
    SettingsInput: "SettingsInput",
  },
  "react-native": {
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
    useRpc: () => call,
    useWorkspace: () => "Project",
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
    return ui.root.findAllByType("Pressable").map((n) => ({ text: txt(n), n }));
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
  assert.equal(manifest.name, "DiffReplay");
  assert.equal(manifest.translations["zh-CN"].name, "DiffReplay");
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
  await act(async () => ui.unmount());
  await render(screen.addWorkspacePanel.Component, { ...props, params: opens[0].params });
  assert.equal(calls[0].target.turnId, "t");
  assert.equal(calls[0].lang, "zh");
  await click("并排");
  const beforeStep = calls.length;
  await click("Step · 步骤");
  assert.match(txt(ui.root), /步骤模式即将上线/);
  assert.doesNotMatch(txt(ui.root), /本轮变更/);
  await click("English");
  assert.match(txt(ui.root), /Step mode is coming soon/);
  assert.equal(
    calls.length,
    beforeStep,
    "switching mode or language in Step must not dispatch review actions",
  );
  await click("Back to Turn");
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
  await click("返回轮次模式");
  await click("English");
  assert.ok(buttons().some((b) => b.text === "Confirm deletion of untracked files and apply"));
  await click("中文");
  assert.equal(calls.length, pending, "a preview is preserved without issuing another preview or write");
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
  await click("设为 A");
  await click("检查点");
  await click("设为 B");
  await click("比较 A → B");
  assert.deepEqual(calls.at(-1).target, { from: "c", to: "b" });
  await click("此文件的历史");
  assert.equal(calls.at(-1).path, "x.ts");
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
    async ({ backend, action, lang }) => {
      assert.equal(contract.name, "capture.setup");
      assert.equal(lang, hostLocale.slice(0, 2));
      if (action === "enable") active.add(backend);
      if (action === "disable") active.delete(backend);
      return { active: active.has(backend), managed: active.has(backend), message: "fixture" };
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
  assert.equal(ui.root.findByType("SettingsSwitch").props.value, true);
  assert.equal(active.size, 0);
  await press("Claude Code");
  assert.equal(saved.backends, "claude");
  await press("Codex");
  assert.deepEqual([...active], ["claude", "codex"]);
  assert.equal(saved.backends, "claude");
  hostLocale = "en-US";
  await act(async () => ui.update(el()));
  await act(tick);
  assert.equal(ui.root.findByType("SettingsSwitch").props.label, "Save a baseline before sending");
  await press("Confirm trust in Codex /hooks before enabling");
  assert.equal(saved.backends, "claude,codex");
  await press("Claude Code");
  assert.equal(saved.backends, "codex");
  await act(async () => ui.unmount());
});
