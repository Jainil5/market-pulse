/**
 * Independent check of lib/volume-profile.ts.
 *
 *   node --experimental-strip-types scripts/check-profile.mjs
 *
 * The profile is the one feature here whose input the store does not really have:
 * a volume profile wants intraday trades, and `data/prices/*.csv` holds one row per
 * session. So the maths has to be right about what it *can* say — volume spread
 * evenly across each session's own range, summed into price bins — and the checks
 * below are the ones that catch a profile quietly becoming fiction:
 *
 *  - volume is conserved (bins sum to the window's total, exactly);
 *  - the bin contents are recomputed a second way at a finer resolution and merged;
 *  - POC is a real argmax, the value area is contiguous, holds the POC, covers at
 *    least its target and cannot be shrunk from either end and still cover it;
 *  - HVN/LVN labels follow the stated threshold rather than decoration;
 *  - above/below/at-the-close shares sum to 100%;
 *  - hand-built cases with a known answer produce that answer;
 *  - too little history yields null, not an empty-looking-but-authoritative chart.
 *
 * Runs on real ../data/prices rows when present and on fixed synthetic bars
 * otherwise.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";

register("./alias-loader.mjs", import.meta.url);

const { buildVolumeProfile, describeProfile, profileLevels } = await import(
  "../lib/volume-profile.ts"
);

const DATA_DIR = process.env.MARKETPULSE_DATA_DIR ?? path.resolve(process.cwd(), "..", "data");

let checks = 0;
let failures = 0;
const failed = [];

function assert(ok, label, detail = "") {
  checks += 1;
  if (!ok) {
    failures += 1;
    failed.push(`${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function close(a, b, eps = 1e-6) {
  return Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
}

/* ---------------------------------------------------------------------------
 * Reference build: 4x finer grid, then merged. Shares no code with the library,
 * which would catch an off-by-one in bin indexing or the overlap weighting.
 * ------------------------------------------------------------------------- */

function reference(candles, binCount) {
  const bars = candles.filter((candle) => candle.volume > 0 && candle.high >= candle.low);
  let min = Infinity;
  let max = -Infinity;
  let total = 0;
  for (const bar of bars) {
    min = Math.min(min, bar.low);
    max = Math.max(max, bar.high);
    total += bar.volume;
  }
  if (!(max > min) || total <= 0) return null;

  const fine = binCount * 4;
  const fineSize = (max - min) / fine;
  const slots = new Array(fine).fill(0);
  for (const bar of bars) {
    const range = bar.high - bar.low;
    if (range <= 0) {
      slots[Math.min(fine - 1, Math.max(0, Math.floor((bar.close - min) / fineSize)))] += bar.volume;
      continue;
    }
    for (let index = 0; index < fine; index += 1) {
      const low = Math.max(bar.low, min + index * fineSize);
      const high = Math.min(bar.high, min + (index + 1) * fineSize);
      if (high > low) slots[index] += (bar.volume * (high - low)) / range;
    }
  }
  const merged = new Array(binCount).fill(0);
  const per = fine / binCount;
  for (let index = 0; index < fine; index += 1) merged[Math.floor(index / per)] += slots[index];
  return { bins: merged, min, max, total };
}

/* ---------------------------------------------------------------------------
 * Fixtures.
 * ------------------------------------------------------------------------- */

function bar(date, low, high, volume, close) {
  return {
    trading_date: date,
    open: close,
    high,
    low,
    close,
    volume,
  };
}

/** Two trading clusters: 200-210 heavy, 250-260 light. */
const clustered = [
  bar("2025-01-06", 200, 210, 900_000, 205),
  bar("2025-01-07", 201, 209, 800_000, 204),
  bar("2025-01-08", 200, 210, 700_000, 208),
  bar("2025-01-09", 202, 208, 600_000, 203),
  bar("2025-01-13", 250, 260, 100_000, 255),
  bar("2025-01-14", 252, 258, 90_000, 253),
  bar("2025-01-15", 250, 260, 80_000, 259),
];

/** Five sessions that all trade the same 100–101 range → a perfectly flat profile. */
const uniform = [
  bar("2025-02-03", 100, 101, 50_000, 100.5),
  bar("2025-02-04", 100, 101, 50_000, 100.2),
  bar("2025-02-05", 100, 101, 50_000, 100.8),
  bar("2025-02-06", 100, 101, 50_000, 100.4),
  bar("2025-02-07", 100, 101, 50_000, 100.6),
];

/**
 * A no-range session parked at 150 inside a 100–200 band. Ten bins means each wide
 * session puts 50k into every bin, so the answer is known digit for digit: bin 5
 * holds 1.05M, and the close landing exactly on a bin edge exercises the boundary.
 */
const pegged = [
  bar("2025-04-07", 100, 200, 100_000, 150),
  bar("2025-04-08", 100, 200, 100_000, 150),
  bar("2025-04-09", 100, 200, 100_000, 150),
  bar("2025-04-10", 100, 200, 100_000, 150),
  bar("2025-04-11", 100, 200, 100_000, 150),
  bar("2025-04-14", 150, 150, 1_000_000, 150),
];

function readCsv(file) {
  const lines = readFileSync(file, "utf8").trim().split(/\r?\n/);
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    const row = {};
    header.forEach((key, index) => {
      row[key.trim()] = cells[index];
    });
    return row;
  });
}

function storeCandles(limit = 3) {
  const dir = path.join(DATA_DIR, "prices");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".csv"))
    .slice(0, limit)
    .map((name) => {
      const candles = readCsv(path.join(dir, name))
        .map((row) => ({
          trading_date: row.date || row.trading_date,
          open: Number(row.open),
          high: Number(row.high),
          low: Number(row.low),
          close: Number(row.close),
          volume: Number(row.volume),
        }))
        .filter((candle) => Number.isFinite(candle.close) && Number.isFinite(candle.high))
        .sort((a, b) => a.trading_date.localeCompare(b.trading_date));
      return { name: name.replace(".csv", ""), candles: candles.slice(-250) };
    })
    .filter((entry) => entry.candles.length >= 30);
}

/* ---------------------------------------------------------------------------
 * Structural checks, applied to every fixture.
 * ------------------------------------------------------------------------- */

function checkProfile(label, candles, binCount = 24) {
  const profile = buildVolumeProfile(candles, { bins: binCount });
  if (!profile) {
    assert(false, `${label}: profile built`);
    return null;
  }
  const usable = candles.filter((candle) => candle.volume > 0 && candle.high >= candle.low);
  const rawTotal = usable.reduce((sum, candle) => sum + candle.volume, 0);

  assert(profile.bins.length === binCount, `${label}: bin count honoured`, String(profile.bins.length));
  assert(
    close(profile.total, rawTotal, 1e-9),
    `${label}: volume conserved into the bins`,
    `${profile.total} vs ${rawTotal}`,
  );
  assert(profile.sessions === usable.length, `${label}: sessions counted`);
  assert(profile.from === usable[0].trading_date && profile.to === usable[usable.length - 1].trading_date,
    `${label}: date span reported`);
  assert(profile.min === Math.min(...usable.map((c) => c.low)), `${label}: window low`);
  assert(profile.max === Math.max(...usable.map((c) => c.high)), `${label}: window high`);
  assert(close(profile.binSize, (profile.max - profile.min) / binCount, 1e-9), `${label}: bin size`);

  // Bins tile the range with no overlap and no hole.
  assert(profile.bins[0].low === profile.min && profile.bins.at(-1).high === profile.max,
    `${label}: bins cover the range`);
  assert(profile.bins.every((bin, index) => index === 0 || bin.low === profile.bins[index - 1].high),
    `${label}: bins are contiguous`);
  assert(profile.bins.every((bin) => close(bin.share, bin.volume / profile.total, 1e-9)),
    `${label}: share is a fraction of the total`);
  assert(close(profile.bins.reduce((sum, bin) => sum + bin.share, 0), 1, 1e-9), `${label}: shares sum to 1`);

  // Second, finer computation merged back up.
  const ref = reference(candles, binCount);
  profile.bins.forEach((bin, index) => {
    assert(close(bin.volume, ref.bins[index], 1e-6), `${label}: bin ${index} volume`,
      `${bin.volume} vs ${ref.bins[index]}`);
  });

  // POC is a genuine argmax and lies inside the window.
  const argmax = ref.bins.indexOf(Math.max(...ref.bins));
  assert(profile.pocIndex === argmax, `${label}: POC is the heaviest bin`,
    `${profile.pocIndex} vs ${argmax}`);
  assert(profile.poc >= profile.min && profile.poc <= profile.max, `${label}: POC inside the range`);
  assert(close(profile.maxBinVolume, ref.bins[argmax], 1e-6), `${label}: heaviest bin volume`);

  // Value area: contiguous, holds the POC, covers the target, and is minimal.
  const inside = profile.bins.filter((bin) => bin.inValueArea);
  const indices = inside.map((bin) => bin.index);
  assert(
    indices.every((index, position) => position === 0 || index === indices[position - 1] + 1),
    `${label}: value area is contiguous`,
    indices.join(","),
  );
  assert(indices.includes(profile.pocIndex), `${label}: value area holds the POC`);
  assert(
    profile.valueAreaVolume >= profile.total * profile.valueAreaShare - 1e-9,
    `${label}: value area reaches its target`,
    `${((profile.valueAreaVolume / profile.total) * 100).toFixed(2)}% vs ${profile.valueAreaShare * 100}%`,
  );
  const dropLow = profile.valueAreaVolume - profile.bins[indices[0]].volume;
  const dropHigh = profile.valueAreaVolume - profile.bins[indices[indices.length - 1]].volume;
  assert(
    dropLow < profile.total * profile.valueAreaShare || dropHigh < profile.total * profile.valueAreaShare,
    `${label}: value area is not padded at both ends`,
  );
  assert(profile.vah === profile.bins[indices[indices.length - 1]].high, `${label}: VAH is the top edge`);
  assert(profile.val === profile.bins[indices[0]].low, `${label}: VAL is the bottom edge`);
  assert(profile.vah >= profile.poc && profile.val <= profile.poc, `${label}: POC between VAH and VAL`);

  // Node labels follow the stated rule.
  const filled = profile.bins.filter((bin) => bin.volume > 0).map((bin) => bin.volume);
  const mean = filled.reduce((sum, value) => sum + value, 0) / filled.length;
  const sd = Math.sqrt(filled.reduce((sum, value) => sum + (value - mean) ** 2, 0) / filled.length);
  for (const bin of profile.bins) {
    if (bin.node === "hvn") {
      assert(bin.volume > mean + sd * 0.5, `${label}: HVN above mean+0.5sd`);
      assert(bin.volume >= (profile.bins[bin.index - 1]?.volume ?? 0), `${label}: HVN is a local peak`);
      assert(bin.volume >= (profile.bins[bin.index + 1]?.volume ?? 0), `${label}: HVN is a local peak`);
    }
    if (bin.node === "lvn") {
      assert(bin.volume > 0 && bin.volume < mean - sd * 0.5, `${label}: LVN below mean-0.5sd`);
    }
  }

  // Above / below / at the close partition the whole profile.
  assert(
    close(profile.aboveLast + profile.belowLast + profile.atLast, profile.total, 1e-9),
    `${label}: above/below/at partitions the volume`,
  );
  const manualAbove = profile.bins.filter((bin) => bin.low > profile.last).reduce((s, b) => s + b.volume, 0);
  const manualBelow = profile.bins.filter((bin) => bin.high < profile.last).reduce((s, b) => s + b.volume, 0);
  assert(close(profile.aboveLast, manualAbove, 1e-9), `${label}: overhead volume`);
  assert(close(profile.belowLast, manualBelow, 1e-9), `${label}: support volume`);
  assert(profile.last === usable.at(-1).close, `${label}: close is the last session's close`);

  // Gaps are the empty bins, counted.
  assert(profile.gaps === profile.bins.filter((bin) => bin.volume === 0).length, `${label}: gap count`);

  // The levels the chart draws are the three real numbers, in range.
  const levels = profileLevels(profile);
  assert(levels.length === 3 && levels.every((level) => level.price >= profile.min && level.price <= profile.max),
    `${label}: chart levels inside the window`);
  assert(levels.map((level) => level.label).join(",") === "POC,VAH,VAL", `${label}: level labels`);

  const words = describeProfile(profile);
  assert(words.includes(`${profile.sessions} sessions`), `${label}: description states the sample`);
  assert(!/will|expected|breakout imminent/i.test(words), `${label}: description makes no prediction`);

  return profile;
}

/* ---------------------------------------------------------------------------
 * Known-answer fixtures.
 * ------------------------------------------------------------------------- */

const uniformProfile = checkProfile("uniform", uniform, 8);
if (uniformProfile) {
  // Every session traded the whole 100–101 range with the same volume, so eight
  // bins of 0.125 must come out perfectly even at 250000/8 = 31250 each.
  assert(close(uniformProfile.total, 250_000, 1e-9), "uniform: total volume");
  assert(uniformProfile.bins.every((bin) => close(bin.volume, 31_250, 1e-9)),
    "uniform: flat range spreads volume evenly",
    uniformProfile.bins.map((bin) => bin.volume).join(","));
  assert(uniformProfile.gaps === 0, "uniform: no empty bins");
  // All-equal bins mean no bin is an outlier, however the tie for POC is broken.
  assert(uniformProfile.bins.every((bin) => bin.node === null), "uniform: no HVN/LVN in a flat profile",
    uniformProfile.bins.filter((bin) => bin.node).map((bin) => `${bin.index}:${bin.node}`).join(","));
  assert(uniformProfile.pocIndex === 0, "uniform: POC takes the first of equal bins");
  assert(close(uniformProfile.valueAreaVolume / uniformProfile.total, 0.75, 1e-9),
    "uniform: area covers 6 of 8 bins",
    String(uniformProfile.valueAreaVolume));
  assert(uniformProfile.val === 100 && uniformProfile.vah === 100.75, "uniform: area edges",
    `${uniformProfile.val}-${uniformProfile.vah}`);
  // Close 100.6: bins 5–7 lie above it (overhead), 0–3 below, bin 4 holds it.
  assert(close(uniformProfile.aboveLast, 93_750, 1e-9), "uniform: overhead volume is the bins above the close",
    String(uniformProfile.aboveLast));
  assert(close(uniformProfile.belowLast, 125_000, 1e-9), "uniform: volume under the close",
    String(uniformProfile.belowLast));
  assert(close(uniformProfile.atLast, 31_250, 1e-9), "uniform: volume in the close's bin",
    String(uniformProfile.atLast));
  const words = describeProfile(uniformProfile);
  assert(words.includes("37.5%") && words.includes("50.0%") && words.includes("75.0%"),
    "uniform: description carries the real percentages", words);
  assert(words.includes("inside the value area"), "uniform: close sits inside the area", words);
}

const pegProfile = checkProfile("pegged", pegged, 10);
if (pegProfile) {
  const peg = pegProfile.bins[5];
  assert(close(peg.volume, 1_050_000, 1e-9), "pegged: single-price session lands in one bin",
    String(peg.volume));
  assert(pegProfile.bins.every((bin, index) => index === 5 || close(bin.volume, 50_000, 1e-9)),
    "pegged: the other bins only see the wide sessions");
  assert(pegProfile.pocIndex === 5 && close(pegProfile.poc, 155, 1e-9), "pegged: POC is the peg bin",
    `${pegProfile.pocIndex}@${pegProfile.poc}`);
  // 1.05M of 1.5M is exactly the 70% target, so the area closes at the peg alone.
  assert(close(pegProfile.valueAreaVolume / pegProfile.total, 0.7, 1e-9), "pegged: peg bin meets the target");
  assert(pegProfile.val === 150 && pegProfile.vah === 160, "pegged: area edges are the bin",
    `${pegProfile.val}-${pegProfile.vah}`);
  // Close 150 sits exactly on bin 4's top edge, which counts as holding it.
  assert(close(pegProfile.aboveLast, 200_000, 1e-9), "pegged: overhead bins", String(pegProfile.aboveLast));
  assert(close(pegProfile.belowLast, 200_000, 1e-9), "pegged: support bins", String(pegProfile.belowLast));
  assert(close(pegProfile.atLast, 1_100_000, 1e-9), "pegged: bin-edge close stays in the middle",
    String(pegProfile.atLast));
  assert(close(pegProfile.aboveLast + pegProfile.belowLast + pegProfile.atLast, pegProfile.total, 1e-9),
    "pegged: boundary case still partitions the whole");
}

const clusterProfile = checkProfile("clustered", clustered, 20);
if (clusterProfile) {
  const heavy = clusterProfile.bins.filter((bin) => bin.high <= 211).reduce((s, b) => s + b.volume, 0);
  const light = clusterProfile.total - heavy;
  assert(heavy > light, "clustered: the heavy band holds most volume", `${heavy} vs ${light}`);
  assert(clusterProfile.poc >= 200 && clusterProfile.poc <= 210, "clustered: POC is in the heavy band");
  // 70% of total is ~1.92M of 3.37M, reachable inside the heavy band alone.
  assert(clusterProfile.val >= 199.999 && clusterProfile.vah <= 210.001,
    "clustered: value area stays in the heavy band",
    `${clusterProfile.val}–${clusterProfile.vah}`);
  // The empty middle is a real gap in the data, and reported as one.
  assert(clusterProfile.gaps > 0, "clustered: untouched prices register as gaps", String(clusterProfile.gaps));
  assert(clusterProfile.bins.some((bin) => bin.node === "hvn"), "clustered: heavy band yields an HVN");

  // Widening the target has to widen the area, never narrow it.
  const wide = buildVolumeProfile(clustered, { bins: 20, valueArea: 0.95 });
  assert(wide.vah >= clusterProfile.vah && wide.val <= clusterProfile.val,
    "clustered: a bigger target covers more prices",
    `${wide.val}-${wide.vah} vs ${clusterProfile.val}-${clusterProfile.vah}`);
  assert(wide.valueAreaVolume >= clusterProfile.valueAreaVolume, "clustered: more volume covered");
}

for (const bins of [4, 16, 48, 120]) checkProfile(`clustered@${bins}`, clustered, bins);

// Options are clamped rather than trusted.
{
  const clamped = buildVolumeProfile(clustered, { bins: 5_000 });
  assert(clamped.bins.length === 120, "bin count clamped to 120", String(clamped.bins.length));
  const tiny = buildVolumeProfile(clustered, { bins: 1 });
  assert(tiny.bins.length === 4, "bin count clamped up to 4", String(tiny.bins.length));
  const area = buildVolumeProfile(clustered, { bins: 12, valueArea: 5 });
  assert(close(area.valueAreaShare, 1, 1e-9), "value-area target clamped to 1");
  assert(area.bins.every((bin) => bin.inValueArea), "target of 1 covers every bin");
}

// Degenerate input yields null, with a message that names the fix.
{
  assert(buildVolumeProfile(clustered.slice(0, 4)) === null, "four sessions yields no profile");
  assert(buildVolumeProfile([]) === null, "no sessions yields no profile");
  const flat = [
    bar("2025-03-03", 100, 100, 1000, 100),
    bar("2025-03-04", 100, 100, 1000, 100),
    bar("2025-03-05", 100, 100, 1000, 100),
    bar("2025-03-06", 100, 100, 1000, 100),
    bar("2025-03-07", 100, 100, 1000, 100),
  ];
  assert(buildVolumeProfile(flat) === null, "a perfectly flat window yields no profile");
  const dry = clustered.map((candle) => ({ ...candle, volume: 0 }));
  assert(buildVolumeProfile(dry) === null, "sessions with no volume yield no profile");
  // One zero-volume bar among real ones is skipped, not spread as nothing.
  const withDryBar = [...clustered.slice(0, 4), bar("2025-01-10", 200, 210, 0, 205), ...clustered.slice(4)];
  const profile = buildVolumeProfile(withDryBar, { bins: 12 });
  assert(profile.sessions === clustered.length, "zero-volume bar excluded from the sample",
    String(profile.sessions));
  assert(close(profile.total, clustered.reduce((sum, c) => sum + c.volume, 0), 1e-9),
    "zero-volume bar contributes nothing");
  // A single-price bar inside a real range lands its volume somewhere valid.
  const mixed = [...clustered.slice(0, 4), bar("2025-01-10", 205, 205, 123_456, 205), ...clustered.slice(4)];
  checkProfile("mixed", mixed, 20);
}

/* ---------------------------------------------------------------------------
 * Real store rows.
 * ------------------------------------------------------------------------- */

const store = storeCandles();
for (const entry of store) {
  const profile = checkProfile(entry.name, entry.candles, 30);
  if (!profile) continue;
  // Sanity on a real NSE series: the profile should not be a single spike, and the
  // close should be somewhere the price actually traded.
  assert(profile.bins.filter((bin) => bin.volume > 0).length >= 3,
    `${entry.name}: real history spreads across bins`,
    String(profile.bins.filter((bin) => bin.volume > 0).length));
  assert(profile.last >= profile.min && profile.last <= profile.max,
    `${entry.name}: close inside the window range`);
}

if (store.length === 0) console.log("(no ../data/prices checkout — ran on fixtures only)");
else console.log(`Ran against ${store.length} real symbols (250 most recent sessions each).`);

if (failures > 0) {
  console.error(`\nFAIL ${failures}/${checks}`);
  for (const line of failed.slice(0, 40)) console.error(` - ${line}`);
  process.exit(1);
}
console.log(`OK ${checks} volume-profile assertions passed.`);
