import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const captureSettings = defineSettings({
  id: "capture",
  scope: "host",
  version: 1,
  schema: z.object({
    antigravity: z.boolean().default(true),
    backends: z.string().trim().max(2048).default(""),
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

export const cliLocations = {
  claude: "~/.claude/settings.json",
  gemini: "~/.gemini/settings.json",
  codex: "~/.codex/hooks.json",
  "qwen-code": "~/.qwen/settings.json",
};
export const cliSetup = defineRpc({
  name: "capture.setup",
  input: z.object({
    backend: z.enum(["claude", "gemini", "codex", "qwen-code"]),
    action: z.enum(["enable", "disable", "status"]),
    lang: z.enum(["zh", "en"]).default("en"),
  }),
  output: z.object({
    active: z.boolean(),
    managed: z.boolean(),
    message: z.string(),
    native: z.boolean().optional(),
    nativeEnabled: z.boolean().optional(),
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
