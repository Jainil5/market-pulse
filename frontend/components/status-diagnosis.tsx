"use client";

import { useEffect, useState } from "react";
import { CircleCheck, CircleAlert, TriangleAlert, CircleDashed } from "lucide-react";

import { evaluate, LEVEL_LABEL, type FreshnessView } from "@/lib/freshness";
import type { Freshness, FreshnessLevel } from "@/lib/types";

const ICONS: Record<FreshnessLevel, typeof CircleCheck> = {
  fresh: CircleCheck,
  ageing: TriangleAlert,
  stale: CircleAlert,
  missing: CircleDashed,
};

const TONES: Record<FreshnessLevel, string> = {
  fresh: "text-[var(--up)]",
  ageing: "text-[#f59e0b]",
  stale: "text-[var(--down)]",
  missing: "text-[var(--muted-foreground)]",
};

/**
 * Turns the raw counts into a verdict. The verdict depends on the current time,
 * so it is computed in the browser only — the server pass renders the absolute
 * facts and this fills in the judgement after mount.
 */
export function StatusDiagnosis({ freshness }: { freshness: Freshness }) {
  const [view, setView] = useState<FreshnessView | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView(evaluate(freshness, new Date()));
  }, [freshness]);

  if (!view) {
    return <p className="text-xs text-[var(--muted-foreground)]">Evaluating freshness…</p>;
  }

  const Overall = ICONS[view.overall];
  const rows: { label: string; level: FreshnessLevel }[] = [
    { label: "Price history", level: view.price },
    { label: "News ingestion", level: view.news },
    { label: "Universe coverage", level: view.coverage },
    { label: "Fundamentals", level: view.fundamentals },
    { label: "Event reads", level: view.analyses },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Overall className={`size-4 ${TONES[view.overall]}`} />
        <span className="text-sm font-medium">{LEVEL_LABEL[view.overall]} data store</span>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {rows.map((row) => {
          const Icon = ICONS[row.level];
          return (
            <div
              key={row.label}
              className="flex items-center justify-between rounded border border-[var(--border)] bg-[var(--background)]/40 px-2.5 py-2"
            >
              <span className="text-xs text-[var(--muted-foreground)]">{row.label}</span>
              <span className={`inline-flex items-center gap-1.5 text-xs ${TONES[row.level]}`}>
                <Icon className="size-3.5" />
                {LEVEL_LABEL[row.level]}
              </span>
            </div>
          );
        })}
      </div>

      {view.problems.length === 0 ? (
        <p className="text-xs text-[var(--muted-foreground)]">
          Nothing to fix: every active symbol has price history and fundamentals, the newest
          ingested story is within a day, and every story has an event read.
        </p>
      ) : (
        <ul className="space-y-1 text-xs text-[var(--muted-foreground)]">
          {view.problems.map((problem) => (
            <li key={problem} className="flex gap-2">
              <span className="mt-1 size-1 shrink-0 rounded-full bg-[#f59e0b]" />
              {problem}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
