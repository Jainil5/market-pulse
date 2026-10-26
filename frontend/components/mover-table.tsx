import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatINR, formatPct, formatVolume } from "@/lib/format";
import type { Mover } from "@/lib/types";

function ChangeBadge({ value }: { value: number | null }) {
  if (value == null) return <span className="text-muted-foreground">—</span>;
  const positive = value >= 0;
  return (
    <Badge variant={positive ? "default" : "secondary"} className={positive ? "bg-emerald-600 hover:bg-emerald-600" : "bg-red-600 text-white hover:bg-red-600"}>
      {formatPct(value)}
    </Badge>
  );
}

export function MoverTable({ movers }: { movers: Mover[] }) {
  return (
    <div className="divide-y">
      {movers.map((m) => (
        <Link
          key={m.stock.stock_id}
          href={`/stocks/${m.stock.symbol}`}
          className="flex items-center justify-between gap-3 px-1 py-2.5 text-sm transition-colors hover:bg-muted/50"
        >
          <div className="min-w-0">
            <div className="font-medium">{m.stock.symbol}</div>
            <div className="truncate text-xs text-muted-foreground">{m.stock.company_name}</div>
          </div>
          <div className="flex items-center gap-4">
            <span className="hidden text-xs text-muted-foreground sm:inline">
              Vol {formatVolume(m.volume)}
            </span>
            <span className="tabular-nums">{formatINR(m.lastClose)}</span>
            <ChangeBadge value={m.dayChangePct} />
          </div>
        </Link>
      ))}
    </div>
  );
}
