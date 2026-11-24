import type { Holding, Position, Quote } from "@/lib/types";

/**
 * Portfolio maths over the local CSV snapshot. Prices are the pipeline's last
 * daily close (not live), so every P&L figure is labelled "at last close".
 */
export function buildPositions(holdings: Holding[], quotes: Map<string, Quote>): Position[] {
  let totalValue = 0;
  const positions: Position[] = holdings.map((holding) => {
    const quote = quotes.get(holding.symbol.toUpperCase()) ?? null;
    const last = quote ? quote.last : null;
    const prev = quote ? quote.prev : null;
    const value = last == null ? null : last * holding.quantity;
    const invested = holding.avgPrice * holding.quantity;
    if (value != null) totalValue += value;
    return {
      holding,
      quote,
      last,
      invested,
      value,
      pnl: value == null ? null : value - invested,
      pnlPct: value == null || invested === 0 ? null : ((value - invested) / invested) * 100,
      dayPnl: value == null || prev == null ? null : (last! - prev) * holding.quantity,
      weight: 0,
    };
  });

  for (const position of positions) {
    position.weight = position.value == null || totalValue === 0 ? 0 : (position.value / totalValue) * 100;
  }
  return positions.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
}

export interface PortfolioTotals {
  invested: number;
  value: number;
  pnl: number;
  pnlPct: number | null;
  dayPnl: number;
  dayPnlPct: number | null;
  unpriced: number;
}

export function portfolioTotals(positions: Position[]): PortfolioTotals {
  const invested = positions.reduce((sum, p) => sum + p.invested, 0);
  const value = positions.reduce((sum, p) => sum + (p.value ?? 0), 0);
  const prevValue = positions.reduce(
    (sum, p) => sum + (p.quote && p.quote.prev != null ? p.quote.prev * p.holding.quantity : p.value ?? 0),
    0,
  );
  const pnl = value - invested;
  const dayPnl = prevValue ? value - prevValue : 0;
  return {
    invested,
    value,
    pnl,
    pnlPct: invested ? (pnl / invested) * 100 : null,
    dayPnl,
    dayPnlPct: prevValue ? (dayPnl / prevValue) * 100 : null,
    unpriced: positions.filter((p) => p.value == null).length,
  };
}

/** Concentration check for the dashboard: top holding share of the book. */
export function topWeight(positions: Position[]): number {
  return positions.length ? Math.max(...positions.map((p) => p.weight)) : 0;
}

export function sectorExposure(positions: Position[]): { sector: string; weight: number; value: number }[] {
  const bySector = new Map<string, number>();
  for (const position of positions) {
    const sector = position.quote?.sector ?? "Unclassified";
    bySector.set(sector, (bySector.get(sector) ?? 0) + (position.value ?? 0));
  }
  const total = [...bySector.values()].reduce((sum, v) => sum + v, 0) || 1;
  return [...bySector.entries()]
    .map(([sector, value]) => ({ sector, value, weight: (value / total) * 100 }))
    .sort((a, b) => b.value - a.value);
}
