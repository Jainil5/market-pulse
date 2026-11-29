import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** TradingView-style pane: thin header strip, then content. */
export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("panel", className)}>
      {(title || actions) && (
        <div className="panel-header">
          <div className="min-w-0">
            {title && <h2 className="panel-title truncate">{title}</h2>}
            {subtitle && <p className="truncate text-xs text-[var(--muted-foreground)]">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </div>
      )}
      <div className={cn("panel-body", bodyClassName)}>{children}</div>
    </section>
  );
}

export function StatTile({
  label,
  value,
  delta,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  delta?: ReactNode;
  hint?: ReactNode;
  tone?: "neutral" | "up" | "down";
}) {
  return (
    <div className="panel px-3 py-2.5">
      <div className="mi-label">{label}</div>
      <div
        className={cn(
          "mt-1 text-xl font-semibold tabular-nums",
          tone === "up" && "text-[var(--up)]",
          tone === "down" && "text-[var(--down)]",
        )}
      >
        {value}
      </div>
      {(delta || hint) && (
        <div className="mt-0.5 flex items-center gap-2 text-xs">
          {delta}
          {hint && <span className="text-[var(--muted-foreground)]">{hint}</span>}
        </div>
      )}
    </div>
  );
}

/** Tiny inline SVG close-price sparkline: works with no network and no chart lib. */
export function Sparkline({
  points,
  width = 120,
  height = 32,
  tone,
}: {
  points: number[];
  width?: number;
  height?: number;
  tone?: "up" | "down";
}) {
  if (points.length < 2) {
    return <span className="text-xs text-[var(--muted-foreground)]">—</span>;
  }
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const step = width / (points.length - 1);
  const path = points
    .map((value, index) => {
      const y = height - ((value - min) / span) * (height - 2) - 1;
      return `${index === 0 ? "M" : "L"}${(index * step).toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = tone ? tone === "up" : points[points.length - 1] >= points[0];
  const color = up ? "var(--up)" : "var(--down)";
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="overflow-visible">
      <path d={`${path} L${width},${height} L0,${height} Z`} fill={color} opacity={0.12} />
      <path d={path} fill="none" stroke={color} strokeWidth={1.4} />
    </svg>
  );
}

export function SymbolChip({
  symbol,
  changePct,
  size = "sm",
}: {
  symbol: string;
  changePct?: number | null;
  size?: "sm" | "xs";
}) {
  const tone =
    changePct == null
      ? "border-[var(--border)] bg-[var(--secondary)] text-foreground"
      : changePct >= 0
        ? "border-[var(--up)]/40 bg-[var(--up)]/10 text-[var(--up)]"
        : "border-[var(--down)]/40 bg-[var(--down)]/10 text-[var(--down)]";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded border font-medium tabular-nums",
        size === "xs" ? "px-1 py-0 text-[10px]" : "px-1.5 py-0.5 text-xs",
        tone,
      )}
    >
      {symbol}
      {changePct != null && <span className="opacity-80">{changePct >= 0 ? "▲" : "▼"}</span>}
    </span>
  );
}

export function Pill({
  children,
  tone = "muted",
  className,
  title,
}: {
  children: ReactNode;
  tone?: "muted" | "brand" | "up" | "down" | "warn";
  className?: string;
  /** Hover explanation — used by the event chips to show how they were classified. */
  title?: string;
}) {
  const tones = {
    muted: "bg-[var(--secondary)] text-[var(--muted-foreground)]",
    brand: "bg-[var(--brand)]/15 text-[var(--brand)]",
    up: "bg-[var(--up)]/15 text-[var(--up)]",
    down: "bg-[var(--down)]/15 text-[var(--down)]",
    warn: "bg-amber-500/15 text-amber-400",
  } as const;
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
