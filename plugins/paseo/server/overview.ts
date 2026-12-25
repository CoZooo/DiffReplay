import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { dirname, isAbsolute } from "node:path";
import type { WorktreeSummary } from "../shared/contract";
import { copy, type Lang } from "../shared/locales/translate";
import { run } from "./bridge.mjs";

type Row = Pick<
  WorktreeSummary,
  "worktree" | "project" | "turns" | "steps" | "agents" | "sessions" | "latest" | "available" | "name"
> & {
  root: string;
  recent: NonNullable<WorktreeSummary["lastTurn"]>[];
};

export async function overview({ lang }: { lang: Lang }, { paseo }: PluginHandlerContext) {
  const workspaces = new Map<
    string,
    {
      workspaceId: string;
      name: string;
      projectName: string | null;
      branch: string | null;
    }
  >();
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await paseo.workspaces.list({ page: { limit: 100, cursor } });
    for (const w of page.entries) {
      const root = w.workspaceDirectory;
      if (!root || !isAbsolute(root) || w.internal || w.background || w.archivingAt || workspaces.has(root))
        continue;
      workspaces.set(root, {
        workspaceId: w.id,
        name: w.title || w.name,
        projectName: w.projectCustomName || w.projectDisplayName,
        branch: w.gitRuntime?.currentBranch || w.branch || null,
      });
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error(copy[lang]("error.workspace"));
    if (cursor) seen.add(cursor);
  } while (cursor);
  const roots = [...workspaces.keys()];
  if (!roots.length) return [];

  const { projects }: { projects: Row[] } = await run(roots[0], { op: "overview", roots, lang });
  // Distinct Paseo workspaces may share a checkout, including via symlinks.
  const rows = new Map<string, WorktreeSummary>();
  for (const item of projects) {
    const w = workspaces.get(item.root);
    if (!w || rows.has(item.worktree)) continue;
    const recent = item.recent[0];
    rows.set(item.worktree, {
      workspaceId: w.workspaceId,
      project: item.project,
      projectName: w.projectName || item.name,
      name: w.name,
      worktree: item.worktree,
      branch: w.branch,
      available: item.available,
      turns: item.turns,
      steps: item.steps,
      agents: item.agents,
      sessions: item.sessions,
      latest: item.latest,
      lastTurn: recent
        ? {
            id: recent.id,
            backend: recent.backend,
            status: recent.status,
            additions: recent.additions,
            deletions: recent.deletions,
          }
        : null,
    });
  }
  for (const row of rows.values()) {
    // Paseo can give a linked worktree its own project display name. Keep
    // one repository heading regardless of which branch was active last.
    const main = rows.get(dirname(row.project));
    if (main?.project === row.project) row.projectName = main.projectName;
  }
  return [...rows.values()].sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0));
}
