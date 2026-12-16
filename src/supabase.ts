import { createClient } from '@supabase/supabase-js'
import type { Database } from './database.types'

export const sb = createClient<Database>(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)

export const photoUrl = (path: string) => sb.storage.from('photos').getPublicUrl(path).data.publicUrl