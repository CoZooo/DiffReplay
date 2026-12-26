import { AssistantMessageEventStream } from '@oh-my-pi/pi-ai'

// OMP's supported custom transport, with no HTTP or credentials.
export default function provider(api) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  api.registerProvider('diff-fixture', {
    api: 'diff-fixture-chat', baseUrl: 'https://fixture.invalid', apiKey: 'unused',
    models: [{ id: 'local', name: 'Local', input: ['text'], reasoning: false, cost,
      contextWindow: 128000, maxTokens: 8192 }],
    streamSimple(model, context) {
      const stream = new AssistantMessageEventStream()
      const first = !context.messages.some(m => m.role === 'toolResult')
      if (first && process.env.DIFFREPLAY_TEST_HISTORY && !JSON.stringify(context.systemPrompt).includes('diffreplay/SKILL.md')) {
        throw Error('Diff Replay skill is missing')
      }
      const stopReason = first ? 'toolUse' : 'stop'
      const tool = process.env.DIFFREPLAY_TEST_HISTORY
        ? { name: 'diffreplay_search', arguments: { file: 'example.ts' } }
        : { name: 'write', arguments: { path: 'written.txt', content: 'written\n' } }
      const content = first ? [{ type: 'toolCall', id: 'file', ...tool }] : [{ type: 'text', text: 'Done' }]
      const message = { role: 'assistant', content, model: model.id, provider: model.provider, api: model.api,
        stopReason, usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } }, timestamp: Date.now() }
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: message })
        const entry = { contentIndex: 0, partial: message }
        if (first) {
          stream.push({ type: 'toolcall_start', ...entry })
          stream.push({ type: 'toolcall_delta', ...entry, delta: JSON.stringify(content[0].arguments) })
          stream.push({ type: 'toolcall_end', ...entry, toolCall: content[0] })
        } else {
          stream.push({ type: 'text_start', ...entry })
          stream.push({ type: 'text_delta', ...entry, delta: 'Done' })
          stream.push({ type: 'text_end', ...entry, content: 'Done' })
        }
        stream.push({ type: 'done', reason: stopReason, message })
      })
      return stream
    },
  })
}
