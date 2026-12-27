import { copy } from "../shared/locales/translate";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { PluginHookAgent, PluginHookContext, PluginServerContext, PluginTurnOutcome } from "@getpaseo/plugin/server";
import { codexRoute, run, turnOnly, recording } from "./bridge.mjs";
import { mutation } from "./evidence";
import { StepRecorder } from "./steps";
import { backendIds, captureSettings, recordingMode } from "../shared/settings";
import { antigravityWrap } from "./antigravity";
import { agentTools, configured, hasDiffReplay } from "./agent-tools";
import { cardSchema } from "../shared/contract";

type Agent = PluginHookAgent;
type API = PluginHookContext["paseo"];
type Turn = {
  id: string;
  turn: string;
  backend: string;
  status: string;
  turnOnly?: boolean;
  count: number;
  additions: number;
  deletions: number;
};
type Capture = {
  recorder?: StepRecorder;
  key: string | null;
  provider: string;
  paths: Set<string>;
  session?: string;
  turn?: Turn;
  stop?: () => void;
};
const warn = (error: unknown) =>
  console.warn(
    copy.en("error.tracking", { message: error instanceof Error ? error.message : String(error) }),
  );

// 主动停止和引导回退都可能触发中断，不能据此推断用户意图。
function turnStatus(outcome: PluginTurnOutcome) {
  if (outcome.kind !== "canceled") return outcome.kind;
  switch (outcome.reason?.trim().toLowerCase()) {
    case "interrupted":
    case "interrupted after cancel timeout":
    case "opencode interrupted execution":
      return "interrupted";
    default:
      return "canceled";
  }
}

// A disabled recorder is never recreated in the same turn, even if the
// user re-enables Step tracking before this turn finishes.
function recorderFor(window: Capture) {
  if (window.recorder && (window.turn?.turnOnly || turnOnly())) window.recorder = undefined;
  return window.recorder;
}

function delegatedProviders() {
  const ids = backendIds(process.env.DIFFREPLAY_BACKENDS ?? "");
  if (process.env.DIFFREPLAY_OPENCODE === "1") {
    ids.add("opencode");
    ids.add("opencode2");
  }
  return ids;
}

// A plugin restart can happen between before and after. Never select an
// arbitrary active row when an unkeyed completion could match multiple rows.
async function recover(agent: Agent, key: string | null): Promise<Turn | undefined> {
  const { turns }: { turns: Turn[] } = await run(agent.cwd, {
    op: "history",
    agent: agent.id,
    platform: "paseo",
    backend: agent.provider,
    status: "active",
  });
  const exact = turns.find((t) => t.turn === key);
  if (exact) return exact;
  if (turns.length === 1 && (!key || turns[0].turn.startsWith("anonymous-"))) return turns[0];
}

export function registerHooks(server: PluginServerContext, canRouteCodex = codexRoute) {
  const overrides = delegatedProviders();
  const settings = server.registerSettings(captureSettings);
  const routes = new Map<string, { provider: string; delegated: boolean }>();
  function delegated(agent: Agent) {
    const route = routes.get(agent.id);
    return route?.provider === agent.provider ? route.delegated : overrides.has(agent.provider);
  }
  const tails = new Map<string, Promise<void>>();
  const live = new Map<string, Capture>();
  server.handle(recordingMode, async ({ turnOnly: setting, lang }) => {
    const state = await recording(setting, lang);
    // Discard pending assistant fragments immediately, even if the user turns
    // capture back on before another timeline event arrives.
    if (state.turnOnly) for (const active of live.values()) active.recorder = undefined;
    return state;
  });
  const frontier = new Map<string, string | null>();
  const sessions = new Map<string, { provider: string; id: string }>();
  const shown = new Set<string>();
  const interval = Number(process.env.DIFFREPLAY_SAMPLE_MS ?? 500);
  let disposed = false;

  // Serialize per Agent. Different Agents in the same tree still have
  // independent turn windows; the core resolves overlapping path evidence.
  function enqueue(agent: Agent, task: () => Promise<void>) {
    const next = (tails.get(agent.id) ?? Promise.resolve()).then(task).catch(warn);
    tails.set(agent.id, next);
    return next.finally(() => {
      if (tails.get(agent.id) === next) tails.delete(agent.id);
    });
  }

  function watch(paseo: API, agent: Agent, window: Capture) {
    const ref = paseo.agents.ref(agent.id);
    const remember = (id: string) => {
      if (id && live.get(agent.id) === window) {
        sessions.set(agent.id, { provider: agent.provider, id });
        window.session = id;
      }
    };
    // Snapshot refresh must not delay the baseline or the closing scan.
    void ref
      .refresh()
      .then((snapshot) => {
        const info = snapshot?.agent;
        if (!info || window.session) return;
        for (const handle of [info.persistence, info.runtimeInfo]) {
          if (handle?.provider === agent.provider && handle.sessionId) {
            remember(handle.sessionId);
            break;
          }
        }
      })
      .catch(warn);

    const calls = new Set<string>();
    let sampled = -Infinity;
    const unsubscribe = ref.timeline.subscribe((update) => {
      const { agentId, event } = update;
      if (disposed || agentId !== agent.id || live.get(agent.id) !== window) return;
      if (event.type === "thread_started" && event.provider === agent.provider) remember(event.sessionId);
      if (event.type !== "timeline") return;
      // An unkeyed live stream is scoped by subscribing only during this
      // Agent's unkeyed turn. Never apply that inference to history pages.
      if ((event.turnId || null) !== window.key) return;
      const step = recorderFor(window)?.observe({
        item: event.item,
        turnId: event.turnId,
        timestamp: "timestamp" in update ? update.timestamp : undefined,
        seqStart: "seq" in update ? update.seq : undefined,
      });
      if (step)
        void enqueue(agent, async () => {
          if (!disposed && live.get(agent.id) === window && window.turn && recorderFor(window)) {
            const saved = await run(agent.cwd, { op: "recordStep", turnId: window.turn.id, ...step });
            if (saved?.turnOnly) window.recorder = undefined;
            else window.recorder?.acknowledge(step, saved);
          }
        });
      if (event.item.type !== "tool_call") return;
      const paths = mutation(event.item);
      if (!paths) return;
      for (const path of paths) window.paths.add(path);
      if (calls.has(event.item.callId)) return;
      calls.add(event.item.callId);
      if (!window.recorder) return;
      if (step?.phase === "finish" || !(interval > 0) || Date.now() - sampled < interval) return;
      sampled = Date.now();
      void enqueue(agent, async () => {
        if (!disposed && live.get(agent.id) === window && window.turn && recorderFor(window)) {
          await run(agent.cwd, { op: "evidence", id: window.turn.id, source: "agent", paths, sample: true });
        }
      });
    });
    window.stop = unsubscribe;
    void unsubscribe.ready.catch(warn);
  }

  async function card(paseo: API, agent: Agent, turn: Turn) {
    if (!agent.workspaceId || turn.count === 0 || shown.has(turn.id) || disposed) return;
    const data = cardSchema.parse({ ...turn, workspaceId: agent.workspaceId, turnId: turn.id });
    await paseo.agents.ref(agent.id).timeline.append({
      type: "plugin",
      id: "diff-" + turn.id,
      kind: "diffreplay",
      version: 1,
      data,
    });
    shown.add(turn.id);
    if (shown.size > 500) shown.delete(shown.values().next().value!);
  }

  async function delegatedTurns(agent: Agent): Promise<Turn[]> {
    const history = await run(agent.cwd, {
      op: "history",
      platform: "paseo",
      agent: agent.id,
      backend: agent.provider,
      limit: 2,
    });
    return history.turns;
  }

  async function begin(paseo: API, agent: Agent, key: string | null) {
    if (disposed) return;
    if (delegated(agent)) {
      const turns = await delegatedTurns(agent);
      frontier.set(agent.id, turns.find((t) => t.status !== "active")?.id ?? null);
      return;
    }
    const previous = live.get(agent.id);
    if (previous && key && previous.key === key && previous.provider === agent.provider) return;
    previous?.stop?.();
    const known = sessions.get(agent.id);
    const window: Capture = {
      key,
      provider: agent.provider,
      paths: new Set(),
      recorder: turnOnly() ? undefined : new StepRecorder(),
    };
    live.set(agent.id, window);
    // Paseo exposes exactly one activeTurn per Agent. A new distinct turn
    // closes an orphan left open by a lost notification or daemon shutdown.
    const pending = run(agent.cwd, {
      op: "begin",
      platform: "paseo",
      agent: agent.id,
      parent: agent.parentAgentId,
      session: known?.provider === agent.provider ? known.id : agent.id,
      turn: key || "anonymous-" + randomUUID(),
      backend: agent.provider,
      prepared: true,
      interruptPrevious: true,
    });
    try {
      watch(paseo, agent, window);
    } catch (error) {
      warn(error);
    }
    try {
      const turn = await pending;
      if (turn.status === "active") window.turn = turn;
    } finally {
      if (!window.turn || disposed) {
        window.stop?.();
        live.delete(agent.id);
      }
    }
  }

  async function projected(paseo: API, agent: Agent, key: string) {
    const timeline = paseo.agents.ref(agent.id).timeline;
    let page = await timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    // A queued follow-up may already be the newest turn. Never attach an
    // adjacent turn to this one just because it is close in time.
    for (
      let i = 0;
      i < 2 && page.hasOlder && page.startCursor && !page.entries.some((row) => row.turnId === key);
      i++
    ) {
      page = await timeline.refetch({
        direction: "before",
        cursor: page.startCursor,
        limit: 1,
        wholeTurns: true,
      });
    }
    return page.entries.filter((row) => row.turnId === key);
  }

  async function finish(paseo: API, agent: Agent, key: string | null, status: string) {
    if (delegated(agent)) {
      // A companion already owns the snapshots. Only publish a match on
      // the exact backend key or one new sealed record for this Agent.
      const previous = frontier.get(agent.id);
      frontier.delete(agent.id);
      for (let i = 0; i < 3; i++) {
        const turns = await delegatedTurns(agent);
        const exact = key && turns.find((t) => t.turn === key);
        const uniqueNew = previous !== undefined && (turns[1]?.id ?? null) === previous;
        const candidate = exact || (uniqueNew ? turns[0] : undefined);
        if (candidate && candidate.status !== "active") {
          if (key && !candidate.turnOnly && !turnOnly()) {
            const rows = await projected(paseo, agent, key).catch(() => []);
            await new StepRecorder().settle(agent.cwd, candidate.id, rows, true).catch(warn);
          }
          return card(paseo, agent, candidate);
        }
        if (i < 2) await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return;
    }
    const window = live.get(agent.id);
    if (window && (window.provider !== agent.provider || (window.key && key && window.key !== key))) return;
    const current = window?.turn ?? (await recover(agent, key));
    if (!current) return;
    const turnId = key || window?.key || (!current.turn.startsWith("anonymous-") ? current.turn : undefined);
    window?.stop?.();
    live.delete(agent.id);
    const closed = await run(agent.cwd, {
      op: "end",
      id: current.id,
      status,
      turn: turnId,
      session: window?.session,
      paths: window ? [...window.paths] : [],
    });
    // Seal disk state before requesting history. This also fills in events
    // that arrived before the live subscription or during reconnection.
    const rows = turnId
      ? await projected(paseo, agent, turnId).catch((error) => {
          warn(error);
          return [];
        })
      : [];
    if (!closed.turnOnly && !turnOnly()) {
      const recorder = window ? recorderFor(window) : new StepRecorder();
      await recorder?.settle(agent.cwd, closed.id, rows).catch(warn);
    }
    // A failure saving optional Step details must not lose Turn evidence.
    const paths = new Set<string>();
    for (const row of rows) {
      for (const path of mutation(row.item) ?? []) if (!window?.paths.has(path)) paths.add(path);
    }
    if (paths.size)
      await run(agent.cwd, { op: "evidence", id: closed.id, paths: [...paths], source: "agent" }).catch(warn);
    await card(paseo, agent, closed);
  }

  const hooks = [
    // 打开会话时，Paseo 只提供本插件的服务列表。创建时记下用户已配置的服务，重开时也不重复添加。
    server.addHook("agent.create.before", async ({ request }) => {
      if (hasDiffReplay(request.config.mcpServers))
        return { ...request, metadata: { ...request.metadata, [configured]: true } };
    }),
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) =>
      enqueue(agent, () => begin(paseo, agent, turnId || null)),
    ),
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) =>
      enqueue(agent, () => finish(paseo, agent, turnId, turnStatus(outcome))),
    ),
    server.addHook("agent.close.after", async ({ agent }, { paseo }) =>
      enqueue(agent, async () => {
        if (!delegated(agent)) await finish(paseo, agent, null, "interrupted");
        routes.delete(agent.id);
        sessions.delete(agent.id);
        frontier.delete(agent.id);
      }),
    ),
  ];
  hooks.push(
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      if (request.purpose !== "interactive") return;
      const saved = await settings.read().catch(warn);
      const prefs = saved?.status === "ready" ? saved.values : captureSettings.schema.parse({});
      const tools = saved?.status === "ready" && prefs.mcp
        ? await agentTools(request, prefs.mcpWrite)
        : {};
      let delegate = overrides.has(request.provider) || backendIds(prefs.backends).has(request.provider);
      if (delegate && request.provider === "codex") {
        // 新会话可能换了配置目录，不能复用原配置下的钩子信任状态。
        const profile = request.env.CODEX_HOME;
        const current = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
        const sameProfile = profile !== undefined
          ? isAbsolute(profile) && resolve(profile) === current
          : !request.env.HOME || resolve(request.env.HOME) === homedir();
        try {
          delegate = sameProfile && await canRouteCodex(request.cwd);
        } catch {
          delegate = false;
        }
      }
      // Freeze a route for this launch. A preference change mid-Turn must not
      // switch the owner between the beginning and end notifications.
      routes.set(request.agentId, { provider: request.provider, delegated: delegate });
      if (delegate)
        return {
          ...request,
          ...tools,
          env: {
            ...request.env,
            ...(request.provider === "codex" ? {
              DIFFREPLAY_HOST_CAPTURE: "0",
              DIFFREPLAY_HOME: resolve(process.env.DIFFREPLAY_HOME || join(homedir(), ".diffreplay")),
            } : {}),
            DIFFREPLAY_PLATFORM: "paseo",
            DIFFREPLAY_AGENT: request.agentId,
            DIFFREPLAY_BACKEND: request.provider,
          },
        };
      const wrap = prefs.antigravity ? await antigravityWrap(request, paseo) : undefined;
      if (!wrap && request.reason === "create") {
        await run(request.cwd, {
          op: "prepare",
          platform: "paseo",
          backend: request.provider,
          agent: request.agentId,
        }).catch(warn);
      }
      return {
        ...request,
        ...tools,
        ...(wrap ? { wrap } : {}),
        env: { ...request.env, DIFFREPLAY_HOST_CAPTURE: "1" },
      };
    }),
  );
  return async () => {
    disposed = true;
    for (const off of hooks) off();
    for (const active of live.values()) active.stop?.();
    await Promise.allSettled(tails.values());
    live.clear();
  };
}
