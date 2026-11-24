/**
 * Shared browser-local writes for watchlists and holdings.
 *
 * The boards own their state through `useLocalState`, but per-symbol action
 * buttons (on the directory and detail pages) also need to touch the same
 * records, so the read/merge/write logic lives here. Only ever called from
 * client event handlers — `localStorage` does not exist during the render pass.
 */
"use client";

import { STORAGE_KEYS } from "@/lib/storage";
import type { Holding, Watchlist } from "@/lib/types";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // private mode / quota exceeded
  }
}

export const DEFAULT_WATCHLIST_NAME = "Core watchlist";

export function readWatchlists(): Watchlist[] {
  const lists = readJson<Watchlist[]>(STORAGE_KEYS.watchlists, []);
  if (!Array.isArray(lists)) return [];
  return lists.filter(
    (list): list is Watchlist =>
      !!list && typeof list.id === "string" && Array.isArray(list.symbols),
  );
}

/** The list a per-symbol button should write into, created when missing. */
export function ensureActiveList(): { lists: Watchlist[]; activeId: string } {
  const stored = localStorage.getItem(STORAGE_KEYS.activeWatchlist);
  const lists = readWatchlists();
  const active = lists.find((list) => list.id === stored) ?? lists[0];
  if (active) return { lists, activeId: active.id };
  const created: Watchlist = {
    id: "wl_core",
    name: DEFAULT_WATCHLIST_NAME,
    symbols: [],
    createdAt: new Date().toISOString(),
  };
  const next = [created];
  writeJson(STORAGE_KEYS.watchlists, next);
  writeJson(STORAGE_KEYS.activeWatchlist, created.id);
  return { lists: next, activeId: created.id };
}

/** Add `symbol` to the active watchlist. Idempotent, returns a user-facing note. */
export function addSymbolToActiveList(symbol: string): { ok: boolean; message: string } {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return { ok: false, message: "Type a symbol first." };
  const { lists, activeId } = ensureActiveList();
  const active = lists.find((list) => list.id === activeId)!;
  if (active.symbols.includes(clean)) {
    return { ok: true, message: `${clean} is already in ${active.name}.` };
  }
  active.symbols = [...active.symbols, clean];
  const saved = writeJson(STORAGE_KEYS.watchlists, lists);
  return {
    ok: saved,
    message: saved
      ? `Added ${clean} to ${active.name}.`
      : "This browser blocked localStorage, so the list was not saved.",
  };
}

export function readHoldings(): Holding[] {
  const holdings = readJson<Holding[]>(STORAGE_KEYS.portfolio, []);
  if (!Array.isArray(holdings)) return [];
  return holdings.filter(
    (h): h is Holding =>
      !!h && typeof h.symbol === "string" && Number.isFinite(h.quantity) && Number.isFinite(h.avgPrice),
  );
}

/** Insert or replace a holding by symbol. */
export function saveHolding(holding: Holding): { ok: boolean; message: string } {
  const symbol = holding.symbol.trim().toUpperCase();
  if (!symbol) return { ok: false, message: "Pick a symbol first." };
  if (!Number.isFinite(holding.quantity) || holding.quantity <= 0) {
    return { ok: false, message: "Quantity must be a positive number." };
  }
  if (!Number.isFinite(holding.avgPrice) || holding.avgPrice <= 0) {
    return { ok: false, message: "Average buy price must be a positive number." };
  }
  const holdings = readHoldings().filter((h) => h.symbol.toUpperCase() !== symbol);
  const saved = writeJson(STORAGE_KEYS.portfolio, [
    ...holdings,
    { symbol, quantity: holding.quantity, avgPrice: holding.avgPrice },
  ]);
  return {
    ok: saved,
    message: saved
      ? `Saved ${symbol} — ${holding.quantity} @ ₹${holding.avgPrice}.`
      : "This browser blocked localStorage, so the position was not saved.",
  };
}
