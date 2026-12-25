import { readFileSync, writeFileSync } from 'node:fs'
import { t } from './worker-i18n.mjs'

// Orca accepts only plain strings here, not locale maps. Generate those
// strings at build time while keeping the rest of the manifest authoritative.
function both(key, separator = ' / ') {
  return [...new Set(['en', 'zh'].map(lang => t(lang, key)))].join(separator)
}

export function writeOrcaManifest() {
  const path = new URL('./orca-plugin.json', import.meta.url)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  const previous = JSON.stringify(manifest)
  const { panels, commands, settings } = manifest.contributes
  manifest.name = both('manifest.name')
  manifest.description = both('manifest.description', ' ')
  panels.find(item => item.id === 'review').title = manifest.name
  commands.find(item => item.id === 'source-control').title =
    manifest.name + ' · ' + both('manifest.sourceControl')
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
