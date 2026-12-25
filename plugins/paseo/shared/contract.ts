import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const reviewRpc = defineRpc({
  name: "review",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().min(1).optional(),
    request: z.record(z.string(), z.unknown()),
  }),
  output: z.any(),
});

// Only return summary fields: paths and workspace identities come from the
// caller's Paseo host, never from an arbitrary path submitted by a client.
const worktreeSummary = z.object({
  workspaceId: z.string(),
  project: z.string(),
  projectName: z.string(),
  name: z.string(),
  worktree: z.string(),
  branch: z.string().nullable(),
  available: z.boolean(),
  turns: z.number(),
  steps: z.number(),
  agents: z.number(),
  sessions: z.number(),
  latest: z.number().nullable(),
  lastTurn: z
    .object({
      id: z.string(),
      backend: z.string(),
      status: z.string(),
      additions: z.number(),
      deletions: z.number(),
    })
    .nullable(),
});
export type WorktreeSummary = z.infer<typeof worktreeSummary>;
export const overviewRpc = defineRpc({
  name: "overview",
  input: z.strictObject({ lang: z.enum(["zh", "en"]) }),
  output: z.array(worktreeSummary),
});

export const cardSchema = z.object({
  workspaceId: z.string(),
  turnId: z.string(),
  count: z.number(),
  additions: z.number(),
  deletions: z.number(),
  status: z.string(),
});
