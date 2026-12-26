import { readFileSync, writeFileSync } from 'node:fs'
import { t } from './worker-i18n.mjs'

// Orca accepts only plain strings here, not locale maps. Generate those
// strings at build time while keeping the rest of the manifest authoritative.
function both(key, separator = ' / ') {
  return [...new Set(['en', 'zh'].map(lang => t(lang, key)))].join(separator)
}

export function writeOrcaManifest(revision) {
  if (!/^[a-f0-9]{16}$/.test(revision)) throw new Error('Invalid companion revision')
  const path = new URL('./orca-plugin.json', import.meta.url)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  const previous = JSON.stringify(manifest)
  const { panels, settings } = manifest.contributes
  manifest.name = both('manifest.name')
  manifest.description = both('manifest.description', ' ')
  // Orca 不解析插件目录占位符，且后台进程未必继承 Agent 的自定义历史目录。
  const launch = [
    'case "$DIFFREPLAY_HOME" in /*|"") ;; *) exit 1 ;; esac;',
    'case "$HOME" in /*) ;; *) exit 1 ;; esac;',
    `dir=companions/${revision};`,
    'base=$DIFFREPLAY_HOME;',
    'if [ -z "$base" ] || [ ! -f "$base/$dir/mcp.mjs" ]; then base=$HOME/.diffreplay; fi;',
    'sourceDir=$(cd -P "$base/$dir" && pwd -P) || exit 1;',
    'case "$sourceDir/" in "$HOME/.diffreplay/"*) ;; "$(pwd -P)/"*) exit 1 ;; esac;',
    'for file in mcp.mjs bridge.mjs; do [ -f "$sourceDir/$file" ] && [ ! -L "$sourceDir/$file" ] || exit 1; done;',
    'exec node "$sourceDir/mcp.mjs"'
  ].join(' ')
  manifest.contributes.mcpServers = [
    { name: 'diffreplay', command: '/bin/sh', args: ['-c', launch] }
  ]
  panels.find(item => item.id === 'review').title = manifest.name
  for (const item of settings) {
    item.title = both('manifest.' + item.key + '.title')
    item.description = both('manifest.' + item.key + '.description', ' ')
  }
  if (JSON.stringify(manifest) !== previous) {
    writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n')
  }

  // The community directory looks at the repository root. Keep the same
  // worker, panel and images as the standalone folder and ZIP install.
  const atRoot = name => 'plugins/orca/' + name
  manifest.main = atRoot(manifest.main)
  manifest.icon = atRoot(manifest.icon)
  for (const panel of panels) panel.entry = atRoot(panel.entry)
  for (const image of [manifest.cover, ...manifest.screenshots]) image.path = atRoot(image.path)
  writeFileSync(new URL('../../orca-plugin.json', import.meta.url), JSON.stringify(manifest, null, 2) + '\n')
}
