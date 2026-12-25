import { useContext } from "react";
import { Language, StepMode } from "./text";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { reviewRpc } from "../shared/contract";

export type Scope = { workspaceId: string; hostId: string; agentId?: string };
export type Target = { layer?: string } & (
  | { turnId: string }
  | { stepId: string }
  | { workspace: true }
  | { agent: string; platform: string; backend?: string }
  | { session: string; platform: string; backend?: string; until?: string }
  | { from: string; to: string }
);
export type Intent =
  | { action: "revert"; target: Target; path?: string; hunk?: number }
  | {
      action: "restore";
      checkpoint: string;
      path?: string;
      layer?: "staged" | "worktree";
      origin?: { turn: string; side: "before" | "after" };
    }
  | {
      action: "restoreFile";
      turnId: string;
      side: "before" | "after";
      path: string;
      layer: "staged" | "worktree";
      missing: boolean;
      turn: string;
    }
  | { action: "redo"; operation: string; pending?: boolean };

type Request = Record<string, unknown>;
function key({ workspaceId, hostId }: Scope) {
  return ["diffreplay", hostId, workspaceId];
}
export function useRead<T>(scope: Scope, request: Request, enabled = true, interval?: number) {
  const call = useRpc(reviewRpc);
  const lang = useContext(Language);
  const step = useContext(StepMode);
  const query = [...key(scope), scope.agentId ?? null, request];
  return useQuery<T, Error>({
    queryKey: [...query, lang],
    // Retain file selection and view controls while refreshing localized warnings.
    placeholderData: (previous, source) =>
      JSON.stringify(source?.queryKey.slice(0, -1)) === JSON.stringify(query) ? previous : undefined,
    queryFn: () =>
      call({ workspaceId: scope.workspaceId, agentId: scope.agentId, request: { ...request, lang } }),
    enabled: enabled && !step,
    retry: false,
    refetchInterval: step ? false : interval,
    gcTime: 60_000,
  });
}

export function useCommand<T>(scope: Scope, onSuccess: (result: T) => void, refresh = false) {
  const call = useRpc(reviewRpc);
  const lang = useContext(Language);
  const cache = useQueryClient();
  return useMutation<T, Error, Request>({
    mutationFn: (request) =>
      call({ workspaceId: scope.workspaceId, agentId: scope.agentId, request: { ...request, lang } }),
    onSuccess: (result) => {
      if (refresh) void cache.invalidateQueries({ queryKey: key(scope) });
      onSuccess(result);
    },
    retry: false,
  });
}
