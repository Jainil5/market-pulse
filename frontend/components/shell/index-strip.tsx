"use client";

import { TradingViewWidget } from "@/components/trading-view";
import { TV_INDICES } from "@/lib/tradingview";

/**
 * Index tape, straight from TradingView's mini symbol info widgets — live
 * quotes without the app needing a real-time feed. When the browser can't reach
 * TradingView, each tile degrades to its label instead of an empty box.
 */
export function IndexStrip() {
  return (
    <div className="scrollbar-thin flex gap-2 overflow-x-auto border-b border-[var(--border)] bg-[var(--panel)] px-3 py-2">
      {TV_INDICES.map((index) => (
        <div
          key={index.symbol}
          className="min-w-[190px] flex-1 rounded border border-[var(--border)] bg-[var(--background)]/40"
        >
          <TradingViewWidget
            widget="mini-symbol-info"
            height={74}
            config={{
              symbol: index.symbol,
              width: "100%",
              height: 74,
              locale: "en",
              colorTheme: "dark",
              dateRange: "3M",
              trendSpacing: 0,
              isTransparent: true,
              autosize: false,
            }}
            fallback={
              <div className="flex h-full flex-col justify-center px-3">
                <span className="text-[11px] font-semibold">{index.label}</span>
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  TradingView unreachable from this browser
                </span>
              </div>
            }
          />
        </div>
      ))}
    </div>
  );
}
