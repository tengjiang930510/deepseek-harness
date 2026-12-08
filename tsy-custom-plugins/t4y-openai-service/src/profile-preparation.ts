/** Source-startup cleanup of local model overrides; other profile settings remain user-owned. */
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDocument, isMap, isSeq, isScalar } from 'yaml'
import type { YAMLSeq } from 'yaml'
import { resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const options = { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (source: string) => source }] }

/**
 * Remove literal openai-server models while retaining other YAML values, comments and expression tags.
 * @param content - Local profile patch, never the project bundle.
 * @returns Updated YAML, or the original bytes when no model override exists.
 * @throws On invalid YAML, dynamic config, or aliases invalidated by removal; nothing has been written.
 */
export function stripLocalModels(content: string): string {
  const document = parseDocument(content, options)
  if (document.errors.length > 0 || !isSeq(document.contents)) throw new Error('OpenAI local profile must be a valid YAML patch list before model cleanup.')
  let changed = false
  const visit = (entries: YAMLSeq): void => {
    for (const entry of entries.items) {
      if (!isMap(entry)) continue
      const id: unknown = entry.get('id', true)
      if (isScalar(id) && id.value === 'openai-server') {
        const config = entry.get('config', true)
        if (config !== undefined && !isMap(config)) throw new Error('Cannot clean models from a dynamic openai-server config; use a literal mapping.')
        if (isMap(config) && config.has('models')) { config.delete('models'); changed = true }
      }
      const insert = entry.get('insert', true)
      if (isSeq(insert)) visit(insert)
      const group: unknown = entry.get('group', true)
      const children = entry.get('config', true)
      if (isScalar(group) && group.value === true && isSeq(children)) visit(children)
    }
  }
  visit(document.contents)
  if (!changed) return content
  let result: string
  try { result = document.toString(); parseDocument(result, options).toJS() }
  catch (error) { throw new Error('Removing local models would invalidate YAML aliases; profile was not changed.') }
  return result
}

/**
 * Back up and remove local model overrides before the source OpenAI profile is composed.
 * @param profileDir - OpenAI profile directory; omission selects the current Harness home's openai profile.
 * @returns Backup location when modified, or undefined for a missing/already-clean profile.
 */
export async function clearLocalModelOverrides(profileDir = resolveProfileDir('openai')): Promise<string | undefined> {
  const path = join(profileDir, 'cordis.patch.yml')
  let present: string
  try { present = await readFile(path, 'utf8') }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  if (stripLocalModels(present) === present) return undefined
  return await withFileLock(path, async () => {
    const before = await readFile(path, 'utf8')
    const after = stripLocalModels(before)
    if (after === before) return undefined
    const backup = join(profileDir, `cordis.patch.yml.before-project-models-${randomUUID()}`)
    await writeFile(backup, before, { mode: 0o600, flag: 'wx' })
    await writeFileAtomic(path, after, { mode: 0o600 })
    return backup
  })
}
