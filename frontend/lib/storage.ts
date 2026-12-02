/**
 * Browser-local persistence for watchlists, portfolio, alerts and research
 * threads. Nothing leaves the device and there are no accounts — server-side
 * sync arrives with Supabase (see supabase/migrations/003_user_tables_rls.sql).
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const STORAGE_KEYS = {
  watchlists: "mi.watchlists.v1",
  activeWatchlist: "mi.watchlists.active.v1",
  portfolio: "mi.portfolio.v1",
  portfolioWindow: "mi.portfolio.window.v1",
  alerts: "mi.alerts.v1",
  research: "mi.research.v1",
  layout: "mi.layout.v1",
  chartSettings: "mi.chart.settings.v1",
  chartLayouts: "mi.chart.layouts.v1",
  screener: "mi.screener.v1",
} as const;

/**
 * useState backed by localStorage. `hydrated` is false until the first client
 * read, so callers can avoid rendering stored data during SSR (which would
 * mismatch) instead of silently showing an empty state.
 */
export function useLocalState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [hydrated, setHydrated] = useState(false);
  const writable = useRef(true);

  useEffect(() => {
    let stored: T | null = null;
    try {
      const raw = localStorage.getItem(key);
      stored = raw ? (JSON.parse(raw) as T) : null;
    } catch {
      stored = null;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only
    if (stored !== null) setValue(stored);
    setHydrated(true);
  }, [key]);

  useEffect(() => {
    if (!hydrated || !writable.current) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      writable.current = false; // private mode / quota — keep the in-memory copy
    }
  }, [hydrated, key, value]);

  const reset = useCallback(() => {
    try {
      localStorage.removeItem(key);
    } catch {
      /* nothing to clear */
    }
    setValue(initial);
  }, [initial, key]);

  return { value, setValue, hydrated, reset };
}

/** Trigger a client-side JSON download (alert rules, watchlist export). */
export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Download a text file (CSV export of a screen). */
export function downloadText(filename: string, text: string, mime = "text/csv") {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Non-cryptographic id for locally created records. */
export function localId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}
