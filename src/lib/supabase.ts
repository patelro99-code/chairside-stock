import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Cloud sync switches on only when both variables are set at build time.
// Without them the app runs in demo mode with on-device data.
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const supabase: SupabaseClient | null = url && key ? createClient(url, key) : null
