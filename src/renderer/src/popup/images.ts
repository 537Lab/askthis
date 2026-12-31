import { MAX_IMAGE_BASE64, MAX_IMAGE_EDGE } from '@shared/images'
import type { ImageAttachment, ImageMime } from '@shared/types'

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|heic|heif)$/i

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || (!file.type && IMAGE_EXT_RE.test(file.name))
}

function extractImageFiles(transfer: Pick<DataTransfer, 'files'> & Partial<Pick<DataTransfer, 'items'>>): File[] {
  const fromFiles = Array.from(transfer.files ?? []).filter(isImageFile)
  if (fromFiles.length > 0) return fromFiles
  const fromItems: File[] = []
  for (const item of Array.from(transfer.items ?? [])) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file && isImageFile(file)) fromItems.push(file)
  }
  return fromItems
}

/**
 * Image files on the clipboard. Office apps put a preview picture next to copied
 * text so text should win there; macOS Finder puts the image filename in text/plain
 * alongside the copied image file, so image should win when text/plain is only filenames.
 */
export function pastedImages(
  clipboard: Pick<DataTransfer, 'files' | 'getData'> & Partial<Pick<DataTransfer, 'items'>>
): File[] {
  const images = extractImageFiles(clipboard)
  if (!images.length) return []
  const plain = (clipboard.getData?.('text/plain') ?? '').trim()
  if (plain) {
    const names = new Set(images.map((file) => file.name.trim()).filter(Boolean))
    const lines = plain.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    const onlyFilenames =
      lines.length > 0 &&
      names.size > 0 &&
      lines.every((line) => names.has(line) || names.has(line.split('/').pop() ?? ''))
    if (!onlyFilenames) return []
  }
  return images
}

/** Image files dragged and dropped onto the popup card. */
export function droppedImages(
  transfer: Pick<DataTransfer, 'files'> & Partial<Pick<DataTransfer, 'items'>>
): File[] {
  return extractImageFiles(transfer)
}

/** Decode, scale down to the size models accept, and re-encode. Null when unreadable or still too large. */
export async function readImage(file: Blob): Promise<ImageAttachment | null> {
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file)
    const render = (maxEdge: number, mime: ImageMime, quality = 0.85): ImageAttachment => {
      const scale = Math.min(1, maxEdge / Math.max(bitmap!.width, bitmap!.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap!.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap!.height * scale))
      const context = canvas.getContext('2d')!
      if (mime === 'image/jpeg') {
        // JPEG has no transparency; fill white backdrop so alpha doesn't turn black.
        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
      }
      context.drawImage(bitmap!, 0, 0, canvas.width, canvas.height)
      return { mime, data: canvas.toDataURL(mime, quality).split(',')[1] ?? '' }
    }

    const png = render(MAX_IMAGE_EDGE, 'image/png')
    if (png.data && png.data.length <= MAX_IMAGE_BASE64) return png

    for (const [edge, quality] of [
      [MAX_IMAGE_EDGE, 0.85],
      [MAX_IMAGE_EDGE, 0.72],
      [1400, 0.75],
      [1024, 0.7]
    ] as const) {
      const jpeg = render(edge, 'image/jpeg', quality)
      if (jpeg.data && jpeg.data.length <= MAX_IMAGE_BASE64) return jpeg
    }
    return null
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}

export function imageUrl({ mime, data }: ImageAttachment): string {
  return `data:${mime};base64,${data}`
}
