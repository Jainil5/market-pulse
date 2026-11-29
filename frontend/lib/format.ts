export function formatINR(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatPct(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

export function formatVolume(value: number | null | undefined): string {
  if (value == null) return "—";
  if (value >= 1e7) return `${(value / 1e7).toFixed(2)} Cr`;
  if (value >= 1e5) return `${(value / 1e5).toFixed(2)} L`;
  return new Intl.NumberFormat("en-IN").format(value);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/** ₹ with Indian digit grouping, no decimals when the value is large. */
export function formatAmount(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "—";
  const digits = Math.abs(value) >= 1000 ? 0 : 2;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  }).format(value);
}

/** Signed ₹ for P&L cells. */
export function formatSignedINR(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "—";
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${formatAmount(Math.abs(value))}`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * "20 Nov 2026" built from the ISO string itself. Used in server-rendered HTML
 * because `toLocaleDateString` can differ between Node's ICU and the browser's,
 * which React reports as a hydration mismatch.
 */
export function formatDayLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = iso.slice(0, 10);
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  return `${String(d).padStart(2, "0")} ${MONTHS[m - 1]} ${y}`;
}

/** "20 Nov" — for day groupings inside a single month. */
export function formatDayShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [m, d] = [Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
  if (!m || !d) return iso.slice(0, 10);
  return `${String(d).padStart(2, "0")} ${MONTHS[m - 1]}`;
}

/** Millions/billions in Indian market terms (Cr / L). */
export function formatCompactINR(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "—";
  const abs = Math.abs(value);
  // Market caps run past a lakh crore, where "₹1870999.53 Cr" stops being readable.
  if (abs >= 1e12) return `₹${(value / 1e12).toFixed(2)} lakh cr`;
  if (abs >= 1e7) return `₹${(value / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `₹${(value / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `₹${(value / 1e3).toFixed(1)}k`;
  return formatAmount(value);
}

/**
 * "3h ago" style label. Client-side only: `Date.now()` during a prerender is
 * synchronous IO and Next's cacheComponents validation rejects it.
 */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const mins = Math.round((now - then) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(iso);
}

/** TradingView-ish green/red for a change value. */
export function changeTone(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "text-muted-foreground";
  if (value > 0) return "text-[#26a69a]";
  if (value < 0) return "text-[#ef5350]";
  return "text-muted-foreground";
}

export function changeBg(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value) || value === 0) return "bg-muted text-muted-foreground";
  return value > 0 ? "bg-[#26a69a]/15 text-[#26a69a]" : "bg-[#ef5350]/15 text-[#ef5350]";
}

/** Deterministic accent per symbol so badges/chips stay stable across renders. */
const PALETTE = ["#2962ff", "#7e57c2", "#26a69a", "#ef5350", "#f5a623", "#00acc1", "#ec407a"];
export function colorFor(key: string): string {
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) % 9973;
  return PALETTE[hash % PALETTE.length];
}
