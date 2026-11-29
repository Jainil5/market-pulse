"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { LEVEL_DOT, LEVEL_LABEL, type FreshnessView } from "@/lib/freshness";
import { formatDayShort } from "@/lib/format";
import type { Freshness } from "@/lib/types";

interface StatusPayload {
  ok: boolean;
  freshness?: Freshness;
  view?: FreshnessView;
}

/**
 * Freshness chip for the top bar. The shell deliberately reads no data, so this
 * asks /api/status after mount — the relative age is a browser-only value and
 * never appears in server-rendered HTML (no hydration mismatch).
 */
export function FreshnessBar() {
  const [status, setStatus] = useState<StatusPayload | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/status")
      .then((response) => (response.ok ? (response.json() as Promise<StatusPayload>) : null))
      .then((payload) => {
        if (alive && payload?.ok) setStatus(payload);
      })
      .catch(() => {
        /* shell stays quiet if the report route fails */
      });
    return () => {
      alive = false;
    };
  }, []);

  const freshness = status?.freshness;
  const view = status?.view;

  if (!freshness || !view) {
    return (
      <span className="hidden h-6 w-32 animate-pulse rounded border border-[var(--border)] lg:block" />
    );
  }

  const parts = [
    freshness.lastSession ? `prices ${formatDayShort(freshness.lastSession)}` : "no prices",
    `${freshness.priced}/${freshness.stocksActive} priced`,
    `${freshness.newsRows.toLocaleString("en-IN")} news`,
  ];
  const title = [
    `${LEVEL_LABEL[view.overall]} data`,
    `coverage ${freshness.coveragePct}%`,
    freshness.source === "report" ? "from data/status.json" : "derived from CSVs (no status.json yet)",
    ...view.problems,
  ].join(" · ");

  return (
    <Link
      href="/status"
      title={title}
      className="hidden items-center gap-1.5 rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--brand)] hover:text-foreground lg:inline-flex"
    >
      <span className={`size-1.5 rounded-full ${LEVEL_DOT[view.overall]}`} />
      {parts.join(" · ")}
    </Link>
  );
}
