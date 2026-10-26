"use client";

import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatINR } from "@/lib/format";
import type { Candle } from "@/lib/types";

export function StockChart({ candles }: { candles: Candle[] }) {
  const data = candles.map((c) => ({
    date: c.trading_date.slice(5), // MM-DD
    close: Number(c.close),
    volume: Number(c.volume),
  }));

  return (
    <div className="h-72 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="closeFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
              <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" opacity={0.15} />
          <XAxis dataKey="date" tick={{ fontSize: 12 }} minTickGap={24} />
          <YAxis
            domain={["auto", "auto"]}
            tickFormatter={(v: number) => `₹${Math.round(v)}`}
            tick={{ fontSize: 12 }}
            width={64}
          />
          <Tooltip
            formatter={(value) => [formatINR(Number(value)), "Close"]}
            contentStyle={{ borderRadius: 8, fontSize: 12 }}
          />
          <Area
            type="monotone"
            dataKey="close"
            stroke="#10b981"
            strokeWidth={2}
            fill="url(#closeFill)"
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
