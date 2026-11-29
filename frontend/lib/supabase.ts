"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Cloud sync is optional: with no env vars the app is fully local (rules live in
 * this browser and export as the worker's input), so every call site must handle
 * a null client instead of assuming an account exists.
 */
export function supabaseConfigured(): boolean {
  return Boolean(url && anonKey);
}

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient | null {
  if (!supabaseConfigured()) return null;
  if (!client) client = createClient(url as string, anonKey as string);
  return client;
}

/** A rule row as public.alert_rules stores it (migration 004). */
export interface CloudRule {
  id: string;
  symbol: string;
  kind: string;
  value: string;
  channels: string[];
  active: boolean;
  note: string;
  created_at: string;
}
