import { createClient } from '@supabase/supabase-js'
import type { Database } from './database.types'
import { mediaKind } from './types'

export const sb = createClient<Database>(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)

export const photoUrl = (path: string) => sb.storage.from('photos').getPublicUrl(path).data.publicUrl

export const videoUrl = (path: string) => sb.storage.from('videos').getPublicUrl(path).data.publicUrl

/** Public URL for a stored photo or video path. Checkoffs have no file. */
export function mediaUrl(path: string | null | undefined): string | null {
  if (!path) return null
  return mediaKind(path) === 'video' ? videoUrl(path) : photoUrl(path)
}
