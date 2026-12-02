"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bell,
  Briefcase,
  ChartCandlestick,
  Database,
  Filter,
  FlaskConical,
  LayoutDashboard,
  Newspaper,
  Sparkles,
  Star,
  Table2,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const NAV_ITEMS = [
  { href: "/", label: "Overview", icon: LayoutDashboard, hint: "Market board" },
  { href: "/stocks", label: "Stocks", icon: Table2, hint: "NSE directory" },
  { href: "/screener", label: "Screener", icon: Filter, hint: "Conditions & screens" },
  { href: "/chart", label: "Charts", icon: ChartCandlestick, hint: "In-house charting" },
  { href: "/watchlist", label: "Watchlist", icon: Star, hint: "Your lists" },
  { href: "/portfolio", label: "Portfolio", icon: Briefcase, hint: "Positions & P&L" },
  { href: "/news", label: "News", icon: Newspaper, hint: "Disclosures & press" },
  { href: "/alerts", label: "Alerts", icon: Bell, hint: "Rules & triggers" },
  { href: "/research", label: "Research", icon: Sparkles, hint: "Ask about a stock" },
  { href: "/predictions", label: "Signals", icon: FlaskConical, hint: "Walk-forward verdict" },
  { href: "/status", label: "Data", icon: Database, hint: "Pipeline freshness" },
] as const;

function NavItem({
  item,
  active,
  compact,
}: {
  item: (typeof NAV_ITEMS)[number];
  active: boolean;
  compact?: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      title={item.hint}
      className={cn(
        "group flex items-center gap-2.5 rounded text-sm transition-colors",
        compact
          ? "shrink-0 px-2.5 py-1.5"
          : "flex-col justify-center gap-1 px-2 py-2 text-[11px] xl:flex-row xl:justify-start xl:px-2.5 xl:py-2 xl:text-sm",
        active
          ? "bg-[var(--sidebar-accent)] text-foreground"
          : "text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)]/60 hover:text-foreground",
      )}
    >
      <Icon className={cn("size-4", active && !compact && "text-[var(--brand)]")} />
      {item.label}
    </Link>
  );
}

/** Desktop rail + mobile scroll bar, driven by the pathname. */
export function NavRail() {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <>
      <nav className="sticky top-[92px] hidden h-fit w-[76px] shrink-0 flex-col gap-1 border-r border-[var(--border)] bg-[var(--sidebar)] p-1.5 lg:flex xl:w-[168px]">
        {NAV_ITEMS.map((item) => (
          <NavItem key={item.href} item={item} active={isActive(item.href)} />
        ))}
        <div className="mt-auto space-y-1 border-t border-[var(--border)] pt-2">
          <Link
            href="/stocks/RELIANCE"
            className="flex items-center gap-2 rounded px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)]/60 hover:text-foreground xl:text-xs"
          >
            <TrendingUp className="size-3.5" />
            <span className="hidden xl:inline">Quick look</span>
            <span className="xl:hidden">Look</span>
          </Link>
          <a
            href="https://www.tradingview.com/market-tables/"
            target="_blank"
            rel="noreferrer noopener"
            className="flex items-center gap-2 rounded px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)]/60 hover:text-foreground xl:text-xs"
          >
            <Activity className="size-3.5" />
            <span className="hidden xl:inline">TV tables</span>
            <span className="xl:hidden">Tables</span>
          </a>
        </div>
      </nav>

      <nav className="scrollbar-thin flex w-full shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--sidebar)] px-2 py-1.5 lg:hidden">
        {NAV_ITEMS.map((item) => (
          <NavItem key={item.href} item={item} active={isActive(item.href)} compact />
        ))}
      </nav>
    </>
  );
}
