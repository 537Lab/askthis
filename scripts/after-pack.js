// electron-builder afterPack hook: sign the macOS app with the entitlements
// Electron needs (JIT, unsigned executable memory, library validation).
// Defaults to ad-hoc (`-`) for unsigned CI/open-source builds; set
// ASKTHIS_SIGN_IDENTITY (e.g. a local self-signed Code Signing cert) to keep a
// stable Designated Requirement across local rebuilds so macOS TCC preserves
// Accessibility permission.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

const DEFAULT_LOCAL_IDENTITY = 'AskThis Local Sign'

function resolveSignIdentity() {
  const explicit = (process.env.ASKTHIS_SIGN_IDENTITY || '').trim()
  if (explicit) return explicit
  if (process.env.CI) return '-'
  try {
    const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    if (out.includes(`"${DEFAULT_LOCAL_IDENTITY}"`)) return DEFAULT_LOCAL_IDENTITY
  } catch {
    // Keychain lookup unavailable — fall back to ad-hoc signing.
  }
  return '-'
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appName = context.packager.appInfo.productFilename
  const appPath = path.join(context.appOutDir, `${appName}.app`)
  const entitlements = path.join(
    context.packager.info.projectDir,
    'node_modules/app-builder-lib/templates/entitlements.mac.plist'
  )
  const identity = resolveSignIdentity()
  const label = identity === '-' ? 'ad-hoc signing' : `signing (${identity})`
  console.log(`[afterPack] ${label} ${appPath}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', identity, '--entitlements', entitlements, appPath], {
    stdio: 'inherit'
  })
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=1', appPath], {
    stdio: 'inherit'
  })
}
