/**
 * TradingView integration helpers.
 *
 * The app is not a TradingView clone: charts, technicals and market watch are
 * TradingView's own embeddable widgets (free, exchange-symbol aware), while
 * Market Intelligence supplies the NSE data, disclosure feed, alerts and
 * research context around them. Symbols therefore use TradingView's exchange
 * prefix — `NSE:RELIANCE` — everywhere a widget or deep link is built.
 */

export const TV_EXCHANGE = "NSE";

export function tvSymbol(symbol: string, exchange: string = TV_EXCHANGE): string {
  const clean = symbol.trim().toUpperCase();
  return clean.includes(":") ? clean : `${exchange}:${clean}`;
}

/** Deep link that opens the user's own TradingView layout with this symbol. */
export function tvChartUrl(symbol: string): string {
  return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol(symbol))}`;
}

export function tvSymbolUrl(symbol: string): string {
  return `https://www.tradingview.com/symbols/${tvSymbol(symbol)}/`;
}

/** Benchmarks shown in the ticker tape. */
export const TV_INDICES: { label: string; symbol: string }[] = [
  { label: "NIFTY 50", symbol: "NSE:NIFTY" },
  { label: "BANK NIFTY", symbol: "NSE:NIFTY_BANK" },
  { label: "FINNIFTY", symbol: "NSE:NIFTY_FIN_SERVICE" },
  { label: "MIDCAP 100", symbol: "NSE:NIFTY_MIDCAP_SELECT" },
  { label: "INDIA VIX", symbol: "NSE:INDIAVIX" },
];

/** Script base for TradingView's external embedding widgets. */
export const TV_WIDGET_SCRIPT = (widget: string) =>
  `https://s3.tradingview.com/external-embedding/embed-widget-${widget}.js`;

export const TV_LOCALE = "en";
export const TV_TIMEZONE = "Asia/Kolkata";
