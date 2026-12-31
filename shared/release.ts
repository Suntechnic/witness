import { readFileSync } from 'node:fs'
import pkg from '../package.json' with { type: 'json' }

function releaseCommit(): string | null {
  const configured = process.env.WITNESS_COMMIT || undefined
  let commit = configured
  if (commit === undefined) {
    try {
      commit = readFileSync(new URL('../release-commit', import.meta.url), 'utf8').trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return null
    }
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('invalid_release_commit')
  return commit
}

export const release = { version: pkg.version, commit: releaseCommit() }
