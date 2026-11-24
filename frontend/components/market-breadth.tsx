import Link from "next/link";
import { changeTone, formatPct, formatVolume } from "@/lib/format";
import type { Breadth, SectorStat } from "@/lib/market";
import { cn } from "@/lib/utils";

/** Advance/decline bar — the one-glance read of the session. */
export function BreadthStrip({ stats }: { stats: Breadth }) {
  const total = Math.max(stats.advancers + stats.decliners + stats.unchanged, 1);
  const pct = (value: number) => `${(value / total) * 100}%`;
  return (
    <div className="space-y-2">
      <div className="flex h-2 overflow-hidden rounded-full bg-[var(--secondary)]">
        <div className="bg-[var(--up)]" style={{ width: pct(stats.advancers) }} />
        <div className="bg-[var(--muted-foreground)]/40" style={{ width: pct(stats.unchanged) }} />
        <div className="bg-[var(--down)]" style={{ width: pct(stats.decliners) }} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="text-[var(--up)]">{stats.advancers} advancing</span>
        <span className="text-[var(--down)]">{stats.decliners} declining</span>
        {stats.unchanged > 0 && (
          <span className="text-[var(--muted-foreground)]">{stats.unchanged} flat</span>
        )}
        <span className="text-[var(--muted-foreground)]">
          mean move{" "}
          <span className={cn("font-medium tabular-nums", changeTone(stats.avgMove))}>
            {formatPct(stats.avgMove)}
          </span>
        </span>
        <span className="text-[var(--muted-foreground)]">turnover {formatVolume(stats.turnover)} sh</span>
      </div>
    </div>
  );
}

/**
 * Sector heat map from our own closes. Tiles link into the filtered directory so
 * a sector view is one click, and the live version stays available in TradingView.
 */
export function SectorHeat({ sectors }: { sectors: SectorStat[] }) {
  if (sectors.length === 0) {
    return (
      <p className="py-4 text-center text-xs text-[var(--muted-foreground)]">
        No sector tags yet — populate data/stocks.csv and data/prices/*.csv first.
      </p>
    );
  }
  const max = Math.max(...sectors.map((s) => Math.abs(s.avg)), 0.5);
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
      {sectors.map((sector) => {
        const intensity = Math.min(Math.abs(sector.avg) / max, 1) * 0.55 + 0.12;
        const hue = sector.avg >= 0 ? "38, 166, 154" : "239, 83, 80";
        return (
          <Link
            key={sector.sector}
            href={`/stocks?sector=${encodeURIComponent(sector.sector)}`}
            className="rounded border border-[var(--border)] p-2 transition-colors hover:border-[var(--brand)]"
            style={{ background: `rgba(${hue}, ${intensity.toFixed(2)})` }}
          >
            <div className="truncate text-xs font-semibold">{sector.sector}</div>
            <div className="mt-0.5 flex items-baseline justify-between">
              <span className={cn("text-sm font-semibold tabular-nums", changeTone(sector.avg))}>
                {formatPct(sector.avg)}
              </span>
              <span className="text-[10px] text-[var(--muted-foreground)]">{sector.count} stocks</span>
            </div>
            <div className="mt-1 text-[10px] text-[var(--muted-foreground)]">
              {sector.advancers}↑ / {sector.decliners}↓
            </div>
          </Link>
        );
      })}
    </div>
  );
}
