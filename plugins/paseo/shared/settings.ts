import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const captureSettings = defineSettings({
  id: "capture",
  scope: "host",
  version: 1,
  schema: z.object({
    antigravity: z.boolean().default(true),
    backends: z.string().trim().max(2048).default(""),
    mcp: z.boolean().default(true),
    mcpWrite: z.boolean().default(false),
  }),
});

export function backendIds(input: string) {
  return new Set(
    input
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id && id !== "*"),
  );
}

export const cliBackends = ["claude", "gemini", "codex", "qwen-code"] as const;
export const cliSetup = defineRpc({
  name: "capture.setup",
  input: z.object({
    backend: z.enum(cliBackends),
    action: z.enum(["enable", "disable", "status"]),
    lang: z.enum(["zh", "en"]).default("en"),
  }),
  output: z.object({
    active: z.boolean(),
    managed: z.boolean(),
    message: z.string(),
    native: z.boolean().optional(),
    nativeEnabled: z.boolean().optional(),
    canShare: z.boolean().optional(),
    nativeShared: z.boolean().optional(),
    trusted: z.boolean().optional(),
    blocked: z.boolean().optional(),
  }),
});

// This setting belongs to the host history directory, not an Agent or a panel.
export const recordingMode = defineRpc({
  name: "capture.mode",
  input: z.object({
    turnOnly: z.boolean().optional(),
    lang: z.enum(["zh", "en"]).default("en"),
  }),
  output: z.object({ turnOnly: z.boolean() }),
});
