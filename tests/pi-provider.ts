// Test-only deterministic responses, served in-process by Pi's own model API.
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'

export default function model(pi) {
  const fixture = fauxProvider()
  fixture.setResponses(process.env.DIFFREPLAY_TEST_HISTORY ? [
    fauxAssistantMessage(fauxToolCall('mcp__diffreplay__diffreplay_search', { file: 'example.ts' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('Finished.'),
  ] : [
    fauxAssistantMessage(fauxToolCall('bash', { command: "printf 'shell\\n' > shell.txt" }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxToolCall('write', { path: 'written.txt', content: 'written\n' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('Finished.'),
  ])
  pi.registerProvider(fixture.provider)
}
