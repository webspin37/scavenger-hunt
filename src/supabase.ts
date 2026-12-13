import { createClient } from '@supabase/supabase-js'

export const sb = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)

export const photoUrl = (path: string) => sb.storage.from('photos').getPublicUrl(path).data.publicUrl