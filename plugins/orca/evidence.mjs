import { resolve, relative, isAbsolute, sep } from 'node:path'

export function within(root, path) {
  if (!path || typeof path !== 'string' || path.includes('\0') ||
      /^(?:~|[a-z][a-z+.-]*:|\\\\)/i.test(path)) return []
  const rel = relative(root, resolve(root, path))
  // Send relative paths so /var and its canonical macOS path both work.
  return !rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) ? [] : [rel]
}

const writing = new Set([
  'edit', 'multiedit', 'write', 'notebookedit', 'str_replace', 'edit_file', 'write_file',
  'write_to_file', 'create_file', 'delete_file', 'replace', 'replace_file_content',
  'multi_replace_file_content', 'replace_string_in_file', 'insert_edit_into_file',
  'fs_write', 'fswrite', 'apply_patch', 'patch'
])

export function sampleTool(name) {
  const tool = name.toLowerCase()
  return writing.has(tool) || /^(bash|shell|shell_command|run_shell_command|exec_command|run_command|terminal|execute|execute_bash|codemode)$/.test(tool)
}

function fileOf(data) {
  return data?.file_path ?? data?.filePath ?? data?.path ?? data?.Path ??
    data?.target_file ?? data?.TargetFile ?? data?.notebook_path ?? data?.editPatch?.filePath
}

// Tool names and payloads follow Orca's native-chat-edit-normalize and
// agent-tool-call-reader. Never parse paths from arbitrary shell commands.
export function mutationPaths(root, { agent, tool, input, output }) {
  const kind = tool.toLowerCase()
  if (!writing.has(kind) || !output || output.error || output.error_message ||
      output.is_error || output.success === false || output.isError || output.failed ||
      output.ok === false || (output.exitCode != null && output.exitCode !== 0) ||
      (output.exit_code != null && output.exit_code !== 0) ||
      (output.status && !/^(success|succeeded|completed|ok)$/i.test(output.status))) return []

  const success = output.success === true || output.ok === true || !!output.status
  if (kind === 'apply_patch' || kind === 'patch') {
    const patch = typeof input === 'string' ? input : input?.patch ?? input?.input
    if (typeof patch !== 'string' || !patch.startsWith('*** Begin Patch') ||
        !patch.trimEnd().endsWith('*** End Patch')) return []
    const declared = new Set([...patch.matchAll(/^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)]
      .flatMap(m => within(root,m[1])))
    const text = typeof output === 'string' ? output : output.output
    const reported = typeof text === 'string' && /(?:^|\nOutput:\n)Success\. Updated the following files:\r?\n/.test(text)
      ? [...text.matchAll(/^[AMD] (.+)$/gm)].flatMap(m => within(root,m[1]))
      : []
    // Reject text which merely quoted a patch or included unrelated paths.
    if (reported.length) return [...new Set(reported.filter(p => declared.has(p)))]
    if (success) return [...declared]
    return []
  }
  const source = fileOf(input)
  const target = fileOf(output)
  // agy's normalized PostToolUse may contain only the result string. A
  // failure may also be a plain string; never accept arbitrary output.
  if (/^(antigravity|agy)$/i.test(agent) && typeof output === 'string' &&
      /^\s*(?:ok|success|succeeded)\.?\s*$/i.test(output)) return within(root,source)
  if (target && source && (typeof target !== 'string' || typeof source !== 'string' ||
      resolve(root,target) !== resolve(root,source))) return []
  if (target) return within(root,target)
  const created = typeof output === 'string' && /^File created successfully at:\s*(.+)$/.exec(output)
  if (created && typeof source === 'string' && resolve(root,created[1]) === resolve(root,source)) {
    return within(root,source)
  }
  return success ? within(root,source) : []
}
