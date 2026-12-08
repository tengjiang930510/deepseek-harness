/** Register checkout bundles before GUI and explicitly declared custom profiles launch. */
import { requireProductBuild } from './product-config.ts'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import { parseDshArgs } from '../apps/cli/src/args.ts'
import { discoverCustomPlugins, registerSourceProfilePlugins } from './custom-plugins.ts'

const root = resolve(import.meta.dirname, '..')
const invocation = parseDshArgs(process.argv.slice(2), getDshRuntimeVersion())
const selected = invocation.mode === 'profile' ? invocation.profile : undefined
if (selected !== undefined && (selected === 'web'
  || discoverCustomPlugins(root).some(plugin => plugin.profiles?.includes(selected)))) {
  if (selected === 'web') requireProductBuild(root, 'apps/web/dist/product')
  await registerSourceProfilePlugins(root, selected)
}

if (selected === 'openai') {
  const startupFile = resolve(root, 'tsy-custom-plugins/t4y-openai-service/src/profile-preparation.ts')
  // Custom bundle source is checked by its own TypeScript program.
  const { clearLocalModelOverrides }: {
    clearLocalModelOverrides(): Promise<string | undefined>
  } = await import(pathToFileURL(startupFile).href)
  const backup = await clearLocalModelOverrides()
  if (backup !== undefined) console.log(`dsh openai: cleared local models override; backup: ${backup}`)
}
