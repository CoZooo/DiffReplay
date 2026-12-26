import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, resolve } from "node:path";
import { nodeExecutable } from "./antigravity";
import { materializeAgent } from "./bridge.mjs";
import { copy } from "../shared/locales/translate";

const service = "diffreplay_paseo";
export const configured = "diffreplay.externalMcp";

export function hasDiffReplay(servers: PluginSessionOpenRequest["mcpServers"] = {}) {
  return Object.entries(servers).some(([name, server]) => {
    if (/^diffreplay(?:[.:_-](?:paseo|history))?$/i.test(name)) return true;
    if (server.type !== "stdio") return false;
    return (basename(server.command) === "diffreplay" && server.args?.includes("mcp")) ||
      server.args?.some((arg) => /[/\\]diffreplay(?:-cli)?[/\\](?:scripts[/\\]mcp|cli[/\\]index)\.mjs$/i.test(arg));
  });
}

export async function agentTools(request: PluginSessionOpenRequest, allowWrite: boolean) {
  if (
    request.purpose !== "interactive" || request.background || !request.capabilities?.mcpServers ||
    request.metadata?.[configured] || hasDiffReplay(request.mcpServers) ||
    !isAbsolute(request.cwd) || request.cwd === parse(request.cwd).root || request.cwd === homedir() ||
    process.platform === "win32"
  ) return {};
  try {
    const command = await nodeExecutable();
    if (!command) throw new Error();
    const files = await materializeAgent();
    const [server, skill] = await Promise.all([realpath(files.server), realpath(files.skill)]);
    const history = process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay");
    const env = {
      DIFFREPLAY_HOME: resolve(history),
      ...(process.env.DIFFREPLAY_PYTHON ? { DIFFREPLAY_PYTHON: process.env.DIFFREPLAY_PYTHON } : {}),
    };
    const instructions = request.appendSystemPrompt ?? [];
    const hint = copy.en("settings.mcpInstructions", { server: service, skill: JSON.stringify(skill) });
    return {
      mcpServers: {
        ...request.mcpServers,
        [service]: {
          type: "stdio" as const,
          command,
          args: [server, "--project", request.cwd, allowWrite ? "--allow-write" : "--read-only"],
          env,
        },
      },
      ...(request.capabilities.appendSystemPrompt && !instructions.includes(hint)
        ? { appendSystemPrompt: [...instructions, hint] }
        : {}),
    };
  } catch {
    console.warn(copy.en("error.mcp"));
    return {};
  }
}
