import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Browser client using the anon key only — every user-specific query is
 * enforced by RLS. Returns null when env vars are missing so pages can render
 * their "not configured yet" state instead of crashing.
 */
export function getSupabase(): SupabaseClient | null {
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: true },
  });
}

export const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);
