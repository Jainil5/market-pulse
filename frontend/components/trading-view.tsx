"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  TV_LOCALE,
  TV_TIMEZONE,
  TV_WIDGET_SCRIPT,
  tvChartUrl,
  tvSymbol,
} from "@/lib/tradingview";

/**
 * TradingView's external-embedding widgets, mounted the way their snippet does:
 * a container div plus a script whose body is the JSON config. We mount it in
 * an effect (React never parses script children as config) and unmount cleanly
 * so route changes don't leak iframes.
 *
 * These need the *viewer's* internet, not the server's. If the script can't
 * load — offline, CSP, a blocked network — we fall back to the local SVG/recharts
 * view the caller passes, so a page never shows a black box.
 */
export function TradingViewWidget({
  widget,
  config,
  height = 450,
  className,
  fallback,
}: {
  widget: string;
  config: Record<string, unknown>;
  height?: number | string;
  className?: string;
  fallback?: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  const configKey = JSON.stringify(config);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setFailed(false);
    host.replaceChildren();

    const inner = document.createElement("div");
    inner.className = "tradingview-widget-container__widget";
    inner.style.height = "100%";
    inner.style.width = "100%";

    const script = document.createElement("script");
    script.type = "text/javascript";
    script.src = TV_WIDGET_SCRIPT(widget);
    script.async = true;
    script.textContent = configKey;

    let loaded = false;
    const timer = window.setTimeout(() => {
      if (!loaded) setFailed(true);
    }, 15000);
    script.onload = () => {
      loaded = true;
      window.clearTimeout(timer);
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      setFailed(true);
    };

    host.appendChild(inner);
    host.appendChild(script);
    return () => {
      window.clearTimeout(timer);
      host.replaceChildren();
    };
  }, [configKey, widget]);

  if (failed) {
    return (
      <div className={className} style={typeof height === "number" ? { height } : undefined}>
        {fallback ?? (
          <div className="flex h-full items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            TradingView widget unavailable (no network from this browser).
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={hostRef}
      className={cn("tradingview-widget-container overflow-hidden", className)}
      style={{ height }}
    />
  );
}

const base = {
  theme: "dark",
  colorTheme: "dark",
  backgroundColor: "#131722",
  gridColor: "rgba(42, 46, 57, 0.6)",
  locale: TV_LOCALE,
  isTransparent: true,
  support_host: "https://www.tradingview.com",
};

export function AdvancedChart({
  symbol,
  interval = "D",
  studies = [],
  height = 520,
  fallback,
}: {
  symbol: string;
  interval?: string;
  studies?: string[];
  height?: number;
  fallback?: ReactNode;
}) {
  return (
    <TradingViewWidget
      widget="advanced-chart"
      height={height}
      fallback={fallback}
      config={{
        ...base,
        autosize: true,
        symbol: tvSymbol(symbol),
        interval,
        timezone: TV_TIMEZONE,
        style: "1",
        locale: TV_LOCALE,
        enable_publishing: false,
        allow_symbol_change: true,
        save_image: false,
        calendar: false,
        withdateranges: true,
        details: false,
        hide_side_toolbar: false,
        studies,
      }}
    />
  );
}

export function TechnicalGauge({ symbol, height = 260 }: { symbol: string; height?: number }) {
  return (
    <TradingViewWidget
      widget="technical-analysis"
      height={height}
      config={{ ...base, symbol: tvSymbol(symbol), interval: "1D", width: "100%", showDetails: false }}
    />
  );
}

export function SymbolInfo({ symbol, fallback }: { symbol: string; fallback?: ReactNode }) {
  return (
    <TradingViewWidget
      widget="symbol-info"
      height={92}
      fallback={fallback}
      config={{ ...base, symbol: tvSymbol(symbol), displayMode: "regular", width: "100%" }}
    />
  );
}

export function NewsTimeline({ symbol, height = 420 }: { symbol: string; height?: number }) {
  return (
    <TradingViewWidget
      widget="timeline"
      height={height}
      config={{
        ...base,
        feedMode: "symbol",
        symbol: tvSymbol(symbol),
        width: "100%",
        displayAll: true,
        transName: "News",
      }}
    />
  );
}

export function IndexMarketWatch({ symbols, height = 300 }: { symbols: string[]; height?: number }) {
  return (
    <TradingViewWidget
      widget="market-quotes"
      height={height}
      config={{
        ...base,
        width: "100%",
        market: "india",
        symbols: symbols.map((s) => ({ proName: s, description: s.split(":")[1] ?? s })),
        dateRange: "12M",
        showChart: true,
        largeChartUrl: "",
        showSymbolLogo: false,
        columnCount: 2,
        displayMode: "adaptive",
      }}
    />
  );
}

export function EventsCalendar({ height = 420 }: { height?: number }) {
  return (
    <TradingViewWidget
      widget="events"
      height={height}
      config={{ ...base, feedMode: "all_events", symbol: "", width: "100%", dataSource: "headlines" }}
    />
  );
}

/** Deep link into the user's own TradingView layout — the "use it with TV" handoff. */
export function OpenInTradingView({
  symbol,
  className,
  label = "Open chart",
}: {
  symbol: string;
  className?: string;
  label?: string;
}) {
  return (
    <a
      href={tvChartUrl(symbol)}
      target="_blank"
      rel="noreferrer noopener"
      className={cn(
        "inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-[var(--brand)] hover:text-white",
        className,
      )}
    >
      <ExternalLink className="size-3.5" />
      {label}
      <span className="text-[var(--muted-foreground)]">NSE:{symbol.toUpperCase()}</span>
    </a>
  );
}
