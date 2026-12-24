// Test inventory, never a runtime allowlist. See docs/orca.md for upstream sources.
// src/shared/agent-launch/catalog/tui-agent.ts @ d48cde15
export const terminals = [
  'claude', 'claude-agent-teams', 'codebuddy', 'openclaude', 'codex', 'autohand',
  'opencode', 'opencode2', 'mimo-code', 'minimax-code', 'pi', 'omp', 'qoder', 'qoder-cn',
  'gemini', 'antigravity', 'aider', 'goose', 'amp', 'kilo', 'kiro', 'crush', 'aug', 'cline',
  'codebuff', 'freebuff', 'command-code', 'continue', 'cursor', 'droid', 'kimi', 'mistral-vibe',
  'qwen-code', 'rovo', 'hermes', 'openclaw', 'copilot', 'grok', 'devin', 'ante', 'trae',
  'muse', 'zcode', 'prime-agent', 'dsh', 'reasonix', 'jcode'
]

// structured-agent-runtime-metadata.ts: three direct transports plus 23 ACP.
export const structured = [
  'pi', 'codex', 'claude',
  'grok', 'opencode', 'opencode2', 'omp', 'antigravity', 'copilot', 'kimi', 'cursor', 'hermes',
  'kiro', 'goose', 'aug', 'kilo', 'mimo-code', 'gemini', 'droid', 'qwen-code', 'cline', 'devin',
  'codebuddy', 'muse', 'dsh', 'qoder-cn'
]
