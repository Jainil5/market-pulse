import type { Candle } from "@/lib/types";

/**
 * Volume profile from the stored daily sessions.
 *
 * A real volume profile needs the ticks (or at least intraday bars) inside each
 * session, and `data/prices/*.csv` holds one row per day. So this is the honest
 * approximation the available data supports: **each session's volume is spread
 * evenly across that session's high–low range**, and the bins are summed over the
 * window. That is the standard OHLC-approximation and it is labelled as such in
 * the UI — the shape of the distribution is real (where the market actually
 * traded), the sub-session detail is not, and any statement about a single
 * auction or a buy/sell split would be invented here.
 *
 * Everything derived from those bins — POC, the 70% value area, high/low volume
 * nodes, and how much volume sits above versus below the last close — comes out of
 * the same numbers the chart draws, and `npm run check:profile` recomputes them a
 * second way.
 */

export interface ProfileBin {
  index: number;
  low: number;
  high: number;
  center: number;
  volume: number;
  /** Share of the window's total volume, 0…1. */
  share: number;
  inValueArea: boolean;
  node: "hvn" | "lvn" | null;
}

export interface VolumeProfile {
  bins: ProfileBin[];
  /** Bin holding the most volume. */
  pocIndex: number;
  poc: number;
  /** Upper/lower bound of the value area, and the share it was built to. */
  vah: number;
  val: number;
  valueAreaShare: number;
  valueAreaVolume: number;
  /** Total volume distributed across the bins. */
  total: number;
  /** Volume in bins strictly above / below the last close, and in its own bin. */
  aboveLast: number;
  belowLast: number;
  atLast: number;
  last: number;
  /** Number of bars the profile was built from, and the date span. */
  sessions: number;
  from: string;
  to: string;
  min: number;
  max: number;
  binSize: number;
  /** Largest bin volume, so a caller can scale bars without rescanning. */
  maxBinVolume: number;
  /** Bins that held nothing at all — a gap the market traded straight through. */
  gaps: number;
}

export interface ProfileOptions {
  /** Price buckets across the window's range. Default 24. */
  bins?: number;
  /** Value-area target as a fraction of total volume. Default 0.7. */
  valueArea?: number;
}

const DEFAULT_BINS = 24;
const DEFAULT_VALUE_AREA = 0.7;

/**
 * Build the profile. Returns null when the window cannot support one (too few
 * bars, or a completely flat range), which the UI renders as a named empty state
 * rather than an empty chart.
 */
export function buildVolumeProfile(
  candles: Candle[],
  options: ProfileOptions = {},
): VolumeProfile | null {
  const binCount = Math.max(4, Math.min(120, Math.round(options.bins ?? DEFAULT_BINS)));
  const target = Math.max(0.1, Math.min(1, options.valueArea ?? DEFAULT_VALUE_AREA));

  const bars = candles.filter(
    (candle) =>
      Number.isFinite(candle.high) &&
      Number.isFinite(candle.low) &&
      Number.isFinite(candle.volume) &&
      candle.high >= candle.low &&
      candle.volume > 0,
  );
  if (bars.length < 5) return null;

  let min = Infinity;
  let max = -Infinity;
  let total = 0;
  for (const bar of bars) {
    if (bar.low < min) min = bar.low;
    if (bar.high > max) max = bar.high;
    total += bar.volume;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min || total <= 0) return null;

  const binSize = (max - min) / binCount;
  const raw = new Array<number>(binCount).fill(0);

  for (const bar of bars) {
    const range = bar.high - bar.low;
    if (range <= 0) {
      // A bar with no range traded at one price only.
      const index = Math.min(binCount - 1, Math.max(0, Math.floor((bar.close - min) / binSize)));
      raw[index] += bar.volume;
      continue;
    }
    const first = Math.min(binCount - 1, Math.max(0, Math.floor((bar.low - min) / binSize)));
    const last = Math.min(binCount - 1, Math.max(0, Math.floor((bar.high - min) / binSize)));
    for (let index = first; index <= last; index += 1) {
      const low = Math.max(bar.low, min + index * binSize);
      const high = Math.min(bar.high, min + (index + 1) * binSize);
      const overlap = high - low;
      if (overlap > 0) raw[index] += (bar.volume * overlap) / range;
    }
  }

  let pocIndex = 0;
  let maxBinVolume = 0;
  let gaps = 0;
  for (let index = 0; index < binCount; index += 1) {
    if (raw[index] > raw[pocIndex]) pocIndex = index;
    if (raw[index] > maxBinVolume) maxBinVolume = raw[index];
    if (raw[index] === 0) gaps += 1;
  }

  // Value area: grow outwards from the POC, always taking the heavier neighbour,
  // until the target share is covered. Taking neighbours two at a time (the
  // "one-row" method) is what makes the area contiguous rather than a scatter of
  // the biggest bins.
  let lowIndex = pocIndex;
  let highIndex = pocIndex;
  let covered = raw[pocIndex];
  while (covered < total * target && (lowIndex > 0 || highIndex < binCount - 1)) {
    const left = lowIndex > 0 ? raw[lowIndex - 1] : -1;
    const right = highIndex < binCount - 1 ? raw[highIndex + 1] : -1;
    if (right > left) {
      highIndex += 1;
      covered += raw[highIndex];
    } else {
      lowIndex -= 1;
      covered += raw[lowIndex];
    }
  }

  // Node labels need something to compare against: mean and spread of the bins
  // that actually traded.
  const filled = raw.filter((value) => value > 0);
  const mean = filled.reduce((sum, value) => sum + value, 0) / (filled.length || 1);
  const variance =
    filled.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (filled.length || 1);
  const sd = Math.sqrt(variance);

  const bins: ProfileBin[] = raw.map((value, index) => {
    const isPeak =
      value > mean + sd * 0.5 &&
      value >= (raw[index - 1] ?? 0) &&
      value >= (raw[index + 1] ?? 0);
    const isHollow =
      value > 0 &&
      value < mean - sd * 0.5 &&
      value <= (raw[index - 1] ?? Infinity) &&
      value <= (raw[index + 1] ?? Infinity);
    return {
      index,
      low: min + index * binSize,
      high: min + (index + 1) * binSize,
      center: min + (index + 0.5) * binSize,
      volume: value,
      share: total ? value / total : 0,
      inValueArea: index >= lowIndex && index <= highIndex,
      node: isPeak ? "hvn" : isHollow ? "lvn" : null,
    };
  });

  const lastClose = bars[bars.length - 1].close;
  let aboveLast = 0;
  let belowLast = 0;
  let atLast = 0;
  for (const bin of bins) {
    // "Above" means the bin's prices are higher than the close, i.e. overhead supply
    // that has to be bought through; a bin below the close is volume resting under it.
    if (bin.low > lastClose) aboveLast += bin.volume;
    else if (bin.high < lastClose) belowLast += bin.volume;
    else atLast += bin.volume;
  }

  return {
    bins,
    pocIndex,
    poc: bins[pocIndex].center,
    vah: bins[highIndex].high,
    val: bins[lowIndex].low,
    valueAreaShare: target,
    valueAreaVolume: covered,
    total,
    aboveLast,
    belowLast,
    atLast,
    last: lastClose,
    sessions: bars.length,
    from: bars[0].trading_date,
    to: bars[bars.length - 1].trading_date,
    min,
    max,
    binSize,
    maxBinVolume,
    gaps,
  };
}

/**
 * Why there is no profile, in a sentence the UI can show. Returns "" when one can
 * be built — an empty state here has to name the cause (and the job that fixes it)
 * rather than render a blank panel. Mirrors the two ways `buildVolumeProfile` gives
 * up: too few sessions carrying volume, or a window with no price range at all.
 */
export function profileGap(candles: Candle[]): string {
  const usable = candles.filter(
    (candle) =>
      Number.isFinite(candle.high) &&
      Number.isFinite(candle.low) &&
      Number.isFinite(candle.volume) &&
      candle.high >= candle.low &&
      candle.volume > 0,
  );
  if (usable.length < 5) {
    return `${usable.length} stored session${usable.length === 1 ? "" : "s"} with a price range and volume in this window — a profile needs at least 5. Run jobs.update_prices with a longer window.`;
  }
  const low = Math.min(...usable.map((candle) => candle.low));
  const high = Math.max(...usable.map((candle) => candle.high));
  if (high <= low) {
    return "Every session in this window traded inside one price (high = low for all of them), so there is no distribution to draw.";
  }
  return "";
}

/** The three levels worth drawing on the price pane. */
export function profileLevels(profile: VolumeProfile): {
  price: number;
  label: string;
  color: string;
}[] {
  return [
    { price: profile.poc, label: "POC", color: "#f0b90b" },
    { price: profile.vah, label: "VAH", color: "rgba(141,153,174,0.9)" },
    { price: profile.val, label: "VAL", color: "rgba(141,153,174,0.9)" },
  ];
}

/**
 * Where the price sits against the profile, in words a trader would accept.
 * Only claims the bins actually support — no "breakout imminent" language.
 */
export function describeProfile(profile: VolumeProfile): string {
  const valueShare = profile.total ? (profile.valueAreaVolume / profile.total) * 100 : 0;
  const side =
    profile.last > profile.vah
      ? "above the value area"
      : profile.last < profile.val
        ? "below the value area"
        : "inside the value area";
  const overhead = profile.total ? (profile.aboveLast / profile.total) * 100 : 0;
  const support = profile.total ? (profile.belowLast / profile.total) * 100 : 0;
  return [
    `${profile.sessions} sessions (${profile.from} → ${profile.to}), ${profile.bins.length} price bins of ${profile.binSize.toFixed(2)}`,
    `close ${profile.last.toFixed(2)} sits ${side}`,
    `${valueShare.toFixed(1)}% of the window's volume is in that area`,
    `${overhead.toFixed(1)}% of it traded above the close (overhead), ${support.toFixed(1)}% below (support)`,
  ].join(" · ");
}
