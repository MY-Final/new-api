import { t } from 'i18next'
import { toast } from 'sonner'

import { REFERENCE_IMAGE_MAX_BYTES } from '../constants'

const REFERENCE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export function addReferenceImages(
  current: File[],
  incoming: File[],
  limit: number
): File[] {
  const next = [...current]
  for (const file of incoming) {
    if (next.length >= limit) {
      toast.warning(t('Reference image limit reached.'))
      break
    }
    if (!REFERENCE_IMAGE_TYPES.has(file.type)) {
      toast.warning(t('Reference images must be PNG, JPEG, or WebP.'))
      continue
    }
    if (file.size > REFERENCE_IMAGE_MAX_BYTES) {
      toast.warning(t('Each reference image must be 10 MB or smaller.'))
      continue
    }
    if (
      next.some(
        (item) =>
          item.name === file.name &&
          item.size === file.size &&
          item.lastModified === file.lastModified
      )
    ) {
      toast.warning(t('This reference image has already been added.'))
      continue
    }
    next.push(file)
  }
  return next
}
