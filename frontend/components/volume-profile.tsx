"use client";

import { PROFILE_AREAS, PROFILE_BINS } from "@/lib/chart";
import { describeProfile, type ProfileBin, type VolumeProfile } from "@/lib/volume-profile";
import { cn } from "@/lib/utils";

/**
 * Horizontal volume profile over the window the chart is showing.
 *
 * Rows are price, length is how much of the window's volume traded there. The
 * profile is built by the caller (`components/chart-workspace.tsx`) from the stored
 * daily bars — each session's volume spread evenly across its own high–low range —
 * so this component only draws and never recomputes: the lines on the chart and the
 * rows here are guaranteed to be the same numbers.
 *
 * Nothing here predicts. POC, VAH, VAL and the high/low-volume nodes are counts of
 * where trading happened, and the caption says how much history backed the shape.
 */

function compact(value: number): string {
  if (value >= 1e7) return `${(value / 1e7).toFixed(2)} Cr`;
  if (value >= 1e5) return `${(value / 1e5).toFixed(2)} L`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
  return value.toFixed(0);
}

const BIN_HEIGHT = 11;

function Row({
  bin,
  width,
  max,
  last,
  height,
}: {
  bin: ProfileBin;
  width: number;
  max: number;
  last: number;
  height: number;
}) {
  const bar = max > 0 ? Math.round((bin.volume / max) * width) : 0;
  const holds = last > bin.low && last <= bin.high;
  const color =
    bin.volume === 0
      ? "transparent"
      : bin.node === "lvn"
        ? "rgba(239,83,80,0.55)"
        : bin.inValueArea
          ? bin.node === "hvn"
            ? "rgba(240,185,11,0.85)"
            : "rgba(41,98,255,0.65)"
          : "rgba(120,123,134,0.45)";
  return (
    <g transform={`translate(0, ${(BIN_HEIGHT - height) / 2})`}>
      <title>
        {`${bin.low.toFixed(2)} – ${bin.high.toFixed(2)} · ${compact(bin.volume)} shares · ${(
          bin.share * 100
        ).toFixed(1)}% of the window${bin.inValueArea ? " · in the value area" : ""}${
          bin.node === "hvn" ? " · high-volume node" : bin.node === "lvn" ? " · low-volume node" : ""
        }`}
      </title>
      {holds && <rect x={0} y={0} width={width} height={height} fill="rgba(255,255,255,0.05)" />}
      {bar > 0 && <rect x={0} y={0} width={bar} height={height} fill={color} rx={1} />}
      {bar === 0 && (
        <line x1={0} x2={6} y1={height / 2} y2={height / 2} stroke="rgba(120,123,134,0.5)" />
      )}
    </g>
  );
}

function Choice({
  active,
  onClick,
  children,
  title,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded border px-1 py-0.5",
        active
          ? "border-[var(--brand)] text-foreground"
          : "border-[var(--border)] hover:border-[var(--brand)]",
      )}
    >
      {children}
    </button>
  );
}

export function VolumeProfilePanel({
  profile,
  gap,
  bins,
  valueArea,
  onBins,
  onValueArea,
  className,
}: {
  profile: VolumeProfile | null;
  /** Why the profile is null; shown instead of an empty chart. */
  gap: string;
  bins: number;
  valueArea: number;
  onBins: (bins: number) => void;
  onValueArea: (value: number) => void;
  className?: string;
}) {
  const controls = (
    <span className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--muted-foreground)]">
      bins
      {PROFILE_BINS.map((choice) => (
        <Choice key={choice} active={bins === choice} onClick={() => onBins(choice)}>
          {choice}
        </Choice>
      ))}
      {PROFILE_AREAS.map((choice) => (
        <Choice
          key={choice.value}
          active={valueArea === choice.value}
          onClick={() => onValueArea(choice.value)}
          title={`${choice.label} of the window's volume inside the value area`}
        >
          {choice.label}
        </Choice>
      ))}
    </span>
  );

  if (!profile) {
    return (
      <div className={cn("space-y-1", className)}>
        <p className="text-[11px] text-[var(--muted-foreground)]">
          {gap || "No volume profile for this window."}
        </p>
        {controls}
      </div>
    );
  }

  const width = 240;
  const rows = [...profile.bins].reverse(); // highest price at the top
  const height = rows.length * BIN_HEIGHT;
  const step = Math.max(1, Math.round(rows.length / 6));
  const areaPct = profile.total ? (profile.valueAreaVolume / profile.total) * 100 : 0;
  const hvn = profile.bins.filter((bin) => bin.node === "hvn").length;
  const lvn = profile.bins.filter((bin) => bin.node === "lvn").length;
  const pctOf = (value: number) => Math.round(profile.total ? (value / profile.total) * 100 : 0);

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular-nums">
        <span className="text-[var(--muted-foreground)]">
          POC <span className="font-medium text-[var(--foreground)]">{profile.poc.toFixed(2)}</span>
        </span>
        <span className="text-[var(--muted-foreground)]">
          VAH <span className="font-medium text-[var(--foreground)]">{profile.vah.toFixed(2)}</span>
        </span>
        <span className="text-[var(--muted-foreground)]">
          VAL <span className="font-medium text-[var(--foreground)]">{profile.val.toFixed(2)}</span>
        </span>
        <span className="text-[var(--muted-foreground)]">
          Area{" "}
          <span className="font-medium text-[var(--foreground)]">{areaPct.toFixed(1)}%</span> of{" "}
          {compact(profile.total)} shares
        </span>
        <span className="text-[var(--muted-foreground)]">
          Close{" "}
          <span
            className={cn(
              "font-medium",
              profile.last > profile.vah
                ? "text-[var(--up)]"
                : profile.last < profile.val
                  ? "text-[var(--down)]"
                  : "text-[var(--foreground)]",
            )}
          >
            {profile.last.toFixed(2)}
          </span>{" "}
          {profile.last > profile.vah ? "above area" : profile.last < profile.val ? "below area" : "in area"}
        </span>
        {controls}
      </div>

      <div className="flex flex-wrap items-start gap-3">
        <svg
          width={width + 66}
          height={height}
          viewBox={`0 0 ${width + 66} ${height}`}
          role="img"
          aria-label="Volume profile: shares traded at each price in the visible window"
          className="shrink-0"
        >
          <g>
            {rows.map((bin, index) => (
              <g key={bin.index} transform={`translate(60, ${(rows.length - 1 - index) * BIN_HEIGHT})`}>
                <Row
                  bin={bin}
                  width={width}
                  max={profile.maxBinVolume}
                  last={profile.last}
                  height={BIN_HEIGHT - 2}
                />
              </g>
            ))}
            {/* price scale, sampled so the labels stay readable */}
            {rows.map((bin, index) =>
              index % step === 0 ? (
                <text
                  key={`label-${bin.index}`}
                  x={56}
                  y={(rows.length - 1 - index) * BIN_HEIGHT + BIN_HEIGHT - 3}
                  textAnchor="end"
                  fontSize={9}
                  fill="#787b86"
                  className="tabular-nums"
                >
                  {bin.high.toFixed(profile.max - profile.min < 20 ? 1 : 0)}
                </text>
              ) : null,
            )}
            <line x1={0} x2={0} y1={0} y2={height} stroke="var(--border)" strokeWidth={1} />
          </g>
        </svg>

        <div className="min-w-[180px] flex-1 space-y-1 text-[11px]">
          <p className="text-[var(--muted-foreground)]">
            <span className="text-[var(--foreground)]">{pctOf(profile.aboveLast)}%</span> of the
            window&apos;s volume traded above the close (overhead supply),{" "}
            <span className="text-[var(--foreground)]">{pctOf(profile.belowLast)}%</span> below it
            (volume under the price), and{" "}
            <span className="text-[var(--foreground)]">{pctOf(profile.atLast)}%</span> in the same bin
            as the close.
          </p>
          <p className="text-[var(--muted-foreground)]">
            {hvn} high-volume node{hvn === 1 ? "" : "s"}, {lvn} low-volume node
            {lvn === 1 ? "" : "s"}
            {profile.gaps > 0 && `, ${profile.gaps} bin${profile.gaps === 1 ? "" : "s"} with no volume at all`}
            . Nodes are bins more than half a standard deviation away from the mean of the bins that
            traded.
          </p>
          <p className="text-[10px] leading-relaxed text-[var(--muted-foreground)]">
            Blue = inside the value area · amber = high-volume node · red = low-volume node · grey =
            outside it. Hover a row for its exact range and volume.
          </p>
          <p className="text-[10px] leading-relaxed text-[var(--muted-foreground)]">
            {describeProfile(profile)}
          </p>
          <p className="text-[10px] leading-relaxed text-[var(--muted-foreground)]">
            Built from daily sessions, not from the trades inside them: each session&apos;s volume is
            spread evenly across its own high–low range. The shape of the distribution is real; where
            within a session the volume printed is not, so a single day&apos;s spike is not an auction.
          </p>
        </div>
      </div>
    </div>
  );
}
