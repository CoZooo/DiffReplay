import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";

const capabilities = { tools: {}, prompts: {} };
const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const supported = [modern, ...legacy];
const metaPrefix = "io.modelcontextprotocol/";
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (value) => typeof value === "string" || Number.isSafeInteger(value);
const clientName = (info) =>
  typeof info?.name === "string"
    ? info.name
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, 80) || "unknown"
    : "unknown";

const string = { type: "string", minLength: 1, maxLength: 4096 };
const id = { type: "string", pattern: "^[a-f0-9]{32}$" };
const page = {
  limit: { type: "integer", minimum: 1, maximum: 100 },
  offset: { type: "integer", minimum: 0, maximum: 2147483647 },
};
const time = { anyOf: [string, { type: "integer", minimum: 0, maximum: 8640000000000000 }] };
const side = { type: "string", enum: ["before", "after"] };
const files = {
  path: string,
  paths: { type: "array", items: string, uniqueItems: true, minItems: 1, maxItems: 100 },
};
const selection = { oneOf: [{ required: ["path"] }, { required: ["paths"] }] };
const explanation = { type: "string", minLength: 4, maxLength: 500 };
const why = {
  reason: { type: "string", enum: ["user_request", "long_range", "repeated_errors", "regression"] },
  explanation,
};
const schema = (properties, required = [], choices) => ({
  type: "object",
  properties,
  additionalProperties: false,
  required,
  ...(choices && { oneOf: choices.map((field) => ({ required: [field] })) }),
});

const schemas = {
  search: schema({
    search: string,
    command: string,
    result: string,
    file: string,
    since: time,
    until: time,
    agent: string,
    session: string,
    backend: string,
    platform: string,
    turnId: id,
    status: {
      type: "string",
      enum: ["running", "active", "completed", "failed", "canceled", "interrupted", "unknown"],
    },
    kind: { type: "string", enum: ["turn", "user", "assistant", "context", "tool", "subagent"] },
    ...page,
  }),
  view: {
    ...schema(
      { turnId: id, stepId: id, checkpoint: id, path: string, side },
      [],
      ["turnId", "stepId", "checkpoint"],
    ),
    if: { required: ["side"] },
    then: { required: ["path"], not: { required: ["checkpoint"] } },
  },
  audit: schema(page),
  undo: {
    ...schema(
      { ...files, turnId: id, stepId: id, hunk: { type: "integer", minimum: 1 }, ...why },
      ["reason", "explanation"],
      ["turnId", "stepId"],
    ),
    allOf: [selection, { if: { required: ["hunk"] }, then: { required: ["path"] } }],
  },
  restore: {
    ...schema({ ...files, turnId: id, side, ...why }, ["turnId", "side", "reason", "explanation"]),
    ...selection,
  },
  redo: {
    ...schema(
      {
        ...files,
        operation: id,
        reason: { type: "string", enum: ["redo_request", "user_request"] },
        explanation,
      },
      ["operation", "reason", "explanation"],
    ),
    ...selection,
  },
  apply: schema(
    {
      token: id,
      confirm: { type: "boolean", const: true },
      confirmDelete: { type: "boolean", const: true },
    },
    ["token", "confirm"],
  ),
};
const names = new Map(Object.keys(schemas).map((key) => ["diffreplay_" + key, key]));
const reads = new Set(["search", "view", "audit"]);

export function tools(t, allowWrite) {
  return [...names]
    .filter(([, key]) => allowWrite || reads.has(key))
    .map(([name, key]) => ({
      name,
      description: t("mcp." + key),
      inputSchema: schemas[key],
      annotations: {
        readOnlyHint: reads.has(key),
        destructiveHint: key === "apply",
        openWorldHint: false,
      },
    }));
}

// 超长行整行丢弃，避免把尾部误当成新请求。
async function* messages(input) {
  const maxBytes = 1024 * 1024;
  let chunks = [],
    size = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += part.length;
      if (size <= maxBytes) chunks.push(part);
      if (end === -1) break;
      if (size) yield size > maxBytes ? null : Buffer.concat(chunks);
      chunks = [];
      size = 0;
      start = end + 1;
    }
  }
  if (size) yield size > maxBytes ? null : Buffer.concat(chunks);
}

export async function serve({ root, allowWrite, lang, t, version, skill, run }) {
  const serverInfo = { name: "diffreplay", version };
  const cwd = realpathSync(root);
  let project;
  const connection = randomUUID();
  const instructions = [t("mcp.instructions"), !allowWrite && t("mcp.readOnly")].filter(Boolean).join(" ");
  const prompt = { name: "diffreplay", description: t("mcp.skill") };
  const descriptions = tools(t, allowWrite);
  let legacyClient;
  const invalid = { code: -32602, message: "Invalid params" };
  async function respond(request) {
    if (
      !object(request) ||
      request.jsonrpc !== "2.0" ||
      !validId(request.id) ||
      typeof request.method !== "string"
    )
      return { error: { code: -32600, message: "Invalid request" } };
    const { method, params = {} } = request;
    if (!object(params) || (params._meta !== undefined && !object(params._meta)))
      return { error: invalid };
    const meta = params._meta;
    const version = meta?.[metaPrefix + "protocolVersion"];
    if (method === "initialize") {
      if (legacyClient || typeof params.protocolVersion !== "string") return { error: invalid };
      legacyClient = clientName(params.clientInfo);
      return {
        result: {
          protocolVersion: legacy.includes(params.protocolVersion)
            ? params.protocolVersion
            : legacy[0],
          capabilities,
          serverInfo,
          instructions,
        },
      };
    }
    const stateless = version !== undefined || method === "server/discover" || !legacyClient;
    if (stateless) {
      if (typeof version !== "string") return { error: invalid };
      if (version !== modern)
        return {
          error: {
            code: -32022,
            message: "Unsupported protocol version",
            data: { supported, requested: version },
          },
        };
      if (!object(meta[metaPrefix + "clientCapabilities"])) return { error: invalid };
    }
    const response = (data) => ({
      result: stateless
        ? {
            resultType: "complete",
            _meta: { [metaPrefix + "serverInfo"]: serverInfo },
            ...data,
          }
        : data,
    });
    const cache = stateless ? { ttlMs: 0, cacheScope: "private" } : {};
    if (method === "server/discover")
      return response({ supportedVersions: supported, capabilities, instructions, ...cache });
    if (method === "ping") return response({});
    if (method === "prompts/list") return response({ prompts: [prompt], ...cache });
    if (method === "prompts/get") {
      if (params.name !== prompt.name) return { error: invalid };
      return response({
        description: prompt.description,
        messages: [{ role: "user", content: { type: "text", text: instructions + "\n\n" + skill } }],
      });
    }
    if (method === "tools/list") return response({ tools: descriptions, ...cache });
    if (method !== "tools/call") return { error: { code: -32601, message: "Method not found" } };
    const tool = names.get(params.name);
    if (!tool) return { error: { code: -32602, message: "Unknown tool" } };
    const client = stateless ? clientName(meta[metaPrefix + "clientInfo"]) : legacyClient;
    // 工具参数不能覆盖服务启动时绑定的项目和权限。
    try {
      project ??= (await run(cwd, { op: "resolveProject", lang })).root;
      const data = await run(project, {
        op: "mcp",
        tool,
        client,
        connection,
        allowWrite,
        lang,
        expectedRoot: project,
        args: params.arguments === undefined ? {} : params.arguments,
      });
      return response({
        content: [{ type: "text", text: JSON.stringify(data) }],
        structuredContent: data,
        isError: Boolean(data?.conflicts?.length),
      });
    } catch (error) {
      return response({
        isError: true,
        content: [{ type: "text", text: error.message || t("mcp.failure") }],
      });
    }
  }

  for await (const bytes of messages(process.stdin)) {
    let request, reply;
    try {
      if (!bytes) throw Error();
      request = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      reply = { error: { code: -32700, message: "Parse error" } };
    }
    if (request?.jsonrpc === "2.0" && typeof request.method === "string" && !("id" in request))
      continue;
    const id = validId(request?.id) ? request.id : null;
    const message = { jsonrpc: "2.0", id, ...(reply || (await respond(request))) };
    if (!process.stdout.write(JSON.stringify(message) + "\n")) await once(process.stdout, "drain");
  }
}
