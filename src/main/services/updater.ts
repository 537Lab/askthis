import { net } from 'electron'
import { GITHUB_URL, RELEASES_URL } from '@shared/constants'
import type { UpdateCheckResult } from '@shared/types'

export type { UpdateCheckResult }

function parseVersion(version: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version)
  if (!match) throw new Error('Invalid semantic version')
  const core = match.slice(1, 4)
  const pre = match[4]?.split('.') ?? []
  if ([...core, ...pre].some(id => /^0\d+$/.test(id))) throw new Error('Invalid leading zero')
  return { core, pre }
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const left = parseVersion(a)
  const right = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return BigInt(left.core[i]) < BigInt(right.core[i]) ? -1 : 1
  }
  const x = left.pre
  const y = right.pre
  if (!x.length && y.length) return 1
  if (!y.length && x.length) return -1
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    const nx = /^\d+$/.test(x[i])
    const ny = /^\d+$/.test(y[i])
    if (nx !== ny) return nx ? -1 : 1
    const less = nx ? BigInt(x[i]) < BigInt(y[i]) : x[i] < y[i]
    return less ? -1 : 1
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1
}

export async function checkLatestRelease(
  currentVersion: string,
  fetchImpl: typeof net.fetch = net.fetch.bind(net)
): Promise<UpdateCheckResult> {
  try {
    const response = await fetchImpl('https://api.github.com/repos/537Lab/askthis/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `AskThis/${currentVersion}` },
      signal: AbortSignal.timeout(10_000),
      credentials: 'omit'
    })
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`)
    const release = await response.json() as Record<string, unknown>
    if (typeof release?.tag_name !== 'string') throw new Error('Missing release tag')
    const newer = compareSemver(release.tag_name, currentVersion) > 0
    const url = release.html_url
    const prefix = GITHUB_URL + '/'
    const validUrl = typeof url === 'string' && url.startsWith(prefix) && new URL(url).href.startsWith(prefix)
    return {
      ok: true,
      status: newer ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion: release.tag_name.replace(/^v/, ''),
      releaseUrl: validUrl ? url : RELEASES_URL,
      releaseName: typeof release.name === 'string' ? release.name : undefined,
      publishedAt: typeof release.published_at === 'string' ? release.published_at : undefined
    }
  } catch (error) {
    return { ok: false, status: 'error', currentVersion, error: error instanceof Error ? error.message : String(error) }
  }
}
