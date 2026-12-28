import type { ImageAttachment, ImageMime } from './types'

/** Stands in for an image wherever a conversation is saved, exported or copied. */
export const IMAGE_PLACEHOLDER = '[图片附件]'

export const MAX_IMAGES = 4
/** Longest edge sent to a model; larger captures are scaled down first. */
export const MAX_IMAGE_EDGE = 2000
/** Per-image base64 cap, about 3.7 MB of image data. */
export const MAX_IMAGE_BASE64 = 5_000_000

const IMAGE_MIMES: readonly ImageMime[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** Validate attachments crossing the IPC boundary. Any invalid item rejects the whole list. */
export function parseImages(raw: unknown): ImageAttachment[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_IMAGES) return null
  const images: ImageAttachment[] = []
  for (const item of raw) {
    const { mime, data } = (item ?? {}) as Partial<ImageAttachment>
    if (!mime || !IMAGE_MIMES.includes(mime)) return null
    if (typeof data !== 'string' || !data || data.length > MAX_IMAGE_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null
    images.push({ mime, data })
  }
  return images
}

/** Text form of a user message: one placeholder per image, then the words. */
export function withImagePlaceholders(text: string, count: number): string {
  if (!count) return text
  const marks = IMAGE_PLACEHOLDER.repeat(count)
  return text ? `${marks}\n${text}` : marks
}
