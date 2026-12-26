import { createHash, randomUUID } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { locale, run, turnOnly } from './bridge.mjs'
import { skill, tools, translator } from './mcp.mjs'

const skillPath = fileURLToPath(new URL('./skills/diffreplay/SKILL.md', import.meta.url))
const service = fileURLToPath(new URL('./mcp.mjs', import.meta.url))
const ownTool = name => /(?:^|_)diffreplay_(?:search|view|audit|undo|restore|redo|apply)$/.test(name)

function registerPi(api, allowWrite) {
  if (!api.registerMcpServer || process.argv.includes('--no-mcp')) return
  if (api.getMcpServers?.().some(({ name, config }) =>
    name === 'diffreplay' || config?.args?.includes(service) ||
    (config?.command && basename(config.command) === 'diffreplay' && config.args?.includes('mcp'))
  )) return
  const home = process.env.DIFFREPLAY_HOME
  // 让 Pi 按会话设置子进程目录，切换项目时不能沿用上一个项目的启动路径。
  api.registerMcpServer('diffreplay', {
    command: process.execPath,
    args: [service, allowWrite ? '--allow-write' : '--read-only'],
    cwd: '.',
    ...(home ? { env: { DIFFREPLAY_HOME: resolve(home) } } : {}),
    exposure: 'direct',
  })
}

function registerOmp(api, allowWrite, skillsEnabled) {
  if (!api.registerTool || !api.typebox?.Type?.Unsafe) return
  const lang = locale(), t = translator(lang)
  let binding, requested, ready = false
  const reset = () => { binding = requested = undefined }
  for (const event of ['session_switch', 'session_clear', 'session_branch']) api.on(event, reset)
  const identity = ctx => JSON.stringify([ctx.sessionManager.getSessionId(), ctx.cwd, ctx.agent?.id])
  async function invoke(tool, args, ctx, signal) {
    const key = identity(ctx)
    if (!ctx.sessionManager.getSessionId()) throw Error(t('mcp.project'))
    if (binding?.key !== key) binding = { key, connection: randomUUID() }
    const session = binding
    session.root ??= (await run(ctx.cwd, { op: 'resolveProject', lang })).root
    if (signal?.aborted || session !== binding || key !== identity(ctx)) throw Error(t('mcp.project'))
    const result = await run(session.root, {
      op: 'mcp', tool, lang, client: 'omp', expectedRoot: session.root, args,
      allowWrite, connection: session.connection,
    })
    return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!result.conflicts?.length }
  }
  api.on('session_start', () => {
    reset()
    if (ready || api.getAllTools?.().some(tool =>
      ownTool(tool.name) || ownTool(tool.mcpToolName) || tool.mcpServerName === 'diffreplay'
    )) return
    for (const item of tools(t, allowWrite)) {
      api.registerTool({
        name: item.name, label: item.name, description: item.description,
        parameters: api.typebox.Type.Unsafe(item.inputSchema),
        approval: item.annotations.destructiveHint ? { tier: 'write', override: true } : 'read',
        execute: (_id, args, signal, _update, ctx) => invoke(item.name.slice('diffreplay_'.length), args, ctx, signal),
      })
    }
    ready = true
  })
  // OMP 19 尚未触发 resources_discover。仅显式使用命令时展开完整 Skill。
  if (skillsEnabled) api.registerCommand?.('diffreplay', {
    description: t('mcp.skill'),
    async handler(args, ctx) {
      if (!args.trim()) return ctx.ui.notify(t('mcp.skill'), 'info')
      requested = { key: identity(ctx), args }
      try {
        await api.sendUserMessage(args)
      } catch (error) {
        requested = undefined
        throw error
      }
    },
  })
  return {
    reset,
    instructions(event, ctx) {
      if (!skillsEnabled || !Array.isArray(event.systemPrompt)) return
      const explicit = requested?.key === identity(ctx) && requested.args === event.prompt
      requested = undefined
      if (!explicit && (!ready || ctx.skills?.some(item => item.name === 'diffreplay'))) return
      const hint = explicit ? skill : 'Diff Replay: ' + t('mcp.skill') + ' — ' + JSON.stringify(skillPath)
      if (!event.systemPrompt.includes(hint)) return { systemPrompt: [...event.systemPrompt, hint] }
    },
  }
}

// Pi fork headers contain a session file, OMP may use just the session ID.
function parentOf(ctx) {
  const parent = ctx.sessionManager.getHeader()?.parentSession
  if (parent) {
    const stem = basename(parent, '.jsonl')
    return stem.match(/_([\da-f-]{36})$/i)?.[1] ?? stem
  }
  return ctx.agent?.parentId
}

function pathsFor({ toolName, input, details, isError }, omp) {
  if (isError || details?.touchesNoFiles) return []
  const files = new Set()
  const add = path => {
    if (typeof path === 'string' && path && !/^\w+:\/\//.test(path)) files.add(path)
  }
  const record = (name, args, data) => {
    if (name === 'write') add(data?.resolvedPath ?? args?.path)
    if (name !== 'edit') return
    if (!omp) return add(args?.path)
    for (const file of data?.editedPaths ?? []) add(file)
    for (const item of data?.perFileResults ?? [data]) {
      if (item?.error) continue
      add(item?.path)
      add(item?.sourcePath)
      add(item?.move)
    }
    if (!data?.perFileResults && !data?.path) add(args?.path)
  }
  record(toolName, input, details)
  // OMP file-change cards are observations by the shell/eval sandbox. A
  // successful bare command, path listed in text or mtime is not such evidence.
  if (omp && ['bash', 'eval', 'python'].includes(toolName)) {
    for (const card of details?.changes ?? []) {
      if (card.mode === 'execute' && card.exitCode === 0) record(card.tool, card.args, card.inner)
    }
  }
  return [...files]
}

// Pi, OMP and Prime share these public content blocks. Never serialize a
// message wholesale: it can also contain reasoning, signatures or media bytes.
function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return undefined
  return content.filter(b => b.type === 'text' && !b.hidden).map(b => b.text).join('\n')
}

function toolKey(id) {
  return 'tool:' + (id.length <= 507 ? id : createHash('sha256').update(id).digest('hex'))
}

export function stepsFor(root, turnId, family, onlyTurns = false) {
  const calls = new Map()
  const paths = new Set()
  const capture = process.env.DIFFREPLAY_SAMPLES !== '0'
  let assistantStarted, response = 0, sequence = 0

  function disableSteps() {
    onlyTurns = true
    for (const [key, call] of calls) {
      if (!call.finished) calls.set(key, { name: call.name, path: call.args?.path })
    }
  }
  function enabled() {
    if (!onlyTurns && turnOnly()) disableSteps()
    return !onlyTurns
  }
  async function record(fields) {
    const result = await run(root, { op: 'recordStep', turnId, ...fields })
    if (result?.turnOnly) disableSteps()
  }

  async function message(message, phase, at) {
    if (!enabled()) return
    const { role, stopReason } = message
    if (role === 'assistant' && phase === 'start') {
      assistantStarted = at
      return
    }
    if (role !== 'user' && role !== 'assistant') return
    const started = role === 'assistant' ? assistantStarted ?? at : at
    if (role === 'assistant') assistantStarted = undefined
    const text = textOf(message.content)
    if (!text || message.hidden) return
    const status = stopReason === 'aborted' ? 'canceled' : stopReason === 'error' ? 'failed' : 'completed'
    const key = role === 'user' ? 'user' : 'assistant:' + (++response)
    await record({ key, phase: 'point', kind: role, name: role, status, text, started, ended: at })
  }

  async function tool(event, phase, at) {
    // A normal invocation emits both execution_start/end and tool_call/result.
    // The former covers denied tools, the latter supplies file evidence.
    const detailed = enabled()
    const key = toolKey(sequence + ':' + (event.toolCallId || randomUUID()))
    const prior = calls.get(key)
    if (prior?.finished || (phase === 'start' && prior)) return
    const name = event.toolName ?? prior?.name
    if (!name) return
    if (!detailed) {
      const path = name === 'edit' || name === 'write'
        ? event.input?.path ?? event.args?.path ?? prior?.path : undefined
      if (phase === 'start') {
        calls.set(key, { name, path })
      } else {
        const details = family === 'omp' ? event.details ?? event.result?.details : undefined
        for (const file of pathsFor({ toolName: name, input: { path }, details, isError: event.isError }, family === 'omp')) {
          paths.add(file)
        }
        calls.set(key, { finished: true })
      }
      return
    }
    // 历史工具的参数、输出可能包含旧文件正文和一次性令牌，只记录调用状态。
    const history = ownTool(name)
    const args = history ? undefined : event.input ?? event.args ?? prior?.args
    const kind = ['task', 'subagent', 'agent', 'spawn_agent'].includes(name) ? 'subagent' : 'tool'
    const command = typeof args?.command === 'string' ? args.command :
      ['eval', 'python', 'python_repl'].includes(name) && typeof args?.code === 'string' ? args.code : undefined
    const parentKey = event.parentToolCallId ? toolKey(sequence + ':' + event.parentToolCallId) : prior?.parentKey
    const fields = { key, name, phase, kind, args, parentKey, command, capture }
    if (phase === 'start') {
      await record({ ...fields, started: at })
      calls.set(key, onlyTurns ? { name, path: args?.path } : fields)
      return
    }
    const details = event.details ?? event.result?.details
    const content = event.content ?? event.result?.content ?? event.result
    const result = history ? undefined : event.structuredContent ?? event.result?.structuredContent ?? textOf(content)
    const exitCode = ['bash', 'powershell', 'shell'].includes(name)
      ? result?.exit_code ?? result?.exitCode ?? details?.exitCode : undefined
    const status = details?.cancelled ? 'canceled' : event.isError || exitCode ? 'failed' : 'completed'
    const written = pathsFor({ ...event, toolName: name, input: args, details }, family === 'omp')
    const artifacts = result?.full_output_path ? [...written, result.full_output_path] : written
    await record({ ...fields, status, result, paths: written, artifacts, exitCode, ended: at })
    calls.set(key, { finished: true })
  }
  // Some providers reuse call IDs on the next model request in a user turn.
  return { message, tool, paths, nextRequest() { sequence++ } }
}

export function register(api, family) {
  if (process.env.DIFFREPLAY_HOST_CAPTURE === '1') return
  const omp = family === 'omp'
  const platform = process.env.DIFFREPLAY_PLATFORM || family
  const backend = process.env.DIFFREPLAY_BACKEND || family
  let agentTools
  if (platform !== 'paseo' && platform !== 'orca') {
    const skillsEnabled = !process.argv.some(arg => arg === '--no-skills' || arg === '-ns')
    if (skillsEnabled) {
      api.on('resources_discover', () => ({ skillPaths: [skillPath] }))
    }
    const allowWrite = process.env.DIFFREPLAY_MCP_WRITE === '1'
    if (omp) agentTools = registerOmp(api, allowWrite, skillsEnabled)
    else registerPi(api, allowWrite)
  }
  let current
  let tail = Promise.resolve()

  // A factory is bound to one session runtime. Serialize asynchronous, possibly
  // parallel tool results, including during OMP's in-process session changes.
  function on(name, handler) {
    api.on(name, (event, ctx) => {
      const session = ctx.sessionManager.getSessionId()
      const root = ctx.cwd
      const parent = parentOf(ctx)
      const agent = ctx.agent?.kind === 'sub' ? session : process.env.DIFFREPLAY_AGENT || session
      const leaf = ctx.sessionManager.getLeafId()
      const identity = { session, root, parent, agent, leaf, time: Date.now() }
      tail = tail.then(() => handler(event, ctx, identity))
        .catch(error => console.warn('[Diff Replay]', error.message))
      return tail
    })
  }

  async function begin({ root, session, agent, parent, leaf }) {
    if (current?.session === session) return
    if (current) await finish('interrupted')
    const turn = await run(root, { op: 'begin', backend, session, platform, agent, parent, turn: randomUUID() })
    current = { root, session, id: turn.id, leaf, user: false, status: 'completed',
      steps: stepsFor(root, turn.id, family, turn.turnOnly) }
  }

  // The user entry isn't persisted until after message_end notifications. Read
  // its native key once it exists; don't reuse an older user entry on retries.
  function identify(ctx) {
    if (!current?.user || current.turn) return
    const manager = ctx.sessionManager
    let entry = manager.getLeafEntry()
    while (entry && entry.id !== current.leaf) {
      if (entry.type === 'message' && entry.message.role === 'user') {
        current.turn = entry.id
        return
      }
      entry = entry.parentId && manager.getEntry(entry.parentId)
    }
  }

  async function finish(status) {
    if (!current) return
    await run(current.root, { op: 'end', id: current.id, status, turn: current.turn, paths: [...current.steps.paths] })
    current = undefined
  }

  on('before_agent_start', async (event, ctx, identity) => {
    await begin(identity)
    return agentTools?.instructions(event, ctx)
  })
  on('agent_start', (_, ctx, identity) => begin(identity))
  on('turn_start', () => current?.steps.nextRequest())
  on('message_start', async ({ message }, ctx, identity) => {
    if (message.role !== 'user') {
      identify(ctx)
      if (message.role === 'assistant') await current?.steps.message(message, 'start', identity.time)
      return
    }
    if (current?.user) {
      identify(ctx)
      await finish(current.status)
    }
    await begin(identity)
    current.user = true
    await current.steps.message(message, 'start', identity.time)
  })
  on('message_end', async ({ message }, ctx, identity) => {
    if (message.role === 'assistant') await current?.steps.message(message, 'finish', identity.time)
  })
  for (const hook of ['tool_execution_start', 'tool_call', 'tool_result', 'tool_execution_end']) {
    on(hook, async (event, ctx, identity) => {
      if (!current) return
      identify(ctx)
      const phase = hook === 'tool_call' || hook === 'tool_execution_start' ? 'start' : 'finish'
      await current.steps.tool(event, phase, identity.time)
    })
  }
  on('agent_end', async (event, ctx) => {
    if (!current) return
    identify(ctx)
    const last = event.messages.findLast(m => m.role === 'assistant')
    current.status = last?.stopReason === 'aborted' ? 'canceled' :
      last?.stopReason === 'error' ? 'failed' : 'completed'
    if (omp && !event.willContinue) await finish(current.status)
  })
  // Pi may retry or continue after agent_end. OMP instead flags willContinue.
  if (!omp) on('agent_settled', event => finish(event.aborted ? 'canceled' : current?.status))
  on('session_shutdown', () => {
    agentTools?.reset()
    return finish('interrupted')
  })
}
