import { MAX_IMAGE_BASE64, MAX_IMAGE_EDGE } from '@shared/images'
import type { ImageAttachment, ImageMime } from '@shared/types'

/**
 * Image files on the clipboard. Office apps put a picture next to copied text;
 * the text is what the user meant to paste, so it wins.
 */
export function pastedImages(clipboard: Pick<DataTransfer, 'files' | 'getData'>): File[] {
  if (clipboard.getData('text/plain')) return []
  return Array.from(clipboard.files).filter((file) => file.type.startsWith('image/'))
}

/** Decode, scale down to the size models accept, and re-encode. Null when unreadable or still too large. */
export async function readImage(file: Blob): Promise<ImageAttachment | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()

    const encode = (mime: ImageMime): ImageAttachment => ({ mime, data: canvas.toDataURL(mime, 0.85).split(',')[1] ?? '' })
    let image = encode('image/png')
    if (image.data.length > MAX_IMAGE_BASE64) {
      // JPEG has no transparency; without a backdrop it would turn black.
      context.globalCompositeOperation = 'destination-over'
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      image = encode('image/jpeg')
    }
    return image.data && image.data.length <= MAX_IMAGE_BASE64 ? image : null
  } catch {
    return null
  }
}

export function imageUrl({ mime, data }: ImageAttachment): string {
  return `data:${mime};base64,${data}`
}
