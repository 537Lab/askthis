import { clipboard, nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_IMAGE_BASE64, MAX_IMAGE_EDGE } from '@shared/images'
import type { ImageAttachment, ScreenshotPayload } from '@shared/types'

/** Long enough to pick an area at leisure; a stuck tool must still give the card back. */
const CAPTURE_TIMEOUT_MS = 120_000

const PERMISSION_ERROR_RE = /could not create image|not permitted|permission|denied/i

/**
 * Let the user drag out an area with the macOS screenshot tool.
 * Resolves to null when they cancel. The temporary file never outlives the call.
 */
export async function captureScreenshot(): Promise<ScreenshotPayload | null> {
  // mkdtemp creates a directory only this user can read.
  const dir = await mkdtemp(join(tmpdir(), 'askthis-shot-'))
  try {
    const file = join(dir, 'capture.png')
    const { stderr } = await runScreencapture(file)
    // Read the captured file first: on macOS interactive `screencapture -i` runs
    // through Apple's system UI and succeeds even when an unsigned/dev build reports
    // Screen Recording as denied, while cancelling with Esc simply writes no file.
    const png = await readFile(file).catch(() => null)
    if (png?.length) {
      const image = nativeImageToAttachment(nativeImage.createFromBuffer(png), png)
      return image ? { image } : { error: 'SCREENSHOT_FAILED' }
    }
    if (PERMISSION_ERROR_RE.test(stderr)) return { error: 'SCREENSHOT_PERMISSION' }
    return null
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Decode a local image file via Electron's native decoder (covers PNG/JPEG/WebP/GIF/TIFF/HEIC). */
export async function imageFromFile(filePath: string): Promise<ImageAttachment | null> {
  let image = nativeImage.createFromPath(filePath)
  if (image.isEmpty()) {
    const raw = await readFile(filePath).catch(() => null)
    if (!raw?.length) return null
    image = nativeImage.createFromBuffer(raw)
  }
  return nativeImageToAttachment(image)
}

/** Read a native image directly from the OS clipboard (handles PNG/JPEG/TIFF/WebP). */
export async function imageFromClipboard(): Promise<ImageAttachment | null> {
  try {
    const items = await clipboard.read()
    for (const item of items) {
      for (const type of item.types) {
        if (!type.startsWith('image/')) continue
        const blob = await item.getType(type)
        if (!('arrayBuffer' in blob)) continue
        const buf = Buffer.from(await blob.arrayBuffer())
        if (!buf.length) continue
        const image = nativeImageToAttachment(
          nativeImage.createFromBuffer(buf),
          type === 'image/png' ? buf : undefined
        )
        if (image) return image
      }
    }
  } catch {
    return null
  }
  return null
}

/** Cancelling also exits non-zero, so stderr + file presence determine the outcome. */
function runScreencapture(file: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile('/usr/sbin/screencapture', ['-i', '-x', file], { timeout: CAPTURE_TIMEOUT_MS }, (err, _stdout, stderr) => {
      const code = typeof err?.code === 'number' ? err.code : err ? 1 : 0
      resolve({ code, stderr: typeof stderr === 'string' ? stderr : '' })
    })
  })
}

/** Resize and encode a NativeImage within the model/IPC byte budget. */
export function nativeImageToAttachment(
  image: Electron.NativeImage,
  originalPng?: Buffer
): ImageAttachment | null {
  if (!image || image.isEmpty()) return null
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0) return null

  const resizeTo = (src: Electron.NativeImage, maxEdge: number): Electron.NativeImage => {
    const size = src.getSize()
    if (Math.max(size.width, size.height) <= maxEdge) return src
    return src.resize({
      ...(size.width >= size.height ? { width: maxEdge } : { height: maxEdge }),
      quality: 'best'
    })
  }

  const oversized = Math.max(width, height) > MAX_IMAGE_EDGE
  const scaled = oversized ? resizeTo(image, MAX_IMAGE_EDGE) : image
  const pngData = (!oversized && originalPng ? originalPng : scaled.toPNG()).toString('base64')
  if (pngData && pngData.length <= MAX_IMAGE_BASE64) return { mime: 'image/png', data: pngData }

  for (const [edge, quality] of [
    [MAX_IMAGE_EDGE, 85],
    [MAX_IMAGE_EDGE, 72],
    [1400, 75],
    [1024, 70]
  ] as const) {
    const candidate = edge === MAX_IMAGE_EDGE ? scaled : resizeTo(scaled, edge)
    const jpeg = candidate.toJPEG(quality).toString('base64')
    if (jpeg && jpeg.length <= MAX_IMAGE_BASE64) return { mime: 'image/jpeg', data: jpeg }
  }
  return null
}
