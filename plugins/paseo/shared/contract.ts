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

export const cardSchema = z.object({
  workspaceId: z.string(),
  turnId: z.string(),
  count: z.number(),
  additions: z.number(),
  deletions: z.number(),
  status: z.string(),
});
