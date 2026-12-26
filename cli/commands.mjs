import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { backends } from "./text.mjs";

const global = ["lang", "project", "json", "help", "version"];
const page = ["offset", "limit"];
const filters = ["agent", "session", "platform", "backend"];
const scope = ["file"];
const range = [...filters, "turn", "step", "until"];
const flags = new Set([
  "json",
  "help",
  "version",
  "no-open",
  "confirm",
  "confirm-delete",
  "allow-write",
  "check",
]);
const rules = {
  help: [],
  web: ["port", "no-open"],
  mcp: ["allow-write"],
  skill: [],
  search: [
    ...filters,
    ...page,
    "turn",
    "search",
    "command",
    "result",
    "file",
    "since",
    "until",
    "kind",
    "status",
  ],
  audit: page,
  add: [],
  overview: [],
  compact: ["confirm"],
  history: [...filters, ...page, "status", "file"],
  steps: [...filters, ...page, "status", "kind", "search", "turn"],
  step: [],
  turn: scope,
  diff: [...scope, ...range],
  checkpoints: page,
  checkpoint: [],
  state: scope,
  compare: scope,
  operations: page,
  revert: [...scope, ...range, "hunk"],
  restore: scope,
  "restore-file": [],
  redo: scope,
  apply: ["confirm", "confirm-delete"],
  "turn-only": [],
  install: [],
  enable: [],
  disable: [],
  migrate: [],
  uninstall: [],
  status: [],
  update: ["check"],
};

const options = Object.fromEntries(
  [...global, ...Object.values(rules).flat()].map((name) => [
    name,
    { type: flags.has(name) ? "boolean" : "string" },
  ]),
);
options.project.short = "p";
options.help.short = "h";
options.version.short = "v";
options.file.multiple = true;

export function parse(argv, t) {
  const require = (valid) => {
    if (!valid) throw Error(t("invalid"));
  };
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, tokens: true });
  } catch {
    throw Error(t("invalid"));
  }
  const { values: v, positionals, tokens } = parsed;
  const [command = "web", ...args] = positionals;
  const [id, second] = args;
  const keys = Object.keys(v);
  const files = v.file || [];
  require(
    keys.length + Math.max(0, files.length - 1) ===
      tokens.filter((x) => x.kind === "option").length,
  );
  require(files.length <= 1 || ["revert", "restore", "redo"].includes(command));
  require(v.lang === undefined || ["en", "zh"].includes(v.lang));
  require(
    [...Object.values(v), ...files, ...args].every(
      (value) => typeof value !== "string" || value.trim().length,
    ),
  );
  if (v.help || command === "help") return { command: "help" };
  if (v.version) return { command: "version" };
  require(Object.hasOwn(rules, command));
  require(keys.every((k) => global.includes(k) || rules[command].includes(k)));
  const argc = (min, max = min) => require(args.length >= min && args.length <= max);
  const record = (value) => {
    require(typeof value === "string" && /^[0-9a-f]{32}$/.test(value));
    return value;
  };
  const number = (name, min, max, fallback) => {
    if (v[name] === undefined) return fallback;
    const n = Number(v[name]);
    require(/^\d+$/.test(v[name]) && n >= min && n <= max);
    return n;
  };
  const pick = (names) =>
    Object.fromEntries(names.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]));
  const result = { command, root: resolve(v.project || process.cwd()) };
  const request = (op, data) => ({ ...result, request: { op, ...data } });
  const preview = (action, data) => request("preview", { action, ...data });
  const [path] = files;
  const selection = (paths) => {
    if (!paths.length) throw Error(t("missingFile"));
    if (
      paths.length > 100 ||
      paths.length !== new Set(paths).size ||
      paths.some(
        (p) =>
          /[*?\[\]{}]/.test(p) ||
          p.split("/").some((part) => ["", ".", "..", ".git"].includes(part.toLowerCase())),
      )
    )
      throw Error(t("invalidFiles"));
    return paths.length === 1 ? { path: paths[0] } : { paths };
  };
  const paging = {
    limit: number("limit", 1, 1000, 50),
    offset: number("offset", 0, 2147483647, 0),
  };
  switch (command) {
    case "mcp":
      argc(0);
      require(!v.json);
      if (!v.project) throw Error(t("missingProject"));
      return { ...result, allowWrite: !!v["allow-write"] };
    case "skill":
      argc(1);
      require(id === "install");
      if (!v.project) throw Error(t("missingProject"));
      return result;
    case "search": {
      argc(0, 1);
      require(!(id && v.search) && paging.limit <= 100);
      const time = (key) =>
        /^\d+$/.test(v[key]) ? number(key, 0, Number.MAX_SAFE_INTEGER) : v[key];
      return request("search", {
        ...paging,
        ...pick([...filters, "kind", "status", "command", "result"]),
        file: path,
        search: id || v.search,
        turnId: v.turn && record(v.turn),
        since: time("since"),
        until: time("until"),
      });
    }
    case "audit":
      argc(0);
      require(paging.limit <= 100);
      return request("audit", paging);
    case "web":
      argc(0);
      return { ...result, port: number("port", 0, 65535, undefined), open: !v["no-open"] };
    case "add":
      argc(1);
      require(!v.project);
      return { ...result, root: resolve(id), request: { op: "project" } };
    case "overview":
      argc(0);
      return request("overview");
    case "compact":
      argc(0);
      return request("compact", { confirm: !!v.confirm });
    case "history":
      argc(0);
      return request("history", {
        ...paging,
        ...pick(filters),
        status: v.status,
        path,
        followRenames: Boolean(path),
      });
    case "steps":
      argc(0, 1);
      require(!(id && v.turn));
      return request("steps", {
        ...paging,
        ...pick([...filters, "kind", "status", "search"]),
        turnId: (id || v.turn) && record(id || v.turn),
      });
    case "step":
      argc(1);
      return request("step", { id: record(id) });
    case "turn":
      argc(1);
      return request("diff", { target: { turnId: record(id) }, path, detail: true });
    case "diff":
    case "revert": {
      argc(0, command === "revert" ? 1 : 0);
      // An invalid selector must never silently broaden a reversible operation.
      const selectors = [id, v.turn, v.step, v.session || v.agent].filter(Boolean);
      if (!selectors.length) throw Error(t("missingRange"));
      require(selectors.length === 1);
      require((!v.until && !v.platform && !v.backend) || v.session || v.agent);
      let target;
      if (id || v.turn) target = { turnId: record(id || v.turn) };
      else if (v.step) target = { stepId: record(v.step) };
      else target = { ...pick(filters), until: v.until && record(v.until) };
      if (command === "diff") return request("diff", { target, path, detail: true });
      const data = { target, ...selection(files) };
      if (v.hunk) {
        if (files.length !== 1) throw Error(t("oneHunkFile"));
        data.hunk = number("hunk", 1, 2147483647) - 1;
      }
      return preview("revert", data);
    }
    case "operations":
    case "checkpoints":
      argc(0);
      return request("history", paging);
    case "checkpoint":
      argc(0, 1);
      return request("checkpoint", { label: id || "" });
    case "state":
      argc(1);
      return request("state", { path, checkpoint: record(id) });
    case "compare":
      argc(2);
      return request("diff", {
        target: { from: record(id), to: record(second) },
        path,
        detail: true,
      });
    case "restore":
      argc(1);
      return preview("restore", { checkpoint: record(id), ...selection(files) });
    case "restore-file":
      argc(3, 102);
      require(["before", "after"].includes(second));
      return preview("restoreFile", {
        turnId: record(id),
        side: second,
        ...selection(args.slice(2)),
      });
    case "redo":
      argc(1);
      return preview("redo", { operation: record(id), ...(files.length && selection(files)) });
    case "apply":
      argc(1);
      if (!v.confirm) throw Error(t("missingConfirmation"));
      return request("apply", {
        token: record(id),
        confirm: true,
        confirmUntracked: !!v["confirm-delete"],
      });
    case "turn-only":
      argc(0, 1);
      require(!id || ["on", "off"].includes(id));
      return request("recording", id ? { turnOnly: id === "on" } : {});
    case "install":
    case "enable":
    case "disable":
    case "migrate":
    case "uninstall":
    case "status":
      argc(1);
      require(backends.includes(id));
      if (command === "migrate") require(["antigravity", "codex"].includes(id));
      return {
        ...result,
        backend: id,
        action: command === "install" ? "enable" : command,
      };
    case "update":
      argc(0, 1);
      require(!id || id === "cli" || backends.includes(id));
      return { ...result, target: id, check: !!v.check };
  }
}
