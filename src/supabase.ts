import { createClient } from '@supabase/supabase-js'
import type { Database } from './database.types'
import type { Submission } from './types'

export const sb = createClient<Database>(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)

/** Public URL for a stored photo or video path. Checkoffs have no file. */
export function mediaUrl(submission: Pick<Submission, 'kind' | 'media_path'> | undefined): string | null {
  if (!submission?.media_path || submission.kind === 'checkoff') return null
  const bucket = { photo: 'photos', video: 'videos' }[submission.kind]
  return sb.storage.from(bucket).getPublicUrl(submission.media_path).data.publicUrl
}
