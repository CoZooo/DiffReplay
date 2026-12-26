import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { once } from 'node:events'

// An isolated OpenAI-compatible streaming provider. Only the model is simulated;
// file writes and shell processes go through the actual OpenCode tool runtime.
export async function model(dir, { plugin = true, respond } = {}) {
  const calls = [
    ['shell', { command: "printf 'from shell\\n' > shell.txt" }],
    ['write', { path: 'written.txt', content: 'from write\n' }],
  ]
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    let input = ''
    for await (const data of req) input += data
    const { tools, messages } = JSON.parse(input)
    const number = messages.filter(m => m.role === 'tool').length
    const call = respond ? respond({tools,messages,number}) : tools?.length && calls[number]
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, finish_reason = null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    if (call) {
      const [name, args] = call
      send({ role: 'assistant', tool_calls: [{
        id: 'call_' + number, index: 0, type: 'function', function: { name, arguments: JSON.stringify(args) },
      }] })
      send({}, 'tool_calls')
    } else {
      send({ role: 'assistant', content: 'Done.' })
      send({}, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const config = {
    model: 'fixture/local', update: 'disable',
    plugins: plugin ? [fileURLToPath(new URL('../plugins/opencode/', import.meta.url))] : [],
    providers: {
      fixture: {
        name: 'Fixture', package: 'aisdk:@ai-sdk/openai-compatible',
        settings: { apiKey: 'offline', baseURL: 'http://127.0.0.1:' + server.address().port + '/v1' },
        models: { local: { name: 'Local', capabilities: { tools: true, input: ['text'], output: ['text'] },
          cost: { input: 0, output: 0 }, limit: { context: 100000, output: 4096 } } },
      },
    },
  }
  await mkdir(join(dir, 'config'), { recursive: true })
  await writeFile(join(dir, 'config', 'opencode.json'), JSON.stringify(config))
  await writeFile(join(dir, 'models.json'), '{}')
  return {
    close() { server.close() },
    env: {
      PATH: process.env.PATH, SHELL: '/bin/sh',
      OPENCODE_CONFIG_DIR: join(dir, 'config'), OPENCODE_DB: join(dir, 'opencode.db'),
      OPENCODE_TEST_HOME: dir, OPENCODE_MODELS_PATH: join(dir, 'models.json'),
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_FILEWATCHER: 'true', OPENCODE_FLAGS: '-full_codemode',
      XDG_CACHE_HOME: join(dir, 'cache'), XDG_CONFIG_HOME: join(dir, 'xdg-config'),
      XDG_DATA_HOME: join(dir, 'data'), XDG_STATE_HOME: join(dir, 'state'),
      DIFFREPLAY_HOME: join(dir, 'vault'),
    },
  }
}
