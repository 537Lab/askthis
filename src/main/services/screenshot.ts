import { nativeImage, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_IMAGE_BASE64, MAX_IMAGE_EDGE } from '@shared/images'
import type { ImageAttachment, ScreenshotPayload } from '@shared/types'

/** Long enough to pick an area at leisure; a stuck tool must still give the card back. */
const CAPTURE_TIMEOUT_MS = 120_000

/**
 * Let the user drag out an area with the macOS screenshot tool.
 * Resolves to null when they cancel. The temporary file never outlives the call.
 */
export async function captureScreenshot(): Promise<ScreenshotPayload | null> {
  // mkdtemp creates a directory only this user can read.
  const dir = await mkdtemp(join(tmpdir(), 'askthis-shot-'))
  try {
    const file = join(dir, 'capture.png')
    await runScreencapture(file)
    // Without Screen Recording access macOS returns just the wallpaper, or nothing.
    if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') return { error: 'SCREENSHOT_PERMISSION' }
    const png = await readFile(file).catch(() => null)
    if (!png?.length) return null
    const image = toAttachment(png)
    return image ? { image } : { error: 'SCREENSHOT_FAILED' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Cancelling also exits non-zero, so only the presence of the file tells the outcome. */
function runScreencapture(file: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('/usr/sbin/screencapture', ['-i', '-x', file], { timeout: CAPTURE_TIMEOUT_MS }, () => resolve())
  })
}

/** Retina captures are far larger than models read, so scale the long edge down. */
function toAttachment(png: Buffer): ImageAttachment | null {
  let image = nativeImage.createFromBuffer(png)
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  const oversized = Math.max(width, height) > MAX_IMAGE_EDGE
  if (oversized) {
    image = image.resize({ ...(width >= height ? { width: MAX_IMAGE_EDGE } : { height: MAX_IMAGE_EDGE }), quality: 'best' })
  }
  const data = (oversized ? image.toPNG() : png).toString('base64')
  if (data.length <= MAX_IMAGE_BASE64) return { mime: 'image/png', data }
  const jpeg = image.toJPEG(85).toString('base64')
  return jpeg.length <= MAX_IMAGE_BASE64 ? { mime: 'image/jpeg', data: jpeg } : null
}
