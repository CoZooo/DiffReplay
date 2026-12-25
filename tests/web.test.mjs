import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JSDOM } from "jsdom";
import { run } from "../plugins/orca/bridge.mjs";
import { startWeb } from "../cli/web.mjs";
import { parse } from "../cli/commands.mjs";

test("Web follows the browser language unless configured, and remembers the panel choice", async (t) => {
  const previous = process.env.DIFFREPLAY_LANG;
  delete process.env.DIFFREPLAY_LANG;
  t.after(() => {
    if (previous === undefined) delete process.env.DIFFREPLAY_LANG;
    else process.env.DIFFREPLAY_LANG = previous;
  });
  async function language(lang, saved) {
    const app = await startWeb({ root: "/", open: false, port: 0, lang });
    t.after(app.close);
    const html = await (await fetch(app.url)).text();
    const client = await (await fetch(new URL("/client.js", app.url))).text();
    const { window: w } = new JSDOM(html, { url: app.url, runScripts: "outside-only" });
    t.after(() => w.close());
    Object.defineProperty(w.navigator, "language", { value: "zh-CN" });
    if (saved) w.localStorage.setItem("diffreplay-language", saved);
    w.BroadcastChannel = class {};
    w.matchMedia = () => ({ matches: false, addEventListener() {} });
    w.scrollTo = () => {};
    w.TextDecoder = TextDecoder;
    let requested;
    w.fetch = async (_, options) => {
      requested = JSON.parse(options.body).data.lang;
      return Response.json({ json: JSON.stringify({ projects: [] }) });
    };
    w.eval(client);
    w.eval(w.document.querySelector('script[type="module"]').textContent);
    return [w.document.getElementById("settingsTitle").textContent, requested];
  }
  assert.deepEqual(await language(), ["设置", "zh"]);
  assert.deepEqual(await language(undefined, "en"), ["Settings", "en"]);
  assert.deepEqual(await language("en"), ["Settings", "en"]);
  process.env.DIFFREPLAY_LANG = "en";
  assert.deepEqual(await language(), ["Settings", "en"]);
  assert.deepEqual(await language("zh"), ["设置", "zh"]);
});

test("browser binds consecutive loopback ports when the preferred address is busy", async (t) => {
  const options = { ...parse([], (key) => key), root: "/", open: false };
  const start = async (opts = {}) => {
    const app = await startWeb({ ...options, ...opts });
    t.after(app.close);
    const { hostname, port } = new URL(app.url);
    assert.equal(hostname, "127.0.0.1");
    return Number(port);
  };
  const first = await start();
  assert.ok(first >= 11111);
  const second = await start();
  assert.equal(second, first + 1);
  assert.equal(await start({ port: first }), first + 2);
  assert.ok((await start({ port: 0 })) > 0);
});

test("local web review: private API, isolated worktrees, preview bound to project and tab", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "dt-web-")));
  process.env.DIFFREPLAY_HOME = join(base, "history");
  const a = join(base, "A"),
    b = join(base, "B");
  for (const root of [a, b]) {
    mkdirSync(root);
    writeFileSync(join(root, "file"), "start\n");
    const { id } = await run(root, {
      op: "begin",
      agent: "a",
      backend: "codex",
      platform: "cli",
      session: "s",
      turn: "1",
    });
    writeFileSync(join(root, "file"), root + "\n");
    await run(root, { op: "end", id, paths: ["file"], status: "completed" });
  }
  const app = await startWeb({ root: a, open: false });
  t.after(app.close);
  const { origin, hash } = new URL(app.url);
  const page = await fetch(origin);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const html = await page.text();
  assert.ok(!html.includes(hash.slice(1)) && html.includes("/client.js"));
  const panel = randomUUID();
  const send = (method, data = {}, headers = {}, tab = panel) =>
    fetch(origin + "/api", {
      method: "POST",
      headers: {
        origin,
        authorization: "Bearer " + hash.slice(1),
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ method, data, panel: tab }),
    });
  assert.equal((await send("projects", {}, { authorization: "" })).status, 403);
  assert.equal((await send("overview", {}, { origin: "https://example.org" })).status, 403);
  assert.equal((await send("projects", {}, { "content-type": "text/plain" })).status, 403);
  assert.equal(
    (await send("capture.setup", { action: "enable", backend: "../../unknown" })).status,
    400,
  );
  assert.equal((await send("review", { workspace: a, request: { op: "history" } })).status, 400);
  const overview = JSON.parse((await (await send("overview")).json()).json);
  assert.equal(overview.projects.length, 2);
  const [row, other] = ["A", "B"].map((label) => overview.projects.find((p) => p.label === label));
  const review = (workspace, request, tab) => send("review", { workspace, request }, {}, tab);
  const value = async (promise) => {
    const response = await promise;
    const data = await response.json();
    assert.ok(response.ok, data.error);
    return JSON.parse(data.json);
  };
  assert.equal((await review(row.id, { op: "overview" })).status, 400);
  const target = { turnId: row.recent[0].id };
  const preview = await value(review(row.id, { op: "preview", action: "revert", target }));
  assert.equal(preview.files[0].before, a + "\n");
  const apply = { op: "apply", token: preview.token, confirm: true };
  assert.equal((await review(other.id, apply)).status, 400);
  assert.equal((await review(row.id, apply)).status, 400);
  apply.token = (await value(review(row.id, { op: "preview", action: "revert", target }))).token;
  assert.equal((await review(row.id, apply, randomUUID())).status, 400);
  assert.equal(readFileSync(join(a, "file"), "utf8"), a + "\n");
  assert.equal((await value(review(row.id, apply))).count, 1);
  assert.equal((await review(row.id, apply)).status, 400);
  assert.equal(readFileSync(join(a, "file"), "utf8"), "start\n");
  assert.equal(readFileSync(join(b, "file"), "utf8"), b + "\n");
});
