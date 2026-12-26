import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { register } from "../plugins/orca/worker.mjs";
import { locale, run } from "../plugins/orca/bridge.mjs";
import { manage } from "./manage.mjs";
import { backends } from "./text.mjs";

const copy = {
  address: ["Diff Replay · open locally", "Diff Replay · 本机访问"],
  stop: ["Stop with Ctrl+C", "按 Ctrl+C 停止"],
  denied: [
    "Open the private URL printed by Diff Replay.",
    "请使用 Diff Replay 终端中显示的完整链接。",
  ],
  invalid: ["Invalid request", "请求无效"],
  failed: ["Could not open the browser automatically.", "无法自动打开浏览器。"],
  busy: ["An update check or installation is in progress. Try again shortly.", "正在检查或安装更新，请稍后重试。"],
};
const bytes = (path) => readFileSync(new URL(path, import.meta.url));
const version = JSON.parse(bytes("../package.json")).version;
const updateTargets = new Set(["cli", ...backends]);
const allowed = new Set([
  "projects",
  "overview",
  "review",
  "review.more",
  "capture.recording",
  "capture.setup",
  "updates",
]);
const keyed = (root) => createHash("sha256").update(root).digest("hex");

function bridge(root, focused, lang, update) {
  const handlers = new Map();
  let cached,
    expires = 0;
  // Only folders registered by a local CLI or recorder are addressable.
  // Browser requests contain opaque worktree IDs, never filesystem roots.
  async function list() {
    if (!cached || expires < Date.now()) {
      cached = run(root, { op: "projects", lang });
      expires = Date.now() + 1500;
    }
    const { projects } = await cached;
    return projects.map((row) => ({
      hostId: "local",
      path: row.root,
      id: keyed(row.root),
      project: basename(row.project) === ".git" ? basename(dirname(row.project)) : row.name,
      name: row.name,
    }));
  }
  register(
    {
      host: {
        async call(method) {
          if (method === "workspace.list") return { workspaces: await list() };
          if (method === "workspace.readContext") return { workspaceId: focused };
          throw Error(method);
        },
      },
      panels: { handle: (method, fn) => handlers.set(method, fn), post() {} },
      hooks: { on() {} },
      events: { on() {} },
      log() {},
    },
    // The worker resolves the allowed IDs before requesting summaries. Reuse
    // the same overview instead of reopening each database and invoking Git.
    (path, q) => (q.op === "overview" ? cached : run(path, { ...q, expectedRoot: path })),
    manage,
  );
  handlers.set("capture.setup", ({ backend, action, lang: requested }) =>
    manage(backend, action, locale(requested || lang)),
  );
  let updating = false;
  handlers.set("updates", async (data) => {
    const requested = locale(data?.lang || lang);
    const column = requested === "zh" ? 1 : 0;
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        Object.keys(data).some((key) => !["action", "target", "lang"].includes(key)) ||
        !["check", "update"].includes(data.action) ||
        ("target" in data && !updateTargets.has(data.target)) ||
        ("lang" in data && !["zh", "en"].includes(data.lang))) {
      throw Error(copy.invalid[column]);
    }
    if (updating) throw Error(copy.busy[column]);
    updating = true;
    try {
      return await update({ check: data.action === "check", target: data.target, lang: requested });
    } finally {
      updating = false;
    }
  });
  return async ({ method, data, panel }, signal) => {
    const requested = locale(data?.lang || data?.request?.lang || lang);
    if (!allowed.has(method) || typeof panel !== "string" || !/^[a-f0-9-]{36}$/.test(panel))
      throw Error(copy.invalid[requested === "zh" ? 1 : 0]);
    if (method === "overview") {
      cached = run(root, { op: "overview", lang: requested });
      expires = Date.now() + 1500;
    }
    return handlers.get(method)(data, {
      panel: { id: panel, contributionId: "review", surface: "panel" },
      signal,
    });
  };
}

const page = (nonce, lang) =>
  bytes("../plugins/orca/panel.html")
    .toString()
    .replace("<head>", '<head><meta name="diffreplay-version" content="' + version + '">')
    .replace("<html>", lang ? '<html lang="' + lang + '">' : "<html>")
    .replace("<style>", '<link rel="icon" href="/icon.png"><style>')
    .replace(
      '<script type="module">',
      '<script nonce="' +
        nonce +
        '" src="/client.js"></script><script nonce="' +
        nonce +
        '" type="module">',
    );

export async function startWeb({
  root = process.cwd(),
  port = 11111,
  open = true,
  lang: preferred = process.env.DIFFREPLAY_LANG,
  json = false,
  update = async (options) => (await import("./updates.mjs")).update(options),
} = {}) {
  // The terminal follows the shell locale. Unless a language was requested,
  // leave the page language unset so the panel can follow the browser.
  const lang = locale(preferred);
  const t = (key) => copy[key][lang === "zh" ? 1 : 0];
  root = resolve(root);
  const current = [homedir(), "/"].includes(root) ? null : await run(root, { op: "project", lang });
  const request = bridge(root, current ? keyed(current.root) : null, lang, update);
  const token = randomBytes(32).toString("hex");
  const assets = new Map([
    ["/client.js", ["text/javascript; charset=utf-8", bytes("./web-client.js")]],
    ["/icon.png", ["image/png", bytes("../plugins/orca/assets/icon.png")]],
  ]);
  let address;
  const server = createServer(async (req, res) => {
    const answer = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    };
    const deny = () => answer(403, { error: t("denied") });
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const nonce = randomBytes(16).toString("base64");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-" +
        nonce +
        "'",
    );
    if (
      req.headers.host !== address ||
      (req.headers.origin && req.headers.origin !== "http://" + address)
    )
      return deny();
    if (req.method === "GET" && (req.url === "/" || assets.has(req.url))) {
      const [type, content] = assets.get(req.url) || [
        "text/html; charset=utf-8",
        page(nonce, preferred ? lang : undefined),
      ];
      res.writeHead(200, { "Content-Type": type });
      return res.end(content);
    }
    if (req.method !== "POST" || req.url !== "/api") return answer(404, { error: t("invalid") });
    if (
      req.headers.authorization !== "Bearer " + token ||
      req.headers.origin !== "http://" + address ||
      req.headers["content-type"] !== "application/json"
    )
      return deny();
    try {
      const parts = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 1048576) return answer(413, { error: t("invalid") });
        parts.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
      answer(200, await request(body, controller.signal));
    } catch (err) {
      answer(400, { error: err instanceof SyntaxError ? t("invalid") : err.message });
    }
  });
  // Bind directly: probing a free port first would race another instance.
  for (;;) {
    try {
      await new Promise((done, reject) => {
        const failed = (error) => {
          server.off("listening", ready);
          reject(error);
        };
        const ready = () => {
          server.off("error", failed);
          done();
        };
        server.once("error", failed).once("listening", ready).listen(port, "127.0.0.1");
      });
      break;
    } catch (error) {
      if (error.code !== "EADDRINUSE" || !port || port >= 65535) throw error;
      port++;
    }
  }
  address = "127.0.0.1:" + server.address().port;
  const url = "http://" + address + "/#" + token;
  console.log(json ? JSON.stringify({ url }) : t("address") + "  " + url + "\n" + t("stop"));
  if (open) {
    const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
      stdio: "ignore",
    });
    child.once("error", () => console.error(t("failed")));
    child.once("exit", (code) => {
      if (code) console.error(t("failed"));
    });
    child.unref();
  }
  return { server, url, close: () => new Promise((done) => server.close(done)) };
}
