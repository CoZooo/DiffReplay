import { copy } from "./shared/locales/translate";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { overviewRpc, reviewRpc } from "./shared/contract";
import { run, setup } from "./server/bridge.mjs";
import { cliSetup } from "./shared/settings";
import { registerHooks } from "./server/tracking";
import { overview } from "./server/overview";

const allowed = new Set(["history", "steps", "step", "diff", "state", "checkpoint", "preview", "apply"]);

export default function contribute(server: PluginServerContext) {
  server.handle(overviewRpc, overview);
  server.handle(cliSetup, ({ backend, action, lang }) => setup(backend, action, lang));
  server.handle(reviewRpc, async ({ workspaceId, agentId, request }, { paseo }) => {
    const t = copy[request.lang === "zh" ? "zh" : "en"];
    if (typeof request.op !== "string" || !allowed.has(request.op)) throw new Error(t("error.unsupported"));
    // An Agent may work in a nested repository or a different worktree.
    // Resolve its actual cwd in the caller's SDK scope on every read and write.
    if (agentId) {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (!agent?.cwd || agent.id !== agentId || agent.workspaceId !== workspaceId) {
        throw new Error(t("error.agent"));
      }
      return run(agent.cwd, request);
    }
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace?.workspaceDirectory) throw new Error(t("error.workspace"));
    return run(workspace.workspaceDirectory, request);
  });
  return registerHooks(server);
}
